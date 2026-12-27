// Spike: can a detached worker own a ConPTY that runs Claude Code, and what comes out of it?
//   conpty run <log> <script> <cols> <rows> <cwd> <command line>
//   conpty detach <same arguments as run>   starts `run` with no console and returns at once
//   conpty hook <file>                      appends the hook JSON on stdin to <file>
// Script lines: "wait <ms>", "send <text>" (\r \e \\ are escapes), "resize <cols> <rows>".
// Build: zig cc -target x86_64-windows-gnu -O2 -municode -o conpty.exe conpty.c
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

static HANDLE g_in, g_out, g_log;

static void put(const char *p, DWORD n) { DWORD w; WriteFile(g_log, p, n, &w, NULL); }
static void note(const char *fmt, ...) {
  char b[512];
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(b, sizeof b, fmt, ap);
  va_end(ap);
  put("\n@@ ", 4);
  put(b, n);
  put("\n", 1);
}
static void type(const char *p, DWORD n) { DWORD w; WriteFile(g_in, p, n, &w, NULL); }

// Answer the queries a real terminal would, so the program doesn't wait on them.
static DWORD WINAPI reader(void *arg) {
  (void)arg;
  char b[65537];
  DWORD n;
  while (ReadFile(g_out, b, sizeof b - 1, &n, NULL) && n) {
    put(b, n);
    b[n] = 0;
    if (strstr(b, "\x1b[6n")) type("\x1b[1;1R", 6);
    if (strstr(b, "\x1b[c")) type("\x1b[?62;22c", 9);
  }
  return 0;
}

static int hook(const wchar_t *file) {
  char b[65536];
  DWORD n, w;
  HANDLE f = CreateFileW(file, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_ALWAYS, 0, NULL);
  while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), b, sizeof b, &n, NULL) && n) WriteFile(f, b, n, &w, NULL);
  WriteFile(f, "\n", 1, &w, NULL);
  CloseHandle(f);
  return 0;
}

static int detach(int argc, wchar_t **argv) {
  wchar_t self[MAX_PATH], cmd[32768];
  GetModuleFileNameW(NULL, self, MAX_PATH);
  int n = swprintf(cmd, 32768, L"\"%ls\" run", self);
  for (int i = 2; i < argc; i++) n += swprintf(cmd + n, 32768 - n, L" \"%ls\"", argv[i]);
  STARTUPINFOW si = {.cb = sizeof si};
  PROCESS_INFORMATION pi;
  if (!CreateProcessW(self, cmd, NULL, NULL, FALSE, DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP, NULL, NULL, &si, &pi)) return 1;
  printf("worker %lu\n", pi.dwProcessId);
  return 0;
}

static void unescape(char *s) {
  char *o = s;
  for (; *s; s++) {
    if (*s == '\\' && s[1]) {
      s++;
      *o++ = *s == 'r' ? '\r' : *s == 'e' ? 0x1b : *s;
    } else if (*s != '\r' && *s != '\n') *o++ = *s;
  }
  *o = 0;
}

int wmain(int argc, wchar_t **argv) {
  if (argc == 3 && !wcscmp(argv[1], L"hook")) return hook(argv[2]);
  if (argc == 8 && !wcscmp(argv[1], L"detach")) return detach(argc, argv);
  if (argc != 8 || wcscmp(argv[1], L"run")) return 2;

  g_log = CreateFileW(argv[2], GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_ALWAYS, 0, NULL);
  HANDLE inR, outW;
  if (!CreatePipe(&inR, &g_in, NULL, 0) || !CreatePipe(&g_out, &outW, NULL, 0)) return 1;
  COORD size = {(SHORT)_wtoi(argv[4]), (SHORT)_wtoi(argv[5])};
  HPCON pc;
  HRESULT hr = CreatePseudoConsole(size, inR, outW, 0, &pc);
  if (FAILED(hr)) { note("CreatePseudoConsole failed %08lx", hr); return 1; }
  CloseHandle(inR);
  CloseHandle(outW);

  SIZE_T len = 0;
  InitializeProcThreadAttributeList(NULL, 1, 0, &len);
  STARTUPINFOEXW si = {0};
  si.StartupInfo.cb = sizeof si;
  si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;  // null handles: the child uses the pseudoconsole's
  si.lpAttributeList = malloc(len);
  InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &len);
  UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, pc, sizeof pc, NULL, NULL);
  PROCESS_INFORMATION pi;
  wchar_t *cmd = _wcsdup(argv[7]);
  if (!CreateProcessW(NULL, cmd, NULL, NULL, FALSE, EXTENDED_STARTUPINFO_PRESENT, NULL, argv[6], &si.StartupInfo, &pi)) {
    note("CreateProcess failed %lu", GetLastError());
    return 1;
  }
  note("started child %lu", pi.dwProcessId);
  HANDLE t = CreateThread(NULL, 0, reader, NULL, 0, NULL);

  FILE *script = _wfopen(argv[3], L"rb");
  char line[4096];
  while (script && fgets(line, sizeof line, script)) {
    int a, b;
    if (WaitForSingleObject(pi.hProcess, 0) == WAIT_OBJECT_0) break;
    if (sscanf(line, "wait %d", &a) == 1) WaitForSingleObject(pi.hProcess, a);
    else if (sscanf(line, "resize %d %d", &a, &b) == 2) {
      note("resize %d %d", a, b);
      ResizePseudoConsole(pc, (COORD){(SHORT)a, (SHORT)b});
    } else if (!strncmp(line, "send ", 5)) {
      unescape(line + 5);
      note("send");
      type(line + 5, (DWORD)strlen(line + 5));
    }
  }
  DWORD code = 0;
  if (WaitForSingleObject(pi.hProcess, 5000) != WAIT_OBJECT_0) note("child still running, closing");
  else { GetExitCodeProcess(pi.hProcess, &code); note("child exited %lu", code); }
  ClosePseudoConsole(pc);
  WaitForSingleObject(t, 3000);
  note("done");
  return 0;
}
