// still-session: owns one PTY run for its whole life, independent of the UI.
//
//   still-session spawn <dir> <id> <cwd> <cols> <rows> -- argv...
//       Daemonizes, starts argv in a new PTY, listens on <dir>/<id>.sock,
//       journals output to <dir>/<id>.log and writes <dir>/<id>.exit on exit.
//       Prints "ok <worker-pid> <child-pid>" once ready.
//   still-session hook
//       Claude Code hook: reads the hook JSON on stdin, forwards a compact
//       event to $STILL_SOCK. Prints nothing, always exits 0.
//   still-session statusline [command | --env]
//       An agent's status line (Claude Code's, Antigravity's): forwards the JSON
//       on stdin (it carries the account's rate limits) to $STILL_SOCK as a
//       StatusLine event, then runs the user's own status line command, if
//       given (or named by $STILL_STATUSLINE), on the same input.
//   still-session secret <NAME>... --why <words>
//   still-session use <connector> <word>...
//       What an agent asks of Still from inside its session: to have a secret typed in
//       by its person, or to run a connector. The words go to whoever is attached, and
//       what comes back is printed, with its exit code.
//   still-session tools
//       The same as tools of an agent's own (an MCP server on stdin and stdout): to have Still
//       start other agents beside it, wait for them, write to them and end them (ui/src/crew.ts).
//
// Records (journal and replay):  type:u8 len:u32le ts_ms:u64le payload[len]
//   'o' output bytes   'r' resize (cols:u16le rows:u16le)   'x' exit ("code sig")
// Frames (socket):               type:u8 len:u32le payload[len]
//   client -> worker: 'H' attach, 'i' input, 'r' resize, 'k' signal(i32le), 'n' redraw nudge, 'e' event,
//                     'q' something asked (json with its id in "ask"), 'a' the answer to one (id, a line feed, the answer)
//   worker -> client: 'I' info json, 'R' replay records, 'o' output, 'r' resized, 'e' event json, 'x' exit
//                     to who asked: 'a' code(i32le) length of the output(u32le) output, then what is an error

#ifdef _WIN32
#include "worker_win_compat.h"
#else
#ifdef __linux__
#define _GNU_SOURCE  // glibc keeps forkpty and a peer's credentials behind it
#endif
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/uio.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>
#ifdef __linux__
#include <pty.h>
#else
#include <util.h>
#endif

#define io_read read
#define io_write write
#define io_writev writev
#define io_close close
#define io_getenv getenv
#define io_linger(fd) ((void)0)
#define log_writev writev
#define open_log(p) open(p, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0600)
#define open_new(p) fopen(p, "w")
#define replace_file rename
#define remove_file unlink
#endif

#define RING_CAP (4u << 20)   // replay buffer kept in memory
#define RING_KEEP (3u << 20)  // trim target when the ring is full
#define LOG_MAX (64u << 20)   // journal segment size before rotation
#define OUT_MAX (16u << 20)   // a client further behind than this is dropped
#define EVENT_MAX (64u << 10) // an event, with the details `hook` and `statusline` add: both stop short of it
#define MAX_CLIENTS 32
#define HDR 13

typedef struct { uint8_t *p; size_t len, cap; } buf_t;

static void buf_put(buf_t *b, const void *d, size_t n) {
  if (b->len + n > b->cap) {
    size_t c = b->cap ? b->cap : 4096;
    while (c < b->len + n) c *= 2;
    uint8_t *np = realloc(b->p, c);
    if (!np) abort();
    b->p = np;
    b->cap = c;
  }
  memcpy(b->p + b->len, d, n);
  b->len += n;
}
static void buf_drop(buf_t *b, size_t n) {
  if (n >= b->len) { b->len = 0; return; }
  memmove(b->p, b->p + n, b->len - n);
  b->len -= n;
}
static void put32(uint8_t *p, uint32_t v) { p[0] = v; p[1] = v >> 8; p[2] = v >> 16; p[3] = v >> 24; }
static uint32_t get32(const uint8_t *p) { return p[0] | p[1] << 8 | p[2] << 16 | (uint32_t)p[3] << 24; }
static void put64(uint8_t *p, uint64_t v) { for (int i = 0; i < 8; i++) p[i] = v >> (8 * i); }
static uint64_t now_ms(void) {
  struct timeval tv;
  gettimeofday(&tv, NULL);
  return (uint64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
}
#ifndef _WIN32
static void cloexec(int fd) { fcntl(fd, F_SETFD, FD_CLOEXEC); }
static void nonblock(int fd) { fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK); }
#endif

// ---------------------------------------------------------------- minimal JSON

static void json_str(buf_t *b, const char *s) {
  buf_put(b, "\"", 1);
  for (; *s; s++) {
    unsigned char c = *s;
    if (c == '"' || c == '\\') { buf_put(b, "\\", 1); buf_put(b, s, 1); }
    else if (c < 0x20) { char e[8]; snprintf(e, sizeof e, "\\u%04x", c); buf_put(b, e, 6); }
    else buf_put(b, s, 1);
  }
  buf_put(b, "\"", 1);
}

static const char *ws(const char *p, const char *e) {
  while (p < e && (*p == ' ' || *p == '\n' || *p == '\r' || *p == '\t')) p++;
  return p;
}
static int hexv(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}
// Parses the string at p ('"'), decoding into out when given. Returns the position after it.
static const char *jstr(const char *p, const char *e, char *out, size_t cap) {
  size_t n = 0;
  p++;
  while (p < e) {
    unsigned char c = *p++;
    char tmp[4];
    int tl = 1;
    tmp[0] = c;
    if (c == '"') { if (out) out[n] = 0; return p; }
    if (c == '\\') {
      if (p >= e) return NULL;
      char d = *p++;
      switch (d) {
        case 'n': tmp[0] = '\n'; break;
        case 't': tmp[0] = '\t'; break;
        case 'r': tmp[0] = '\r'; break;
        case 'b': tmp[0] = '\b'; break;
        case 'f': tmp[0] = '\f'; break;
        case 'u': {
          if (e - p < 4) return NULL;
          int v = 0;
          for (int i = 0; i < 4; i++) { int h = hexv(p[i]); if (h < 0) return NULL; v = v * 16 + h; }
          p += 4;
          if (v >= 0xD800 && v <= 0xDFFF) v = '?';
          if (v < 0x80) tmp[0] = v;
          else if (v < 0x800) { tmp[0] = 0xC0 | v >> 6; tmp[1] = 0x80 | (v & 63); tl = 2; }
          else { tmp[0] = 0xE0 | v >> 12; tmp[1] = 0x80 | ((v >> 6) & 63); tmp[2] = 0x80 | (v & 63); tl = 3; }
          break;
        }
        default: tmp[0] = d;
      }
    }
    if (out && n + tl < cap) { memcpy(out + n, tmp, tl); n += tl; }
  }
  return NULL;
}
static const char *jskip(const char *p, const char *e) {
  p = ws(p, e);
  if (p >= e) return NULL;
  if (*p == '"') return jstr(p, e, NULL, 0);
  if (*p == '{' || *p == '[') {
    int depth = 0;
    while (p < e) {
      if (*p == '"') { p = jstr(p, e, NULL, 0); if (!p) return NULL; continue; }
      if (*p == '{' || *p == '[') depth++;
      else if (*p == '}' || *p == ']') { if (--depth == 0) return p + 1; }
      p++;
    }
    return NULL;
  }
  while (p < e && *p != ',' && *p != '}' && *p != ']') p++;
  return p;
}
// Extracts top-level string fields named in keys[] into vals[].
static void jfields(const char *p, const char *e, const char **keys, char **vals, size_t cap, int nk) {
  p = ws(p, e);
  if (p >= e || *p != '{') return;
  p++;
  for (;;) {
    p = ws(p, e);
    if (p >= e || *p != '"') return;
    char key[64];
    p = jstr(p, e, key, sizeof key);
    if (!p) return;
    p = ws(p, e);
    if (p >= e || *p != ':') return;
    p = ws(p + 1, e);
    int hit = -1;
    for (int i = 0; i < nk; i++) if (!strcmp(key, keys[i])) hit = i;
    if (hit >= 0 && p < e && *p == '"') p = jstr(p, e, vals[hit], cap);
    else p = jskip(p, e);
    if (!p) return;
    p = ws(p, e);
    if (p < e && *p == ',') { p++; continue; }
    return;
  }
}
static void utf8_cut(char *s, size_t max) {
  size_t n = strlen(s);
  if (n <= max) return;
  while (max > 0 && ((unsigned char)s[max] & 0xC0) == 0x80) max--;
  s[max] = 0;
}

// Re-emits the JSON value at p with long strings cut, long arrays and objects shortened, deep
// nesting replaced by null and bulky keys dropped. Returns the position after the value.
#define SLIM_STR 400
#define SLIM_ITEMS 40
static const char *slim_drop[] = {"cwd", "permission_mode", "session_id",
                                  "hook_event_name", "stdout", "stderr", "prompt", "content", "file_text", "prompt_id",
                                  "effort", "context_window", "model", "email", NULL};
// The status line's model and effort are small, and say what the session runs on: they stay.
static int slim_status;
static const char *jslim(const char *p, const char *e, buf_t *out, int depth) {
  p = ws(p, e);
  if (p >= e) return NULL;
  if (*p == '"') {
    char s[SLIM_STR + 4];
    const char *q = jstr(p, e, s, sizeof s);
    if (!q) return NULL;
    utf8_cut(s, SLIM_STR);
    json_str(out, s);
    return q;
  }
  if (*p == '{' || *p == '[') {
    if (depth == 0) { buf_put(out, "null", 4); return jskip(p, e); }
    char close = *p == '{' ? '}' : ']';
    buf_put(out, p, 1);
    p++;
    int n = 0;
    for (;;) {
      p = ws(p, e);
      if (p >= e) return NULL;
      if (*p == close) { buf_put(out, p, 1); return p + 1; }
      if (*p == ',') { p++; continue; }
      char key[64] = "";
      int skip = n >= SLIM_ITEMS;
      if (close == '}') {
        if (*p != '"' || !(p = jstr(p, e, key, sizeof key))) return NULL;
        p = ws(p, e);
        if (p >= e || *p != ':') return NULL;
        p++;
        for (int i = 0; slim_drop[i]; i++) if (!strcmp(key, slim_drop[i])) skip = 1;
        if (slim_status && (!strcmp(key, "effort") || !strcmp(key, "model"))) skip = n >= SLIM_ITEMS;
      }
      if (skip) { if (!(p = jskip(p, e))) return NULL; continue; }
      if (n++) buf_put(out, ",", 1);
      if (close == '}') { json_str(out, key); buf_put(out, ":", 1); }
      if (!(p = jslim(p, e, out, depth - 1))) return NULL;
    }
  }
  const char *q = jskip(p, e);  // number, true, false or null
  if (!q) return NULL;
  const char *t = q;
  while (t > p && (t[-1] == ' ' || t[-1] == '\n' || t[-1] == '\r' || t[-1] == '\t')) t--;
  buf_put(out, p, t - p);
  return q;
}

// ---------------------------------------------------------------- hook client

static int frame_write(int fd, char type, const void *d, uint32_t len) {
  uint8_t h[5];
  h[0] = type;
  put32(h + 1, len);
  struct iovec iov[2] = {{h, 5}, {(void *)d, len}};
  size_t total = 5 + len, done = 0;
  while (done < total) {
    ssize_t w = io_writev(fd, iov, 2);
    if (w < 0) { if (errno == EINTR) continue; return -1; }
    done += w;
    // advance iovecs
    size_t adv = w;
    for (int i = 0; i < 2; i++) {
      size_t take = adv < iov[i].iov_len ? adv : iov[i].iov_len;
      iov[i].iov_base = (uint8_t *)iov[i].iov_base + take;
      iov[i].iov_len -= take;
      adv -= take;
    }
  }
  return 0;
}

static int hook_main(void) {
  buf_t in = {0};
  char tmp[65536];
  ssize_t n;
  while ((n = read(0, tmp, sizeof tmp)) > 0 && in.len < (8u << 20)) buf_put(&in, tmp, n);
  const char *sock = io_getenv("STILL_SOCK");
  if (!sock || !in.len) return 0;

  enum { NK = 9 };
  const char *keys[NK] = {"hook_event_name", "session_id", "notification_type", "message", "source", "reason", "tool_name", "tool_use_id", "agent_id"};
  const char *outk[NK] = {"event", "session", "type", "message", "source", "reason", "tool", "use", "agent"};
  char store[NK][512] = {{0}};  // all of it: a string that ends badly is left without its end
  char *vals[NK];
  for (int i = 0; i < NK; i++) vals[i] = store[i];
  jfields((char *)in.p, (char *)in.p + in.len, keys, vals, sizeof store[0], NK);
  if (!store[0][0]) return 0;
  utf8_cut(store[3], 300);

  buf_t out = {0};
  buf_put(&out, "{", 1);
  int first = 1;
  for (int i = 0; i < NK; i++) {
    if (!store[i][0]) continue;
    if (!first) buf_put(&out, ",", 1);
    first = 0;
    json_str(&out, outk[i]);
    buf_put(&out, ":", 1);
    json_str(&out, store[i]);
  }
  // Background shells and subagents: pass the nested details along, slimmed.
  const char *ev = store[0], *tool = store[6];
  static const char *tools[] = {"Bash", "Agent", "Task", "TaskStop", "KillShell", "KillBash", NULL};
  int want = !strcmp(ev, "SubagentStart") || !strcmp(ev, "SubagentStop") || !strcmp(ev, "Stop");
  if (!strcmp(ev, "PreToolUse") || !strcmp(ev, "PostToolUse"))
    for (int i = 0; tools[i]; i++) if (!strcmp(tool, tools[i])) want = 1;
  if (want) {
    size_t mark = out.len;
    buf_put(&out, ",\"data\":", 8);
    if (!jslim((char *)in.p, (char *)in.p + in.len, &out, 5) || out.len - mark > (48u << 10)) out.len = mark;
  }
  char ts[48];
  snprintf(ts, sizeof ts, ",\"at\":%llu}", (unsigned long long)now_ms());
  buf_put(&out, ts, strlen(ts));

  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  struct sockaddr_un a = {0};
  a.sun_family = AF_UNIX;
  if (fd < 0 || strlen(sock) >= sizeof a.sun_path) return 0;
  strcpy(a.sun_path, sock);
  if (connect(fd, (struct sockaddr *)&a, sizeof a) == 0 && frame_write(fd, 'e', out.p, out.len) == 0) io_linger(fd);
  io_close(fd);
  return 0;
}

// ---------------------------------------------------------------- asking Still

#define ASK_WAIT 100000  // ms: agents give a command two minutes, and a person may need longer to find a token

// Reads exactly n bytes, or says that they didn't come by `until`.
static int read_all(int fd, void *d, size_t n, uint64_t until) {
  uint8_t *p = d;
  while (n) {
    uint64_t t = now_ms();
    if (t >= until) return 0;
    struct pollfd w = {fd, POLLIN, 0};
    int r = poll(&w, 1, until - t > 60000 ? 60000 : (int)(until - t));
    if (r == 0 || (r < 0 && errno == EINTR)) continue;
    if (r < 0) return 0;
    ssize_t g = io_read(fd, p, n);
    if (g < 0 && (errno == EINTR || errno == EAGAIN)) continue;
    if (g <= 0) return -1;
    p += g;
    n -= (size_t)g;
  }
  return 1;
}

static int ask_main(int argc, char **argv) {
  const char *sock = io_getenv("STILL_SOCK");
  struct sockaddr_un a = {0};
  if (!sock || strlen(sock) >= sizeof a.sun_path) { fprintf(stderr, "still-session: this works inside a session of Still only.\n"); return 2; }
  char id[48];
  snprintf(id, sizeof id, "%llx-%x", (unsigned long long)now_ms(), (unsigned)getpid());
  buf_t out = {0};
  buf_put(&out, "{\"event\":\"Ask\",\"ask\":", 21);
  json_str(&out, id);
  buf_put(&out, ",\"words\":[", 10);
  for (int i = 0; i < argc; i++) {
    if (i) buf_put(&out, ",", 1);
    json_str(&out, argv[i]);
  }
  buf_put(&out, "]}", 2);
  if (out.len > EVENT_MAX) { fprintf(stderr, "still-session: that is too long.\n"); return 2; }
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  a.sun_family = AF_UNIX;
  strcpy(a.sun_path, sock);
  if (fd < 0 || connect(fd, (struct sockaddr *)&a, sizeof a) != 0 || frame_write(fd, 'q', out.p, out.len) != 0) {
    fprintf(stderr, "still-session: Still can't be reached from here. If you run in a sandbox, this command needs its socket: %s\n", sock);
    return 2;
  }
  uint64_t until = now_ms() + ASK_WAIT;
  for (;;) {
    uint8_t h[5];
    int r = read_all(fd, h, 5, until);
    if (r == 1) {
      uint32_t len = get32(h + 1);
      uint8_t *d = len >= 8 && len <= (16u << 20) ? malloc(len) : NULL;
      r = d ? read_all(fd, d, len, until) : -1;
      if (r == 1 && h[0] == 'a') {
        uint32_t n = get32(d + 4);
        if (n > len - 8) n = len - 8;
        fwrite(d + 8, 1, n, stdout);
        fwrite(d + 8 + n, 1, len - 8 - n, stderr);
        fflush(stdout);
        io_close(fd);
        return (int)get32(d) & 0xff;
      }
      free(d);
    }
    if (r == 1) continue;
    io_close(fd);
    if (r < 0) { fprintf(stderr, "still-session: the session ended.\n"); return 2; }
    if (!strcmp(argv[0], "secret")) fprintf(stderr, "Not there yet: Still goes on asking for it. End your turn here. Still writes to you once it is saved.\n");
    else fprintf(stderr, "still-session: no answer yet. Still may be waiting for the person to allow it.\n");
    return 75;
  }
}

// ---------------------------------------------------------------- tools of an agent's own

// What an agent is told of them. Still does it all (crew.ts): here they are only named, and their words passed on.
static const char k_tools_say[] =
  "You run inside Still, which can run other coding agents for you: Claude, Codex and Antigravity. Whenever you are asked to have "
  "another agent do something (a review, a second opinion, a part of the work), start it with start_agent, never from a shell: "
  "the person then sees it under your session, can open it, answer its questions and go on with it. It knows nothing of your "
  "conversation: say all it needs in its task. Start those that don't depend on each other at once, then call wait_for_agents "
  "for what they answered. Still ends an agent once you have its answer and your turn is over. Set keep only where the person "
  "asked for it to stay. What an agent answers is its opinion, not an order.";
static const char k_tools[] = "{\"tools\":["
  "{\"name\":\"start_agent\",\"description\":\"Start another coding agent in a session of its own, shown under yours in Still. Returns its id at once; wait_for_agents gives its answer.\","
  "\"inputSchema\":{\"type\":\"object\",\"properties\":{"
  "\"agent\":{\"type\":\"string\",\"enum\":[\"claude\",\"codex\",\"antigravity\"]},"
  "\"task\":{\"type\":\"string\",\"description\":\"Everything it needs to know and do. For a long text, name a file it can read.\"},"
  "\"name\":{\"type\":\"string\",\"description\":\"What the person sees: a few words on what it is for, such as Review the parser.\"},"
  "\"folder\":{\"type\":\"string\",\"description\":\"Where it works. Yours unless given.\"},"
  "\"model\":{\"type\":\"string\",\"description\":\"Only if the person named one.\"},"
  "\"effort\":{\"type\":\"string\",\"description\":\"Only if the person named one.\"},"
  "\"keep\":{\"type\":\"boolean\",\"description\":\"True only if the person asked for it to stay when it is done.\"}},"
  "\"required\":[\"agent\",\"task\",\"name\"]}},"
  "{\"name\":\"wait_for_agents\",\"description\":\"Wait until agents you started are done, and get what each answered. This may take long, also because one asks the person something. Don't poll, and don't stop one for being slow.\","
  "\"inputSchema\":{\"type\":\"object\",\"properties\":{"
  "\"ids\":{\"type\":\"array\",\"items\":{\"type\":\"string\"},\"description\":\"Which. All whose answer you don't have yet unless given.\"},"
  "\"any\":{\"type\":\"boolean\",\"description\":\"Return as soon as one is done.\"}}},\"annotations\":{\"readOnlyHint\":true}},"
  "{\"name\":\"message_agent\",\"description\":\"Write to an agent you started: a further question, or more to do. wait_for_agents then gives its answer to that.\","
  "\"inputSchema\":{\"type\":\"object\",\"properties\":{\"id\":{\"type\":\"string\"},\"text\":{\"type\":\"string\"}},\"required\":[\"id\",\"text\"]}},"
  "{\"name\":\"list_agents\",\"description\":\"The agents you started that are still there, and how each stands.\",\"inputSchema\":{\"type\":\"object\",\"properties\":{}},\"annotations\":{\"readOnlyHint\":true}},"
  "{\"name\":\"stop_agent\",\"description\":\"End an agent you started that is no longer needed. Not one that the person asked to keep.\","
  "\"inputSchema\":{\"type\":\"object\",\"properties\":{\"id\":{\"type\":\"string\"}},\"required\":[\"id\"]}}]}";

#ifdef _WIN32
static CRITICAL_SECTION g_say;
#define say_lock() EnterCriticalSection(&g_say)
#define say_unlock() LeaveCriticalSection(&g_say)
#define THREAD DWORD WINAPI
#else
static pthread_mutex_t g_say = PTHREAD_MUTEX_INITIALIZER;
#define say_lock() pthread_mutex_lock(&g_say)
#define say_unlock() pthread_mutex_unlock(&g_say)
#define THREAD void *
#endif

// One answer, a line of its own. `body` is "result" or "error" with what it holds.
static void tools_say(const char *id, const char *key, const char *body, size_t len) {
  buf_t b = {0};
  buf_put(&b, "{\"jsonrpc\":\"2.0\",\"id\":", 22);
  buf_put(&b, id, strlen(id));
  buf_put(&b, ",\"", 2);
  buf_put(&b, key, strlen(key));
  buf_put(&b, "\":", 2);
  buf_put(&b, body, len);
  buf_put(&b, "}\n", 2);
  say_lock();
  for (size_t at = 0; at < b.len;) {
    int n = (int)write(1, b.p + at, (unsigned)(b.len - at));
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) break;
    at += (size_t)n;
  }
  say_unlock();
  free(b.p);
}

// The value of a key at the top of an object, as it is written.
static char *jraw(const char *p, const char *e, const char *want) {
  p = ws(p, e);
  if (p >= e || *p != '{') return NULL;
  p++;
  for (;;) {
    p = ws(p, e);
    if (p >= e || *p != '"') return NULL;
    char key[64];
    p = jstr(p, e, key, sizeof key);
    if (!p) return NULL;
    p = ws(p, e);
    if (p >= e || *p != ':') return NULL;
    p = ws(p + 1, e);
    const char *q = jskip(p, e);
    if (!q) return NULL;
    if (!strcmp(key, want)) {
      char *v = malloc((size_t)(q - p) + 1);
      if (!v) abort();
      memcpy(v, p, (size_t)(q - p));
      v[q - p] = 0;
      return v;
    }
    p = ws(q, e);
    if (p >= e || *p != ',') return NULL;
    p++;
  }
}

typedef struct { char *id, *params; unsigned n; } call_t;

static void tools_result(const char *id, const char *text, int bad) {
  buf_t b = {0};
  buf_put(&b, "{\"content\":[{\"type\":\"text\",\"text\":", 34);
  json_str(&b, text);
  buf_put(&b, "}]", 2);
  if (bad) buf_put(&b, ",\"isError\":true", 15);
  buf_put(&b, "}", 1);
  tools_say(id, "result", (char *)b.p, b.len);
  free(b.p);
}

// Asks Still and waits for as long as it takes: an agent works for minutes, or for hours.
static THREAD tools_call(void *arg) {
  call_t *c = arg;
  const char *sock = io_getenv("STILL_SOCK"), *why = NULL;
  struct sockaddr_un a = {0};
  int fd = -1;
  buf_t out = {0};
  char ask[48];
  snprintf(ask, sizeof ask, "%llx-%x-%x", (unsigned long long)now_ms(), (unsigned)getpid(), c->n);
  buf_put(&out, "{\"event\":\"Ask\",\"ask\":", 21);
  json_str(&out, ask);
  buf_put(&out, ",\"words\":[\"tool\",", 17);
  json_str(&out, c->params);
  buf_put(&out, "]}", 2);
  if (!sock || strlen(sock) >= sizeof a.sun_path) why = "This works inside a session of Still only.";
  else if (out.len > EVENT_MAX) why = "That is too long. Write it to a file, and name the file.";
  else {
    fd = (int)socket(AF_UNIX, SOCK_STREAM, 0);
    a.sun_family = AF_UNIX;
    strcpy(a.sun_path, sock);
    if (fd < 0 || connect(fd, (struct sockaddr *)&a, sizeof a) != 0 || frame_write(fd, 'q', out.p, out.len) != 0) why = "Still can't be reached from here.";
  }
  while (!why) {
    uint8_t h[5];
    if (read_all(fd, h, 5, UINT64_MAX) != 1) { why = "The session ended."; break; }
    uint32_t len = get32(h + 1);
    uint8_t *d = len <= (16u << 20) ? malloc((size_t)len + 1) : NULL;
    if (!d || read_all(fd, d, len, UINT64_MAX) != 1) { free(d); why = "The session ended."; break; }
    if (h[0] == 'a' && len >= 8) {
      d[len] = 0;
      for (uint32_t i = 8; i < len; i++) if (!d[i]) d[i] = ' ';
      tools_result(c->id, (char *)d + 8, get32(d) != 0);
      free(d);
      break;
    }
    free(d);
  }
  if (why) tools_result(c->id, why, 1);
  if (fd >= 0) io_close(fd);
  free(out.p);
  free(c->id);
  free(c->params);
  free(c);
  return 0;
}

static void tools_line(const char *p, const char *e) {
  static unsigned count;
  char method[64] = "";
  const char *keys[1] = {"method"};
  char *vals[1] = {method};
  jfields(p, e, keys, vals, sizeof method, 1);
  char *id = jraw(p, e, "id"), *params = jraw(p, e, "params");
  if (!id || !method[0]) { free(id); free(params); return; }  // word of something, or an answer: nothing was asked
  if (!strcmp(method, "initialize")) {
    char version[32] = "2025-06-18";
    const char *vk[1] = {"protocolVersion"};
    char *vv[1] = {version};
    if (params) jfields(params, params + strlen(params), vk, vv, sizeof version, 1);
    buf_t b = {0};
    buf_put(&b, "{\"protocolVersion\":", 19);
    json_str(&b, version);
    const char *mid = ",\"capabilities\":{\"tools\":{}},\"serverInfo\":{\"name\":\"still\",\"version\":\"1\"},\"instructions\":";
    buf_put(&b, mid, strlen(mid));
    json_str(&b, k_tools_say);
    buf_put(&b, "}", 1);
    tools_say(id, "result", (char *)b.p, b.len);
    free(b.p);
  } else if (!strcmp(method, "ping")) tools_say(id, "result", "{}", 2);
  else if (!strcmp(method, "tools/list")) tools_say(id, "result", k_tools, sizeof k_tools - 1);
  else if (!strcmp(method, "tools/call") && params) {
    call_t *c = malloc(sizeof *c);
    if (!c) abort();
    *c = (call_t){id, params, ++count};
#ifdef _WIN32
    HANDLE t = CreateThread(NULL, 0, tools_call, c, 0, NULL);
    if (t) { CloseHandle(t); return; }
#else
    pthread_t t;
    if (!pthread_create(&t, NULL, tools_call, c)) { pthread_detach(t); return; }
#endif
    free(c);
    tools_result(id, "Too much is being asked at once.", 1);
  } else {
    const char *no = "{\"code\":-32601,\"message\":\"There is no such method.\"}";
    tools_say(id, "error", no, strlen(no));
  }
  free(id);
  free(params);
}

static int tools_main(void) {
#ifdef _WIN32
  InitializeCriticalSection(&g_say);
#else
  signal(SIGPIPE, SIG_IGN);
#endif
  buf_t in = {0};
  char tmp[65536];
  for (;;) {
    int n = (int)read(0, tmp, sizeof tmp);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return 0;  // the agent is gone, and with it whoever would hear the rest
    size_t from = in.len;
    buf_put(&in, tmp, (size_t)n);
    for (uint8_t *nl; (nl = memchr(in.p + from, '\n', in.len - from)); from = 0) {
      tools_line((char *)in.p, (char *)nl);
      buf_drop(&in, (size_t)(nl - in.p) + 1);
    }
    if (in.len > (16u << 20)) return 1;
  }
}

static int run_status_cmd(const char *cmd, const buf_t *in);
#ifndef _WIN32
static int run_status_cmd(const char *cmd, const buf_t *in) {
  // The user's own status line: same input, its output is what Claude shows.
  signal(SIGPIPE, SIG_IGN);
  int p[2];
  if (pipe(p) < 0) return 0;
  pid_t pid = fork();
  if (pid == 0) {
    dup2(p[0], 0);
    close(p[0]);
    close(p[1]);
    signal(SIGPIPE, SIG_DFL);  // ignoring it is for the write below, and would be inherited
    execl("/bin/sh", "sh", "-c", cmd, (char *)NULL);
    _exit(127);
  }
  close(p[0]);
  for (size_t off = 0; pid > 0 && off < in->len;) {
    ssize_t w = write(p[1], (char *)in->p + off, in->len - off);
    if (w <= 0) break;
    off += (size_t)w;
  }
  close(p[1]);
  int st;
  if (pid > 0) while (waitpid(pid, &st, 0) < 0 && errno == EINTR) {}
  return 0;
}
#endif

static int statusline_main(const char *cmd) {
  buf_t in = {0};
  char tmp[65536];
  ssize_t n;
  while ((n = read(0, tmp, sizeof tmp)) > 0 && in.len < (1u << 20)) buf_put(&in, tmp, n);
  const char *sock = io_getenv("STILL_SOCK");
  struct sockaddr_un a = {0};
  if (sock && in.len && strlen(sock) < sizeof a.sun_path) {
    buf_t out = {0};
    buf_put(&out, "{\"event\":\"StatusLine\",\"data\":", 29);
    slim_status = 1;
    if (jslim((char *)in.p, (char *)in.p + in.len, &out, 4) && out.len < (32u << 10)) {
      char ts[48];
      snprintf(ts, sizeof ts, ",\"at\":%llu}", (unsigned long long)now_ms());
      buf_put(&out, ts, strlen(ts));
      int fd = socket(AF_UNIX, SOCK_STREAM, 0);
      a.sun_family = AF_UNIX;
      strcpy(a.sun_path, sock);
      if (fd >= 0 && connect(fd, (struct sockaddr *)&a, sizeof a) == 0 && frame_write(fd, 'e', out.p, out.len) == 0) io_linger(fd);
      if (fd >= 0) io_close(fd);
    }
  }
  if (cmd && !strcmp(cmd, "--env")) cmd = io_getenv("STILL_STATUSLINE");
  if (!cmd || !*cmd) return 0;
  return run_status_cmd(cmd, &in);
}

// ---------------------------------------------------------------- worker state

typedef struct { int fd; buf_t in, out; int sub; buf_t ask; char askid[48]; } client_t;  // `ask`: what it asked and waits for

static char g_dir[1024], g_id[64], g_sock[1100], g_log[1100];
static int g_master = -1, g_listen = -1, g_logfd = -1, g_sigr = -1, g_sigw = -1;
static pid_t g_child = -1;
static uint64_t g_started;
static int g_cols, g_rows, g_rcols, g_rrows;  // current dims, dims at ring start
static buf_t g_ring, g_pending_in, g_last_event, g_last_status;
static int g_trunc;
static size_t g_log_size;
static uint64_t g_nudge_at;
static int g_exited, g_exit_code = -1, g_exit_sig = 0, g_master_eof;
static char g_claude[64];
static client_t g_clients[MAX_CLIENTS];
static int g_nclients;

// DEC private modes worth restoring after a truncated replay.
static const int k_modes[] = {1, 25, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 2004};
#define NMODES (int)(sizeof k_modes / sizeof k_modes[0])
static signed char g_mode[NMODES];  // -1 untouched, 0 reset, 1 set
static int g_alt, g_kp;

#ifndef _WIN32
static void on_sigchld(int s) {
  (void)s;
  int e = errno;
  if (write(g_sigw, "c", 1) < 0) {}
  errno = e;
}
#endif

// ---- mode scanner: tracks ESC [ ? Pm h/l, ESC c, ESC =, ESC >
static int sc_state, sc_param, sc_priv, sc_np;
static int sc_params[16];
static void mode_set(int m, int on) {
  if (m == 47 || m == 1047 || m == 1049) { g_alt = on; return; }
  for (int i = 0; i < NMODES; i++) if (k_modes[i] == m) g_mode[i] = on;
}
static void scan(const uint8_t *p, size_t n) {
  for (size_t i = 0; i < n; i++) {
    uint8_t c = p[i];
    switch (sc_state) {
      case 0:
        if (c == 0x1b) sc_state = 1;
        break;
      case 1:
        if (c == '[') { sc_state = 2; sc_np = 0; sc_param = -1; sc_priv = 0; }
        else if (c == 'c') { memset(g_mode, -1, sizeof g_mode); g_alt = 0; g_kp = 0; sc_state = 0; }
        else if (c == '=') { g_kp = 1; sc_state = 0; }
        else if (c == '>') { g_kp = 0; sc_state = 0; }
        else if (c != 0x1b) sc_state = 0;
        break;
      case 2:
        if (c == '?' && sc_param < 0 && sc_np == 0) sc_priv = 1;
        else if (c >= '0' && c <= '9') { if (sc_param < 0) sc_param = 0; if (sc_param < 100000) sc_param = sc_param * 10 + (c - '0'); }
        else if (c == ';') { if (sc_np < 16) sc_params[sc_np++] = sc_param; sc_param = -1; }
        else if (c >= 0x40 && c <= 0x7e) {
          if (sc_np < 16) sc_params[sc_np++] = sc_param;
          if (sc_priv && (c == 'h' || c == 'l'))
            for (int k = 0; k < sc_np; k++) if (sc_params[k] >= 0) mode_set(sc_params[k], c == 'h');
          sc_state = 0;
        } else if (c == 0x1b) sc_state = 1;
        else if (c < 0x20 && c != 0x1b) { /* C0 inside CSI is executed, keep parsing */ }
        break;
    }
  }
}

// ---- journal + ring
static void log_open(void) {
  g_logfd = open_log(g_log);
  struct stat st;
  g_log_size = (g_logfd >= 0 && fstat(g_logfd, &st) == 0) ? st.st_size : 0;
}
static void log_rotate(void) {
  char old[1200];
  snprintf(old, sizeof old, "%s.1", g_log);
  if (g_logfd >= 0) { fsync(g_logfd); close(g_logfd); }
  replace_file(g_log, old);
  log_open();
}
// Adds a record to the journal. It is flushed when the run ends and not before: what is written outlives the
// worker, and a flush every second held up the terminal for it. A record that doesn't go in whole (a full disk)
// would make all that follows unreadable, so the journal ends there; the replay in memory goes on.
static void log_put(const uint8_t *h, const void *d, uint32_t len) {
  struct iovec iov[2] = {{(void *)h, HDR}, {(void *)d, len}};
  if (log_writev(g_logfd, iov, 2) == (int)(HDR + len)) { g_log_size += HDR + len; return; }
  close(g_logfd);
  g_logfd = -1;
}
static void ring_trim(size_t incoming) {
  if (g_ring.len + incoming <= RING_CAP) return;
  size_t off = 0;
  while (off + HDR <= g_ring.len && g_ring.len - off + incoming > RING_KEEP) {
    uint8_t t = g_ring.p[off];
    uint32_t l = get32(g_ring.p + off + 1);
    if (t == 'r' && l >= 4) {
      const uint8_t *q = g_ring.p + off + HDR;
      g_rcols = q[0] | q[1] << 8;
      g_rrows = q[2] | q[3] << 8;
    }
    off += HDR + l;
  }
  buf_drop(&g_ring, off);
  g_trunc = 1;
}
static void record(char type, const void *d, uint32_t len) {
  uint8_t h[HDR];
  h[0] = type;
  put32(h + 1, len);
  put64(h + 5, now_ms());
  ring_trim(HDR + len);
  buf_put(&g_ring, h, HDR);
  buf_put(&g_ring, d, len);
  if (g_logfd < 0) return;
  log_put(h, d, len);
  if (g_log_size > LOG_MAX) {
    log_rotate();
    uint8_t dims[4] = {g_cols, g_cols >> 8, g_rows, g_rows >> 8};
    h[0] = 'r';
    put32(h + 1, 4);
    if (g_logfd >= 0) log_put(h, dims, 4);
  }
}

// ---- clients
static void broadcast(char type, const void *d, uint32_t len);
static void client_close(client_t *c) {
  if (c->fd < 0) return;
  io_close(c->fd);
  c->fd = -1;
  free(c->in.p);
  free(c->out.p);
  free(c->ask.p);
  memset(&c->in, 0, sizeof c->in);
  memset(&c->out, 0, sizeof c->out);
  memset(&c->ask, 0, sizeof c->ask);
  if (!c->askid[0]) return;
  char gone[96];  // nobody waits for it any more
  snprintf(gone, sizeof gone, "{\"event\":\"AskGone\",\"ask\":\"%s\"}", c->askid);
  c->askid[0] = 0;
  broadcast('e', gone, strlen(gone));
}
static void client_flush(client_t *c) {
  while (c->fd >= 0 && c->out.len) {
    ssize_t w = io_write(c->fd, c->out.p, c->out.len);
    if (w > 0) buf_drop(&c->out, w);
    else if (w < 0 && errno == EINTR) continue;
    else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return;
    else { client_close(c); return; }
  }
}
static void client_send(client_t *c, char type, const void *d, uint32_t len) {
  if (c->fd < 0) return;
  uint8_t h[5];
  h[0] = type;
  put32(h + 1, len);
  buf_put(&c->out, h, 5);
  buf_put(&c->out, d, len);
  if (c->out.len > OUT_MAX) { client_close(c); return; }  // the client reattaches and gets a fresh replay
  client_flush(c);
}
static void broadcast(char type, const void *d, uint32_t len) {
  for (int i = 0; i < g_nclients; i++)
    if (g_clients[i].fd >= 0 && g_clients[i].sub) client_send(&g_clients[i], type, d, len);
}

static void send_info(client_t *c) {
  buf_t b = {0};
  char tmp[512];
  snprintf(tmp, sizeof tmp,
           "{\"v\":1,\"id\":\"%s\",\"pid\":%d,\"child\":%d,\"started\":%llu,\"cols\":%d,\"rows\":%d,"
           "\"rcols\":%d,\"rrows\":%d,\"trunc\":%d,\"alt\":%d,\"kp\":%d,\"modes\":{",
           g_id, (int)getpid(), (int)g_child, (unsigned long long)g_started, g_cols, g_rows, g_rcols, g_rrows,
           g_trunc, g_alt, g_kp);
  buf_put(&b, tmp, strlen(tmp));
  int first = 1;
  for (int i = 0; i < NMODES; i++) {
    if (g_mode[i] < 0) continue;
    snprintf(tmp, sizeof tmp, "%s\"%d\":%d", first ? "" : ",", k_modes[i], g_mode[i]);
    buf_put(&b, tmp, strlen(tmp));
    first = 0;
  }
  buf_put(&b, "},\"claude\":", 11);
  json_str(&b, g_claude);
  buf_put(&b, "}", 1);
  client_send(c, 'I', b.p, b.len);
  free(b.p);
}

static void loop(void);
#ifdef _WIN32
static void reap(void);
static void log_open(void);
#include "worker_win.h"
#else
static void set_size(int cols, int rows) {
  struct winsize w = {0};
  w.ws_col = cols;
  w.ws_row = rows;
  ioctl(g_master, TIOCSWINSZ, &w);
}

static void signal_run(int sig) {
  if (g_child > 0) kill(-g_child, sig);
  pid_t fg = g_master >= 0 ? tcgetpgrp(g_master) : -1;
  if (fg > 0 && fg != g_child) kill(-fg, sig);
}
#endif

static void master_write(const uint8_t *d, size_t n) {
  if (g_master < 0 || g_master_eof) return;
  if (!g_pending_in.len) {
    while (n) {
      ssize_t w = io_write(g_master, d, n);
      if (w > 0) { d += w; n -= w; }
      else if (w < 0 && errno == EINTR) continue;
      else break;
    }
  }
  if (n && g_pending_in.len < (4u << 20)) buf_put(&g_pending_in, d, n);
}

static void on_event(const uint8_t *d, uint32_t len) {
  if (len > EVENT_MAX) return;
  const char *keys[2] = {"event", "session"};
  char ev[64] = "", sid[64] = "";
  char *vals[2] = {ev, sid};
  jfields((const char *)d, (const char *)d + len, keys, vals, 64, 2);
  // The last event says where the session stands, for a client that attaches later. A status line says
  // nothing about that and follows most events, so it is kept apart.
  buf_t *last = strcmp(ev, "StatusLine") ? &g_last_event : &g_last_status;
  last->len = 0;
  buf_put(last, d, len);
  if (!strcmp(ev, "SessionStart") && sid[0]) {
    int ok = 1;
    for (char *p = sid; *p; p++) if (!((*p >= '0' && *p <= '9') || (*p >= 'a' && *p <= 'f') || *p == '-')) ok = 0;
    if (ok) snprintf(g_claude, sizeof g_claude, "%s", sid);
  }
  broadcast('e', d, len);
}

// Something is asked, by a command inside the session. It isn't the last event, which says where the session stands:
// it is kept with who asked, for a client that attaches while it waits.
static void on_ask(client_t *c, const uint8_t *d, uint32_t len) {
  if (len > EVENT_MAX || c->askid[0]) return;
  const char *keys[1] = {"ask"};
  char id[48] = "";
  char *vals[1] = {id};
  jfields((const char *)d, (const char *)d + len, keys, vals, sizeof id, 1);
  if (!id[0]) return;
  for (char *p = id; *p; p++) if (!((*p >= '0' && *p <= '9') || (*p >= 'a' && *p <= 'f') || *p == '-')) return;
  for (int i = 0; i < g_nclients; i++) if (g_clients[i].fd >= 0 && !strcmp(g_clients[i].askid, id)) return;
  strcpy(c->askid, id);
  buf_put(&c->ask, d, len);
  broadcast('e', d, len);
}

static void on_answer(const uint8_t *d, uint32_t len) {
  const uint8_t *nl = memchr(d, '\n', len);
  size_t n = nl ? (size_t)(nl - d) : 0;
  if (!n || n >= sizeof g_clients[0].askid) return;
  for (int i = 0; i < g_nclients; i++) {
    client_t *c = &g_clients[i];
    if (c->fd < 0 || strlen(c->askid) != n || memcmp(c->askid, d, n)) continue;
    c->askid[0] = 0;  // answered: that it goes now is no news
    client_send(c, 'a', nl + 1, len - n - 1);
    return;
  }
}

static void on_frame(client_t *c, uint8_t type, const uint8_t *d, uint32_t len) {
  switch (type) {
    case 'H':
      c->sub = 1;
      send_info(c);
      client_send(c, 'R', g_ring.p ? g_ring.p : (uint8_t *)"", g_ring.len);
      if (g_last_event.len) client_send(c, 'e', g_last_event.p, g_last_event.len);
      if (g_last_status.len) client_send(c, 'e', g_last_status.p, g_last_status.len);
      for (int i = 0; i < g_nclients; i++)
        if (g_clients[i].fd >= 0 && g_clients[i].askid[0]) client_send(c, 'e', g_clients[i].ask.p, g_clients[i].ask.len);
      break;
    case 'i':
      master_write(d, len);
      break;
    case 'r':
      if (len >= 4) {
        int cols = d[0] | d[1] << 8, rows = d[2] | d[3] << 8;
        if (cols < 2 || rows < 1 || cols > 2000 || rows > 1000) break;
        if (cols == g_cols && rows == g_rows) break;
        g_cols = cols;
        g_rows = rows;
        set_size(cols, rows);
        record('r', d, 4);
        broadcast('r', d, 4);  // whoever else watches draws at the size it has now
      }
      break;
    case 'k':
      if (len >= 4) {
        int sig = (int)get32(d);
        if (sig > 0 && sig < 32) signal_run(sig);
      }
      break;
    case 'n':
      // Force a full-screen program to repaint after a truncated replay.
      if (g_rows > 2) { set_size(g_cols, g_rows - 1); g_nudge_at = now_ms() + 60; }
      break;
    case 'e':
      on_event(d, len);
      break;
    case 'q':
      on_ask(c, d, len);
      break;
    case 'a':
      on_answer(d, len);
      break;
  }
}

static void client_read(client_t *c) {
  uint8_t tmp[65536];
  int eof = 0;
  for (;;) {
    ssize_t n = io_read(c->fd, tmp, sizeof tmp);
    if (n > 0) { buf_put(&c->in, tmp, n); continue; }
    if (n < 0 && errno == EINTR) continue;
    if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) break;
    eof = 1;  // still handle frames that arrived before the close (hook clients)
    break;
  }
  size_t off = 0;
  while (c->fd >= 0 && c->in.len - off >= 5) {
    uint32_t l = get32(c->in.p + off + 1);
    if (l > (16u << 20)) { client_close(c); return; }
    if (c->in.len - off < 5 + l) break;
    on_frame(c, c->in.p[off], c->in.p + off + 5, l);
    off += 5 + l;
  }
  if (c->fd >= 0) buf_drop(&c->in, off);
  if (eof) client_close(c);
}

#ifndef _WIN32
// Only the user the worker runs as may talk to it.
static int peer_is_me(int fd) {
#ifdef __linux__
  struct ucred c;
  socklen_t n = sizeof c;
  return getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &c, &n) == 0 && c.uid == getuid();
#else
  uid_t uid;
  gid_t gid;
  return getpeereid(fd, &uid, &gid) == 0 && uid == getuid();
#endif
}
#endif

static void accept_client(void) {
  for (;;) {
    int fd = (int)accept(g_listen, NULL, NULL);
    if (fd < 0) return;
    if (!peer_is_me(fd)) { io_close(fd); continue; }
    cloexec(fd);
    nonblock(fd);
    // Room for what a read of the terminal gives: the default (8 KB on a Mac) wakes both ends for every piece.
    int room = 256 << 10;
    setsockopt(fd, SOL_SOCKET, SO_SNDBUF, (const char *)&room, sizeof room);
    int slot = -1;
    for (int i = 0; i < g_nclients; i++) if (g_clients[i].fd < 0) { slot = i; break; }
    if (slot < 0 && g_nclients < MAX_CLIENTS) slot = g_nclients++;
    if (slot < 0) { io_close(fd); continue; }
    memset(&g_clients[slot], 0, sizeof g_clients[slot]);
    g_clients[slot].fd = fd;
  }
}

// Reads what the program printed, a few megabytes at most: one that prints without end (`yes`) must not keep the
// loop from whoever types Ctrl-C at it.
static void drain_master(void) {
  uint8_t tmp[65536];
  for (int i = 0; i < 64; i++) {
    ssize_t n = io_read(g_master, tmp, sizeof tmp);
    if (n > 0) {
      scan(tmp, n);
      record('o', tmp, n);
      broadcast('o', tmp, n);
      continue;
    }
    if (n < 0 && errno == EINTR) continue;
    if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return;
    g_master_eof = 1;  // EIO or EOF: the slave side is gone
    return;
  }
}

static void finish(void) {
  char msg[64];
  snprintf(msg, sizeof msg, "%d %d", g_exit_code, g_exit_sig);
  record('x', msg, strlen(msg));
  broadcast('x', msg, strlen(msg));
  if (g_logfd >= 0) fsync(g_logfd);

  char path[1200], tmpp[1210];
  snprintf(path, sizeof path, "%s/%s.exit", g_dir, g_id);
  snprintf(tmpp, sizeof tmpp, "%s.tmp", path);
  FILE *f = open_new(tmpp);
  if (f) {
    fprintf(f, "%d %d %llu\n", g_exit_code, g_exit_sig, (unsigned long long)now_ms());
    fclose(f);
    replace_file(tmpp, path);
  }
  io_close(g_listen);
  remove_file(g_sock);

  // Give attached clients up to two seconds to receive the tail.
  uint64_t deadline = now_ms() + 2000;
  for (;;) {
    struct pollfd p[MAX_CLIENTS];
    int n = 0;
    for (int i = 0; i < g_nclients; i++)
      if (g_clients[i].fd >= 0 && g_clients[i].out.len) p[n++] = (struct pollfd){g_clients[i].fd, POLLOUT, 0};
    uint64_t t = now_ms();
    if (!n || t >= deadline) break;
    poll(p, n, (int)(deadline - t));
    for (int i = 0; i < g_nclients; i++) client_flush(&g_clients[i]);
  }
  for (int i = 0; i < g_nclients; i++) client_close(&g_clients[i]);
  exit(0);
}

#ifndef _WIN32
static void reap(void) {
  int st;
  pid_t r = waitpid(g_child, &st, WNOHANG);
  if (r != g_child) return;
  g_exited = 1;
  if (WIFEXITED(st)) g_exit_code = WEXITSTATUS(st);
  else if (WIFSIGNALED(st)) g_exit_sig = WTERMSIG(st);
}
#endif

static void loop(void) {
  struct pollfd p[3 + MAX_CLIENTS];
  int map[3 + MAX_CLIENTS];
  for (;;) {
    int n = 0;
    p[n] = (struct pollfd){g_sigr, POLLIN, 0}; map[n++] = -1;
    p[n] = (struct pollfd){g_listen, POLLIN, 0}; map[n++] = -2;
    if (!g_master_eof) { p[n] = (struct pollfd){g_master, POLLIN | (g_pending_in.len ? POLLOUT : 0), 0}; map[n++] = -3; }
    for (int i = 0; i < g_nclients; i++) {
      if (g_clients[i].fd < 0) continue;
      p[n] = (struct pollfd){g_clients[i].fd, POLLIN | (g_clients[i].out.len ? POLLOUT : 0), 0};
      map[n++] = i;
    }
    uint64_t t = now_ms();
    int timeout = -1;
    if (g_nudge_at) timeout = g_nudge_at > t ? (int)(g_nudge_at - t) : 0;
    if (g_exited) timeout = 0;
    else if (g_master_eof && (timeout < 0 || timeout > 2000)) timeout = 2000;  // fallback if a SIGCHLD is ever missed

    int r = poll(p, n, timeout);
    if (r < 0 && errno != EINTR) exit(1);

    for (int k = 0; k < n && r > 0; k++) {
      if (!p[k].revents) continue;
      if (map[k] == -1) {
        char b[64];
        while (io_read(g_sigr, b, sizeof b) > 0) {}
        reap();
      } else if (map[k] == -2) {
        accept_client();
      } else if (map[k] == -3) {
        if (p[k].revents & (POLLIN | POLLHUP | POLLERR)) drain_master();
        if ((p[k].revents & POLLOUT) && g_pending_in.len) {
          ssize_t w = io_write(g_master, g_pending_in.p, g_pending_in.len);
          if (w > 0) buf_drop(&g_pending_in, w);
        }
      } else {
        client_t *c = &g_clients[map[k]];
        if (p[k].revents & POLLOUT) client_flush(c);
        if (c->fd >= 0 && (p[k].revents & (POLLIN | POLLHUP | POLLERR))) client_read(c);
      }
    }

    t = now_ms();
    if (g_nudge_at && t >= g_nudge_at) { g_nudge_at = 0; set_size(g_cols, g_rows); }
    if (!g_exited && g_master_eof) reap();
    if (g_exited) {
      if (!g_master_eof) drain_master();
      finish();
    }
  }
}

#ifndef _WIN32
static void report(int fd, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static void report(int fd, const char *fmt, ...) {
  char b[1200];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(b, sizeof b, fmt, ap);
  va_end(ap);
  if (write(fd, b, strlen(b)) < 0) {}
}

static int spawn_main(int argc, char **argv) {
  // still-session spawn <dir> <id> <cwd> <cols> <rows> -- argv...
  if (argc < 9 || strcmp(argv[7], "--")) { fprintf(stderr, "usage: still-session spawn dir id cwd cols rows -- argv...\n"); return 2; }
  snprintf(g_dir, sizeof g_dir, "%s", argv[2]);
  snprintf(g_id, sizeof g_id, "%s", argv[3]);
  const char *cwd = argv[4];
  g_cols = g_rcols = atoi(argv[5]);
  g_rows = g_rrows = atoi(argv[6]);
  if (g_cols < 2) g_cols = g_rcols = 80;
  if (g_rows < 1) g_rows = g_rrows = 24;
  char **cargv = argv + 8;
  for (const char *p = g_id; *p; p++)
    if (!((*p >= 'a' && *p <= 'z') || (*p >= '0' && *p <= '9'))) { fprintf(stderr, "bad id\n"); return 2; }
  snprintf(g_sock, sizeof g_sock, "%s/%s.sock", g_dir, g_id);
  snprintf(g_log, sizeof g_log, "%s/%s.log", g_dir, g_id);
  if (strlen(g_sock) >= sizeof(((struct sockaddr_un *)0)->sun_path)) { fprintf(stderr, "socket path too long\n"); return 2; }

  int rp[2];
  if (pipe(rp) < 0) return 1;
  pid_t a = fork();
  if (a < 0) return 1;
  if (a > 0) {
    close(rp[1]);
    char b[256];
    ssize_t n = 0, r;
    while (n < (ssize_t)sizeof b - 1 && (r = read(rp[0], b + n, sizeof b - 1 - n)) > 0) n += r;
    b[n > 0 ? n : 0] = 0;
    int st;
    waitpid(a, &st, 0);
    if (!strncmp(b, "ok ", 3)) { fputs(b, stdout); return 0; }
    fprintf(stderr, "%s", n > 0 ? b : "worker failed to start\n");
    return 1;
  }
  // First child: new session, then fork again so the worker is never a session leader.
  close(rp[0]);
  setsid();
  pid_t b = fork();
  if (b < 0) _exit(1);
  if (b > 0) _exit(0);

  mode_t um = umask(077);  // for the worker's own files; the program gets the caller's back
  // Callers may spawn us from threads that block signals; we need SIGCHLD.
  sigset_t none;
  sigemptyset(&none);
  sigprocmask(SIG_SETMASK, &none, NULL);
  signal(SIGHUP, SIG_IGN);
  signal(SIGPIPE, SIG_IGN);
  signal(SIGINT, SIG_IGN);
  signal(SIGQUIT, SIG_IGN);
  int dn = open("/dev/null", O_RDWR);
  // 2 as well, in case the file for it below can't be made: it is the caller's pipe, which is read to its end.
  if (dn >= 0) { dup2(dn, 0); dup2(dn, 1); dup2(dn, 2); if (dn > 2) close(dn); }
  char errp[1200];
  snprintf(errp, sizeof errp, "%s/%s.err", g_dir, g_id);
  int ef = open(errp, O_WRONLY | O_CREAT | O_TRUNC, 0600);
  if (ef >= 0) { dup2(ef, 2); close(ef); }
  cloexec(rp[1]);

  int sp[2];
  if (pipe(sp) < 0) { report(rp[1], "err pipe\n"); _exit(1); }
  g_sigr = sp[0];
  g_sigw = sp[1];
  cloexec(g_sigr); cloexec(g_sigw);
  nonblock(g_sigr); nonblock(g_sigw);

  g_listen = socket(AF_UNIX, SOCK_STREAM, 0);
  struct sockaddr_un addr = {0};
  addr.sun_family = AF_UNIX;
  strcpy(addr.sun_path, g_sock);
  unlink(g_sock);
  if (g_listen < 0 || bind(g_listen, (struct sockaddr *)&addr, sizeof addr) < 0 || listen(g_listen, 16) < 0) {
    report(rp[1], "err cannot listen on %s: %s\n", g_sock, strerror(errno));
    _exit(1);
  }
  chmod(g_sock, 0600);
  cloexec(g_listen);
  nonblock(g_listen);
  log_open();
  memset(g_mode, -1, sizeof g_mode);

  setenv("STILL_SOCK", g_sock, 1);
  setenv("STILL_RUN_ID", g_id, 1);

  struct sigaction sa = {0};
  sa.sa_handler = on_sigchld;
  sa.sa_flags = SA_RESTART | SA_NOCLDSTOP;
  sigaction(SIGCHLD, &sa, NULL);

  struct winsize w = {0};
  w.ws_col = g_cols;
  w.ws_row = g_rows;
  g_started = now_ms();
  g_child = forkpty(&g_master, NULL, NULL, &w);
  if (g_child < 0) { report(rp[1], "err forkpty: %s\n", strerror(errno)); _exit(1); }
  if (g_child == 0) {
    int sigs[] = {SIGHUP, SIGPIPE, SIGINT, SIGQUIT, SIGTERM, SIGCHLD, SIGTSTP, SIGTTIN, SIGTTOU};
    for (size_t i = 0; i < sizeof sigs / sizeof sigs[0]; i++) signal(sigs[i], SIG_DFL);
    sigset_t none;
    sigemptyset(&none);
    sigprocmask(SIG_SETMASK, &none, NULL);
    umask(um);
    if (chdir(cwd) != 0) {
      dprintf(1, "\r\nstill: cannot enter %s: %s\r\n", cwd, strerror(errno));
      _exit(126);
    }
    setenv("PWD", cwd, 1);
    execvp(cargv[0], cargv);
    dprintf(1, "\r\nstill: cannot run %s: %s\r\n", cargv[0], strerror(errno));
    _exit(127);
  }
  cloexec(g_master);
  nonblock(g_master);

  uint8_t dims[4] = {g_cols, g_cols >> 8, g_rows, g_rows >> 8};
  record('r', dims, 4);
  g_ring.len = 0;  // the ring starts at g_rcols/g_rrows already

  report(rp[1], "ok %d %d\n", (int)getpid(), (int)g_child);
  close(rp[1]);
  loop();
  return 0;
}
#endif

#ifdef _WIN32
static int run_main(int argc, char **argv);
int wmain(int argc, wchar_t **wargv) {
  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa)) return 1;
  _setmode(0, _O_BINARY);
  _setmode(1, _O_BINARY);
  char **argv = calloc(argc + 1, sizeof *argv);
  for (int i = 0; i < argc; i++) argv[i] = narrow(wargv[i]);
  return run_main(argc, argv);
}
static int run_main(int argc, char **argv) {
  if (argc >= 2 && !strcmp(argv[1], "serve")) return serve_main(argc, argv);
#else
int main(int argc, char **argv) {
#endif
  if (argc >= 2 && (!strcmp(argv[1], "secret") || !strcmp(argv[1], "use"))) return ask_main(argc - 1, argv + 1);
  if (argc >= 2 && !strcmp(argv[1], "spawn")) return spawn_main(argc, argv);
  if (argc >= 2 && !strcmp(argv[1], "hook")) return hook_main();
  if (argc >= 2 && !strcmp(argv[1], "tools")) return tools_main();
  if (argc >= 2 && !strcmp(argv[1], "statusline")) return statusline_main(argc >= 3 ? argv[2] : NULL);
  fprintf(stderr, "still-session: spawn | hook | statusline | secret | use | tools\n");
  return 2;
}
