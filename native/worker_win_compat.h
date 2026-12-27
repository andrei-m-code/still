// What worker.c takes from POSIX, said for Windows. Sockets are AF_UNIX, as on the other systems.
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <windows.h>
#include <afunix.h>
#include <errno.h>
#include <fcntl.h>
#include <io.h>
#include <process.h>
#include <share.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <wchar.h>

typedef int ssize_w;
struct iovec { void *iov_base; size_t iov_len; };
#define fsync _commit

// Paths and variables are UTF-8 inside the worker, and UTF-16 at the system's door.
static wchar_t *widen(const char *s) {
  int n = MultiByteToWideChar(CP_UTF8, 0, s, -1, NULL, 0);
  wchar_t *w = malloc((n > 0 ? n : 1) * sizeof *w);
  if (!w) abort();
  w[0] = 0;
  MultiByteToWideChar(CP_UTF8, 0, s, -1, w, n);
  return w;
}
static char *narrow(const wchar_t *w) {
  int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, NULL, 0, NULL, NULL);
  char *s = malloc(n > 0 ? n : 1);
  if (!s) abort();
  s[0] = 0;
  WideCharToMultiByte(CP_UTF8, 0, w, -1, s, n, NULL, NULL);
  return s;
}
static const char *io_getenv(const char *name) {
  wchar_t *wn = widen(name);
  const wchar_t *v = _wgetenv(wn);
  free(wn);
  return v ? narrow(v) : NULL;
}

static int sock_result(int n) {
  if (n != SOCKET_ERROR) return n;
  errno = WSAGetLastError() == WSAEWOULDBLOCK ? EAGAIN : EIO;
  return -1;
}
static int io_read(int fd, void *d, size_t n) { return sock_result(recv((SOCKET)fd, d, (int)n, 0)); }
static int io_write(int fd, const void *d, size_t n) { return sock_result(send((SOCKET)fd, d, (int)n, 0)); }
static void io_close(int fd) { closesocket((SOCKET)fd); }
static int io_writev(int fd, const struct iovec *v, int n) {
  int total = 0;
  for (int i = 0; i < n; i++) {
    if (!v[i].iov_len) continue;
    int w = io_write(fd, v[i].iov_base, v[i].iov_len);
    if (w < 0) return total ? total : -1;
    total += w;
    if ((size_t)w < v[i].iov_len) break;
  }
  return total;
}
// A hook is gone as soon as it has sent, and the worker checks who is calling by the caller's process.
// So it stays until the worker has read what it sent and hung up.
static void io_linger(int fd) {
  DWORD ms = 2000;
  char b[64];
  setsockopt((SOCKET)fd, SOL_SOCKET, SO_RCVTIMEO, (const char *)&ms, sizeof ms);
  shutdown((SOCKET)fd, SD_SEND);
  while (recv((SOCKET)fd, b, sizeof b, 0) > 0) {}
}

static int w_poll(struct pollfd *p, unsigned long n, int timeout) {
  int r = WSAPoll(p, n, timeout);
  if (r == SOCKET_ERROR) errno = EIO;
  return r;
}
#define poll w_poll

static void cloexec(int fd) { SetHandleInformation((HANDLE)(SOCKET)fd, HANDLE_FLAG_INHERIT, 0); }
static void nonblock(int fd) { u_long on = 1; ioctlsocket((SOCKET)fd, FIONBIO, &on); }

static int open_log(const char *path) {
  wchar_t *w = widen(path);
  int fd = _wsopen(w, _O_WRONLY | _O_CREAT | _O_APPEND | _O_BINARY | _O_NOINHERIT, _SH_DENYNO, _S_IREAD | _S_IWRITE);
  free(w);
  return fd;
}
static int log_writev(int fd, const struct iovec *v, int n) {
  int total = 0;
  for (int i = 0; i < n; i++) {
    int w = _write(fd, v[i].iov_base, (unsigned)v[i].iov_len);
    if (w < 0) return total ? total : -1;
    total += w;
  }
  return total;
}
static FILE *open_new(const char *path) {
  wchar_t *w = widen(path);
  FILE *f = _wfopen(w, L"wb");
  free(w);
  return f;
}
static void replace_file(const char *from, const char *to) {
  wchar_t *a = widen(from), *b = widen(to);
  MoveFileExW(a, b, MOVEFILE_REPLACE_EXISTING);
  free(a);
  free(b);
}
static void remove_file(const char *path) {
  wchar_t *w = widen(path);
  DeleteFileW(w);
  free(w);
}
