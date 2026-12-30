// The Windows side of worker.c: a ConPTY in place of a PTY.
//
// The loop in worker.c waits on sockets only, so the pseudoconsole's two pipes are joined to it by a pair of
// connected sockets: g_master reads and writes like a PTY's master, with one thread carrying each direction.
// A third thread waits for the program to end and wakes the loop through g_sigr.

#ifndef SIO_AF_UNIX_GETPEERPID
#define SIO_AF_UNIX_GETPEERPID _WSAIOR(IOC_VENDOR, 256)
#endif

static HPCON g_pc;
static CRITICAL_SECTION g_pc_lock;
static HANDLE g_pty_in, g_pty_out, g_process, g_job, g_out_thread;
static int g_far = -1;  // the threads' end of the pair
static volatile LONG g_child_done;
static DWORD g_child_code;

static void set_size(int cols, int rows) {
  EnterCriticalSection(&g_pc_lock);
  if (g_pc) ResizePseudoConsole(g_pc, (COORD){(SHORT)cols, (SHORT)rows});
  LeaveCriticalSection(&g_pc_lock);
}

// Closing the pseudoconsole tells everything on it to close. It may wait for output to drain, which the
// loop does, so it never runs on the loop's thread.
static DWORD WINAPI close_console(void *arg) {
  (void)arg;
  EnterCriticalSection(&g_pc_lock);
  HPCON pc = g_pc;
  g_pc = NULL;
  LeaveCriticalSection(&g_pc_lock);
  if (pc) ClosePseudoConsole(pc);
  return 0;
}

// A program that is still starting can miss the close, so one that stays is ended.
static DWORD WINAPI end_program(void *arg) {
  close_console(arg);
  if (WaitForSingleObject(g_process, 5000) == WAIT_TIMEOUT) TerminateJobObject(g_job, 1);
  return 0;
}

// Windows has no signals: an interrupt is Ctrl+C typed at the terminal, a kill ends the whole job, and
// anything gentler closes the console, which gives its programs a moment to leave.
static void signal_run(int sig) {
  if (sig == 2) {
    DWORD w;
    WriteFile(g_pty_in, "\x03", 1, &w, NULL);
    return;
  }
  g_exit_sig = sig;
  if (sig == 9) TerminateJobObject(g_job, 1);
  else CloseHandle(CreateThread(NULL, 0, end_program, NULL, 0, NULL));
}

static DWORD WINAPI carry_out(void *arg) {
  (void)arg;
  char b[65536];
  DWORD n;
  while (ReadFile(g_pty_out, b, sizeof b, &n, NULL) && n) {
    for (DWORD off = 0; off < n;) {
      int w = send((SOCKET)g_far, b + off, (int)(n - off), 0);
      if (w <= 0) return 0;
      off += w;
    }
  }
  return 0;
}

static DWORD WINAPI carry_in(void *arg) {
  (void)arg;
  char b[65536];
  int n;
  while ((n = recv((SOCKET)g_far, b, sizeof b, 0)) > 0) {
    for (int off = 0; off < n;) {
      DWORD w;
      if (!WriteFile(g_pty_in, b + off, (DWORD)(n - off), &w, NULL)) return 0;
      off += (int)w;
    }
  }
  return 0;
}

static DWORD WINAPI wait_child(void *arg) {
  (void)arg;
  WaitForSingleObject(g_process, INFINITE);
  GetExitCodeProcess(g_process, &g_child_code);
  close_console(NULL);
  WaitForSingleObject(g_out_thread, 5000);  // the last of the output is on its way before anyone hears of the end
  shutdown((SOCKET)g_far, SD_SEND);
  InterlockedExchange(&g_child_done, 1);
  send((SOCKET)g_sigw, "c", 1, 0);
  return 0;
}

static void reap(void) {
  if (!g_child_done || g_exited) return;
  g_exited = 1;
  g_exit_code = g_exit_sig ? -1 : (int)g_child_code;
}

static TOKEN_USER *user_of(HANDLE process) {
  HANDLE token;
  DWORD n = 0;
  if (!OpenProcessToken(process, TOKEN_QUERY, &token)) return NULL;
  GetTokenInformation(token, TokenUser, NULL, 0, &n);
  TOKEN_USER *u = n ? malloc(n) : NULL;
  if (u && !GetTokenInformation(token, TokenUser, u, n, &n)) { free(u); u = NULL; }
  CloseHandle(token);
  return u;
}

// Only the user the worker runs as may talk to it.
static int peer_is_me(int fd) {
  ULONG pid = 0;
  DWORD n = 0;
  if (WSAIoctl((SOCKET)fd, SIO_AF_UNIX_GETPEERPID, NULL, 0, &pid, sizeof pid, &n, NULL, NULL)) return 0;
  HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!p) return 0;
  TOKEN_USER *peer = user_of(p), *me = user_of(GetCurrentProcess());
  int ok = peer && me && EqualSid(peer->User.Sid, me->User.Sid);
  free(peer);
  free(me);
  CloseHandle(p);
  return ok;
}

// Appends one argument the way the C runtime will read it back.
static void quote_arg(buf_t *b, const char *a) {
  if (*a && !strpbrk(a, " \t\n\v\"")) { buf_put(b, a, strlen(a)); return; }
  buf_put(b, "\"", 1);
  size_t slashes = 0;
  for (; *a; a++) {
    if (*a == '\\') { slashes++; continue; }
    for (size_t i = 0, n = *a == '"' ? slashes * 2 + 1 : slashes; i < n; i++) buf_put(b, "\\", 1);
    slashes = 0;
    buf_put(b, a, 1);
  }
  for (size_t i = 0; i < slashes * 2; i++) buf_put(b, "\\", 1);
  buf_put(b, "\"", 1);
}

static wchar_t *command_line(int argc, char **argv) {
  buf_t b = {0};
  for (int i = 0; i < argc; i++) {
    if (i) buf_put(&b, " ", 1);
    quote_arg(&b, argv[i]);
  }
  buf_put(&b, "", 1);
  wchar_t *w = widen((const char *)b.p);
  free(b.p);
  return w;
}

// The user's own status line command runs in Git's sh, as Claude Code runs it, and in cmd without Git.
static int run_status_cmd(const char *cmd, const buf_t *in) {
  wchar_t git[MAX_PATH], sh[MAX_PATH] = L"";
  if (SearchPathW(NULL, L"git.exe", NULL, MAX_PATH, git, NULL)) {
    wchar_t *slash = wcsrchr(git, L'\\');
    if (slash) *slash = 0;
    swprintf(sh, MAX_PATH, L"%ls\\..\\bin\\bash.exe", git);
    if (GetFileAttributesW(sh) == INVALID_FILE_ATTRIBUTES) sh[0] = 0;
  }
  wchar_t *line;
  if (sh[0]) {
    char *bash = narrow(sh);
    char *args[] = {bash, "-c", (char *)cmd};
    line = command_line(3, args);
    free(bash);
  } else {
    wchar_t *w = widen(cmd);
    size_t n = wcslen(w) + 32;
    line = malloc(n * sizeof *line);
    swprintf(line, n, L"cmd.exe /d /s /c \"%ls\"", w);
    free(w);
  }
  SECURITY_ATTRIBUTES sa = {sizeof sa, NULL, TRUE};
  HANDLE r, w;
  if (!CreatePipe(&r, &w, &sa, 0)) return 0;
  SetHandleInformation(w, HANDLE_FLAG_INHERIT, 0);
  STARTUPINFOW si = {.cb = sizeof si, .dwFlags = STARTF_USESTDHANDLES};
  si.hStdInput = r;
  si.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  si.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  PROCESS_INFORMATION pi;
  BOOL ok = CreateProcessW(NULL, line, NULL, NULL, TRUE, 0, NULL, NULL, &si, &pi);
  CloseHandle(r);
  DWORD done;
  if (ok && in->len) WriteFile(w, in->p, (DWORD)in->len, &done, NULL);
  CloseHandle(w);
  if (ok) {
    WaitForSingleObject(pi.hProcess, INFINITE);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
  }
  free(line);
  return 0;
}

// Two connected sockets, by way of a socket file that is gone again at once.
static int pair(int out[2]) {
  struct sockaddr_un a = {0};
  a.sun_family = AF_UNIX;
  snprintf(a.sun_path, sizeof a.sun_path, "%s/%s.pair", g_dir, g_id);
  SOCKET l = socket(AF_UNIX, SOCK_STREAM, 0), c = socket(AF_UNIX, SOCK_STREAM, 0), s = INVALID_SOCKET;
  remove_file(a.sun_path);
  if (!bind(l, (struct sockaddr *)&a, sizeof a) && !listen(l, 1) && !connect(c, (struct sockaddr *)&a, sizeof a))
    s = accept(l, NULL, NULL);
  // Another program could have called first: the caller has to be this one.
  int ok = s != INVALID_SOCKET;
  ULONG pid = 0;
  DWORD n = 0;
  if (ok) ok = !WSAIoctl(s, SIO_AF_UNIX_GETPEERPID, NULL, 0, &pid, sizeof pid, &n, NULL, NULL) && pid == GetCurrentProcessId();
  closesocket(l);
  remove_file(a.sun_path);
  if (!ok) return -1;
  out[0] = (int)s;
  out[1] = (int)c;
  cloexec(out[0]);
  cloexec(out[1]);
  return 0;
}

// Starts the program on a new pseudoconsole, in a job of its own.
static int start_program(int argc, char **argv, const char *cwd, char *err, size_t cap) {
  HANDLE in_read, out_write;
  if (!CreatePipe(&in_read, &g_pty_in, NULL, 0) || !CreatePipe(&g_pty_out, &out_write, NULL, 0)) {
    snprintf(err, cap, "no pipes (%lu)", GetLastError());
    return -1;
  }
  HRESULT hr = CreatePseudoConsole((COORD){(SHORT)g_cols, (SHORT)g_rows}, in_read, out_write, 0, &g_pc);
  CloseHandle(in_read);
  CloseHandle(out_write);
  if (FAILED(hr)) { snprintf(err, cap, "no pseudoconsole (%08lx)", (unsigned long)hr); return -1; }

  SIZE_T len = 0;
  InitializeProcThreadAttributeList(NULL, 1, 0, &len);
  STARTUPINFOEXW si = {0};
  si.StartupInfo.cb = sizeof si;
  si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;  // null handles: the program uses the pseudoconsole's
  si.lpAttributeList = malloc(len);
  InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &len);
  UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, g_pc, sizeof g_pc, NULL, NULL);

  wchar_t *line = command_line(argc, argv), *dir = widen(cwd);
  PROCESS_INFORMATION pi;
  g_job = CreateJobObjectW(NULL, NULL);
  // Ctrl+C is off in whatever a detached caller left us, and the program would inherit that.
  SetConsoleCtrlHandler(NULL, FALSE);
  BOOL ok = CreateProcessW(NULL, line, NULL, NULL, FALSE,
                           EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED, NULL, dir, &si.StartupInfo, &pi);
  DWORD e = GetLastError();
  free(line);
  free(dir);
  if (!ok) { snprintf(err, cap, "cannot run %s (error %lu)", argv[0], e); return -1; }
  AssignProcessToJobObject(g_job, pi.hProcess);
  ResumeThread(pi.hThread);
  CloseHandle(pi.hThread);
  g_process = pi.hProcess;
  g_child = (int)pi.dwProcessId;
  return 0;
}

// The worker itself: `spawn` starts this with no console, and `report` is the pipe back to it.
static int serve_main(int argc, char **argv) {
  // still-session serve <report> <dir> <id> <cwd> <cols> <rows> -- argv...
  if (argc < 10) return 2;
  HANDLE report = (HANDLE)(uintptr_t)strtoull(argv[2], NULL, 10);
  SetHandleInformation(report, HANDLE_FLAG_INHERIT, 0);
  snprintf(g_dir, sizeof g_dir, "%s", argv[3]);
  snprintf(g_id, sizeof g_id, "%s", argv[4]);
  const char *cwd = argv[5];
  g_cols = g_rcols = atoi(argv[6]);
  g_rows = g_rrows = atoi(argv[7]);
  if (g_cols < 2) g_cols = g_rcols = 80;
  if (g_rows < 1) g_rows = g_rrows = 24;
  snprintf(g_sock, sizeof g_sock, "%s/%s.sock", g_dir, g_id);
  snprintf(g_log, sizeof g_log, "%s/%s.log", g_dir, g_id);

  char err[1200] = "";
  DWORD w;
#define FAIL(...) do { int n = snprintf(err, sizeof err, "err " __VA_ARGS__); WriteFile(report, err, n, &w, NULL); return 1; } while (0)

  InitializeCriticalSection(&g_pc_lock);
  int sp[2], mp[2];
  if (pair(sp) || pair(mp)) FAIL("cannot make sockets (%d)\n", WSAGetLastError());
  g_sigr = sp[0];
  g_sigw = sp[1];
  g_master = mp[0];
  g_far = mp[1];
  nonblock(g_sigr);
  nonblock(g_master);

  g_listen = (int)socket(AF_UNIX, SOCK_STREAM, 0);
  struct sockaddr_un addr = {0};
  addr.sun_family = AF_UNIX;
  strcpy(addr.sun_path, g_sock);
  remove_file(g_sock);
  if (g_listen < 0 || bind(g_listen, (struct sockaddr *)&addr, sizeof addr) || listen(g_listen, 16))
    FAIL("cannot listen on %s (%d)\n", g_sock, WSAGetLastError());
  cloexec(g_listen);
  nonblock(g_listen);
  log_open();
  memset(g_mode, -1, sizeof g_mode);

  wchar_t *wsock = widen(g_sock), *wid = widen(g_id), *wcwd = widen(cwd);
  SetEnvironmentVariableW(L"STILL_SOCK", wsock);
  SetEnvironmentVariableW(L"STILL_RUN_ID", wid);
  SetEnvironmentVariableW(L"PWD", wcwd);

  g_started = now_ms();
  char why[1100];
  if (start_program(argc - 9, argv + 9, cwd, why, sizeof why)) {
    remove_file(g_sock);
    FAIL("%s\n", why);
  }
#undef FAIL
  g_out_thread = CreateThread(NULL, 0, carry_out, NULL, 0, NULL);
  CloseHandle(CreateThread(NULL, 0, carry_in, NULL, 0, NULL));
  CloseHandle(CreateThread(NULL, 0, wait_child, NULL, 0, NULL));

  uint8_t dims[4] = {g_cols, g_cols >> 8, g_rows, g_rows >> 8};
  record('r', dims, 4);
  g_ring.len = 0;  // the ring starts at g_rcols/g_rrows already

  int n = snprintf(err, sizeof err, "ok %d %d\n", (int)GetCurrentProcessId(), (int)g_child);
  WriteFile(report, err, n, &w, NULL);
  CloseHandle(report);
  loop();
  return 0;
}

static int spawn_main(int argc, char **argv) {
  // still-session spawn <dir> <id> <cwd> <cols> <rows> -- argv...
  if (argc < 9 || strcmp(argv[7], "--")) { fprintf(stderr, "usage: still-session spawn dir id cwd cols rows -- argv...\n"); return 2; }
  for (const char *p = argv[3]; *p; p++)
    if (!((*p >= 'a' && *p <= 'z') || (*p >= '0' && *p <= '9'))) { fprintf(stderr, "bad id\n"); return 2; }
  if (strlen(argv[2]) + strlen(argv[3]) + 7 >= sizeof(((struct sockaddr_un *)0)->sun_path)) {
    fprintf(stderr, "socket path too long\n");
    return 2;
  }

  SECURITY_ATTRIBUTES sa = {sizeof sa, NULL, TRUE};
  HANDLE r, w;
  if (!CreatePipe(&r, &w, &sa, 0)) return 1;
  SetHandleInformation(r, HANDLE_FLAG_INHERIT, 0);

  wchar_t self[MAX_PATH];
  GetModuleFileNameW(NULL, self, MAX_PATH);
  char handle[32];
  snprintf(handle, sizeof handle, "%llu", (unsigned long long)(uintptr_t)w);
  char **args = calloc(argc + 2, sizeof *args);
  args[0] = narrow(self);
  args[1] = "serve";
  args[2] = handle;
  for (int i = 2; i < argc; i++) args[i + 1] = argv[i];
  wchar_t *line = command_line(argc + 1, args);

  // The worker gets the report pipe and nothing else of ours: a caller reading our output must see it end.
  SIZE_T len = 0;
  InitializeProcThreadAttributeList(NULL, 1, 0, &len);
  STARTUPINFOEXW si = {0};
  si.StartupInfo.cb = sizeof si;
  si.lpAttributeList = malloc(len);
  InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &len);
  UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &w, sizeof w, NULL, NULL);
  PROCESS_INFORMATION pi;
  DWORD flags = DETACHED_PROCESS | EXTENDED_STARTUPINFO_PRESENT;
  // Out of the caller's job where that is allowed, so closing the app can't take the sessions with it.
  BOOL ok = CreateProcessW(self, line, NULL, NULL, TRUE, flags | CREATE_BREAKAWAY_FROM_JOB, NULL, NULL, &si.StartupInfo, &pi) ||
            CreateProcessW(self, line, NULL, NULL, TRUE, flags, NULL, NULL, &si.StartupInfo, &pi);
  CloseHandle(w);
  if (!ok) { fprintf(stderr, "worker failed to start (error %lu)\n", GetLastError()); return 1; }

  char b[1300];
  DWORD n = 0, got;
  while (n < sizeof b - 1 && ReadFile(r, b + n, (DWORD)(sizeof b - 1 - n), &got, NULL) && got) n += got;
  b[n] = 0;
  if (!strncmp(b, "ok ", 3)) { fputs(b, stdout); return 0; }
  fprintf(stderr, "%s", n ? b : "worker failed to start\n");
  return 1;
}
