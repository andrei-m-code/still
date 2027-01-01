package app.still.mobile;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Still Connect: projects that live on a server a team shares. native/Connect.swift in Java.
 *
 * One connection to a server carries everything. Each message holds frames, `channel:u32le type:u8 len:u32le
 * payload`. Channel 0 is JSON: requests `q` and their answers `p`, and what the server tells unasked, `v`.
 * Every other channel is one open terminal, with the worker's own frames. Everything here happens on one thread
 * of its own; what is asked from another is handed to it.
 */
final class Connect {
  static final int VERSION = 1;

  /** What goes to the page. */
  interface Output {
    /** What a server told, or what became of its connection (`up`, `down`, `denied`). */
    void event(String host, String name, String json);
    /** A frame of a run's terminal. */
    void frame(String run, char type, byte[] payload);
  }

  /** This phone's key. A server knows its public half from the day the phone joined. */
  interface Signer {
    /** The public key as an uncompressed point, base64url. */
    String publicKey() throws Exception;
    /** An ECDSA SHA-256 signature, DER. */
    byte[] sign(byte[] message) throws Exception;
  }

  /** The answer to a request of the page: a JSON value, or the words for why not. */
  interface Reply {
    void ok(Object result);
    void fail(String message);
  }

  private interface Done { void run(Object result, String error); }

  /** What Still Cloud answered: the status, or none (0) when it can't be reached, and the answer's fields. */
  private interface Answered { void run(int code, JSONObject said); }

  /** A sign-in to a Still Cloud account: where it is, and the token it gave this phone. */
  private static final class Cloud {
    final String url, token;

    Cloud(String url, String token) {
      this.url = url;
      this.token = token;
    }
  }

  private final Output out;
  private final Signer signer;
  private final String deviceName;
  private final File cloudFile;
  /** The sign-in, once `cloudFile` has been read. It is never handed to the page. */
  private Cloud cloud;
  private boolean cloudRead;
  private final ScheduledExecutorService loop = Executors.newSingleThreadScheduledExecutor(r -> {
    Thread t = new Thread(r, "still-connect");
    t.setDaemon(true);
    return t;
  });
  private final Map<String, Link> links = new HashMap<>(); // by what the page calls the server: its pin, or a computer's id at Still Cloud
  private final Map<String, Link> byRun = new HashMap<>();
  private boolean paused;

  /** `cloudFile` is where the sign-in to Still Cloud is kept: a file of the app's own, which no backup takes. */
  Connect(Signer signer, String deviceName, File cloudFile, Output out) {
    this.signer = signer;
    this.deviceName = deviceName;
    this.cloudFile = cloudFile;
    this.out = out;
  }

  // ------------------------------------------------------------ what the page asks

  /** Joins a server with an invite link, `still://join/<host:port>[,…]/<pin>#<secret>`. */
  void join(String link, String name, String email, Reply reply) {
    loop.execute(() -> {
      Invite inv = Invite.read(link);
      if (inv == null) { reply.fail("That isn’t an invite link. It starts with still://join/"); return; }
      Link old = links.get(inv.pin);
      if (old != null && old.device == null) { old.close(); links.remove(inv.pin); }
      Link known = links.get(inv.pin);
      Link l = known != null ? known : new Link(inv.pin, inv.addrs);
      links.put(inv.pin, l);
      // The link's addresses are tried for this, and kept once the server has taken its secret. Whoever knows a
      // server's key can write a link to it with addresses of their own: kept, those would be asked first on every
      // connection after.
      l.offer(inv.addrs);
      // A phone that is on this server already joins one more project there, over the connection it has.
      l.whenGreeted((ignored, err) -> {
        if (err != null) { l.offered = null; if (l.device == null) links.remove(inv.pin); reply.fail(err); return; }
        JSONObject args = new JSONObject();
        try {
          args.put("secret", inv.secret).put("name", name).put("email", email).put("device", deviceName)
              .put("key", signer.publicKey()).put("sig", sign("join", l.nonce, l.pin));
        } catch (Exception e) {
          l.offered = null;
          reply.fail("This phone couldn’t make its key: " + e.getMessage());
          return;
        }
        l.call("join", args, false, (r, e) -> {
          List<String> all = l.route();
          l.offered = null;
          String device = r instanceof JSONObject ? ((JSONObject) r).optString("device", "") : "";
          if (device.isEmpty()) {
            if (l.device == null) { l.close(); links.remove(inv.pin); }
            reply.fail(e != null ? e : "The server didn’t let this phone in.");
            return;
          }
          JSONObject res = (JSONObject) r;
          l.addrs = all;
          l.signedIn(device, res.optString("person", ""));
          try {
            reply.ok(new JSONObject().put("host", l.describe()).put("project", res.optString("project", "")));
          } catch (JSONException x) {
            reply.fail(x.getMessage());
          }
        });
      });
    });
  }

  /** Connects to a server this phone has joined, and stays connected: a connection that drops is made again. */
  void open(String pin, List<String> addrs, String device, Reply reply) {
    loop.execute(() -> {
      if (pin.isEmpty() || addrs.isEmpty() || device.isEmpty()) { reply.fail("Bad request"); return; }
      Link known = links.get(pin);
      Link l = known != null ? known : new Link(pin, addrs);
      links.put(pin, l);
      l.device = device;
      l.wanted = true;
      if (l.up) { reply.ok(l.describe()); return; }
      l.whenUp((ignored, err) -> { if (err != null) reply.fail(err); else reply.ok(l.describe()); });
    });
  }

  /** Leaves a server alone: its connection closes and isn't made again. */
  void forget(String pin) {
    loop.execute(() -> leave(pin));
  }

  private void leave(String pin) {
    Link l = links.remove(pin);
    if (l != null) l.close();
    byRun.values().removeIf(x -> x.pin.equals(pin));
  }

  /** A request of the page that names a server. */
  void rpc(String pin, String method, JSONObject args, Reply reply) {
    loop.execute(() -> {
      Link l = links.get(pin);
      if (l == null) { reply.fail("This phone isn’t connected to that server."); return; }
      args.remove("host");
      if (method.equals("run.attach")) {
        String run = args.optString("id", "");
        byRun.put(run, l);
        l.attach(run, args.optString("after", ""), reply::ok);
      } else {
        l.call(method, args, true, (r, e) -> { if (e != null) reply.fail(e); else reply.ok(r); });
      }
    });
  }

  /** Sends a frame on a run's channel: `i` keys, `a` the terminal's own answer, `r` the window's size, `n` draw again. */
  void send(String run, char type, byte[] payload) {
    loop.execute(() -> {
      Link l = byRun.get(run);
      Integer ch = l == null ? null : l.byRun.get(run);
      if (ch != null) l.write(ch, type, payload);
    });
  }

  void detach(String run) {
    loop.execute(() -> {
      Link l = byRun.remove(run);
      if (l == null) return;
      Integer ch = l.byRun.remove(run);
      if (ch != null) l.closeChannel(ch);
    });
  }

  /** The app has been out of sight for a while: the connections go, so that nothing runs for them. */
  void pause() {
    loop.execute(() -> {
      paused = true;
      for (Link l : new ArrayList<>(links.values())) l.drop("Paused while Still is in the background.");
    });
  }

  /** The app is in front again: a connection that is down is made at once, and one that stands is asked whether
   *  it still answers. */
  void wake() {
    loop.execute(() -> {
      paused = false;
      for (Link l : new ArrayList<>(links.values())) l.wake();
    });
  }

  /** The app is going: everything closes. */
  void shutdown() {
    loop.execute(() -> {
      for (Link l : new ArrayList<>(links.values())) l.close();
      links.clear();
      byRun.clear();
      loop.shutdown();
    });
  }

  private String sign(String purpose, String nonce, String pin) throws Exception {
    return WebSocket.base64url(signer.sign(("still-connect/1 " + purpose + " " + nonce + " " + pin).getBytes(StandardCharsets.UTF_8)));
  }

  // ------------------------------------------------------------ Still Cloud

  /** Signs this phone in to a Still Cloud account. The password goes there once; the token it gives is what stays. */
  void cloudSignIn(String url, String email, String password, Reply reply) {
    loop.execute(() -> {
      String at = cloudUrl(url);
      if (at == null) { reply.fail("Still Cloud’s address starts with https://"); return; }
      JSONObject post = new JSONObject();
      try {
        post.put("email", email).put("password", password).put("device", deviceName);
      } catch (JSONException e) {
        reply.fail("Bad request");
        return;
      }
      ask(at, null, "/app/signin", post, (code, said) -> {
        if (code == 0) { reply.fail("Still Cloud can’t be reached at " + URI.create(at).getHost().replaceAll("[\\[\\]]", "") + "."); return; }
        String token = text(said, "token"), error = text(said, "error");
        if (code != 200 || token.isEmpty()) { reply.fail(error.isEmpty() ? "Still Cloud didn’t take the sign-in." : error); return; }
        leaveCloud(); // the computers of whoever was signed in before
        keep(new Cloud(at, token));
        try {
          reply.ok(new JSONObject().put("url", at).put("account", orNull(said.opt("account"))));
        } catch (JSONException e) {
          reply.fail(e.getMessage());
        }
      });
    });
  }

  /** The account's computers, as Still Cloud lists them now. Nothing (null) when nobody is signed in, or when
   *  Still Cloud no longer takes the sign-in. */
  void cloudComputers(Reply reply) {
    loop.execute(() -> {
      Cloud at = signedIn();
      if (at == null) { reply.ok(null); return; }
      ask(at.url, at.token, "/app/computers", null, (code, said) -> {
        if (code == 0) { reply.fail("Still Cloud can’t be reached."); return; }
        if (cloud != at) { reply.ok(null); return; } // signed out meanwhile
        if (code == 401) { leaveCloud(); keep(null); reply.ok(null); return; }
        if (code != 200) { reply.fail("Still Cloud can’t be reached."); return; }
        try {
          reply.ok(new JSONObject().put("url", at.url).put("account", orNull(said.opt("account"))).put("computers", orNull(said.opt("computers"))).putOpt("at", said.opt("at")));
        } catch (JSONException e) {
          reply.fail(e.getMessage());
        }
      });
    });
  }

  /** Waits for Still Cloud to say that the list of computers is no longer the one marked `since`. It holds the
   *  request for up to 25 seconds, and then answers with the mark the list still has. */
  void cloudChanges(String since, Reply reply) {
    if (!since.matches("[0-9a-f]{1,64}")) { reply.fail("Bad request"); return; }
    loop.execute(() -> {
      Cloud at = signedIn();
      if (at == null) { reply.ok(null); return; }
      ask(at.url, at.token, "/app/changes?since=" + since, null, 35_000, (code, said) -> {
        if (code == 200) reply.ok(said); else reply.fail("Still Cloud can’t be reached.");
      });
    });
  }

  /** Says that this copy of Still is in use, by the id it goes by and by the account when it is signed in. */
  void cloudHere(String url, String id, String os, String version, Reply reply) {
    loop.execute(() -> {
      Cloud at = signedIn();
      String to = at == null ? cloudUrl(url) : at.url;
      if (to == null) { reply.ok(false); return; }
      try {
        ask(to, at == null ? null : at.token, "/app/here", new JSONObject().put("id", id).put("os", os).put("version", version), (code, said) -> reply.ok(code == 200));
      } catch (JSONException e) { reply.ok(false); }
    });
  }

  /** Account actions work from any phone; a computer need not be online to remove it. */
  void cloudUnlink(String id, Reply reply) {
    if (!id.matches("[A-Za-z0-9_-]{1,64}")) { reply.fail("Bad request"); return; }
    cloudAction("/app/computers/" + id + "/remove", new JSONObject(), reply);
  }

  void cloudContacts(String email, Reply reply) {
    if (email.isEmpty()) { cloudAction("/app/contacts", null, reply); return; }
    try { cloudAction("/app/contacts/remove", new JSONObject().put("email", email), reply); }
    catch (JSONException e) { reply.fail("Bad request"); }
  }

  void cloudPeople(String act, String id, String email, String name, boolean on, Reply reply) {
    if (!id.matches("[A-Za-z0-9_-]{1,64}") || !java.util.Arrays.asList("invite", "rename", "pause", "remove").contains(act)) { reply.fail("Bad request"); return; }
    boolean computer = act.equals("invite") || act.equals("rename");
    try {
      JSONObject body = new JSONObject();
      if (act.equals("invite")) body.put("email", email);
      else if (act.equals("rename")) body.put("name", name);
      else body.put("on", on);
      cloudAction("/app/" + (computer ? "computers/" : "people/") + id + "/" + act, body, reply);
    } catch (JSONException e) { reply.fail("Bad request"); }
  }

  private void cloudAction(String path, JSONObject body, Reply reply) {
    loop.execute(() -> {
      Cloud at = signedIn();
      if (at == null) { reply.fail("Sign in to Still Cloud first."); return; }
      ask(at.url, at.token, path, body, (code, said) -> {
        if (code == 200) reply.ok(said);
        else { String error = text(said, "error"); reply.fail(error.isEmpty() ? "Still Cloud can’t be reached." : error); }
      });
    });
  }

  void cloudSignOut(Reply reply) {
    loop.execute(() -> {
      Cloud at = signedIn();
      if (at != null) ask(at.url, at.token, "/app/signout", new JSONObject(), (code, said) -> { });
      leaveCloud();
      keep(null);
      reply.ok(true);
    });
  }

  /** Connects to a computer of the Still Cloud account, through Still Cloud, and stays connected. */
  void openComputer(String id, Reply reply) {
    loop.execute(() -> {
      Cloud at = signedIn();
      if (at == null) { reply.fail("Sign in to Still Cloud first."); return; }
      if (!id.matches("[A-Za-z0-9_-]{1,64}")) { reply.fail("Bad request"); return; }
      Link old = links.get(id);
      if (old != null && (old.through == null || !old.through.token.equals(at.token))) leave(id); // another sign-in since
      Link known = links.get(id);
      Link l = known != null ? known : new Link(id, new ArrayList<>(), at);
      links.put(id, l);
      l.wanted = true;
      if (l.up) { // a page that started over hasn't heard it
        out.event(id, "up", l.describe().toString());
        reply.ok(l.describe());
        return;
      }
      l.whenUp((ignored, err) -> { if (err != null) reply.fail(err); else reply.ok(l.describe()); });
    });
  }

  /** Lets go of every computer that is reached through Still Cloud. */
  private void leaveCloud() {
    for (Link l : new ArrayList<>(links.values())) if (l.through != null) leave(l.pin);
  }

  /** The sign-in that is kept, or null. */
  private Cloud signedIn() {
    if (cloudRead) return cloud;
    cloudRead = true;
    try {
      JSONObject o = new JSONObject(new String(Files.readAllBytes(cloudFile.toPath()), StandardCharsets.UTF_8));
      String url = cloudUrl(text(o, "url")), token = text(o, "token");
      if (url != null && !token.isEmpty()) cloud = new Cloud(url, token);
    } catch (IOException | JSONException e) {
      // nobody has signed in
    }
    return cloud;
  }

  /** Saves a sign-in, or with null forgets the one there is. One that can't be saved holds until the app closes. */
  private void keep(Cloud at) {
    cloud = at;
    cloudRead = true;
    if (at == null) { cloudFile.delete(); return; }
    File next = new File(cloudFile.getPath() + ".new");
    try (FileOutputStream file = new FileOutputStream(next)) {
      file.write(new JSONObject().put("url", at.url).put("token", at.token).toString().getBytes(StandardCharsets.UTF_8));
    } catch (IOException | JSONException e) {
      next.delete();
      return;
    }
    if (!next.renameTo(cloudFile)) next.delete();
  }

  /** Still Cloud's address as it is kept, with nothing after the host: https, or plain http to this phone alone
   *  (a try-out). Null for any other. */
  private static String cloudUrl(String text) {
    try {
      URI u = new URI(text.trim());
      String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT), host = u.getHost();
      if (host == null || host.isEmpty() || u.getRawUserInfo() != null) return null;
      boolean here = host.equals("localhost") || host.equals("127.0.0.1") || host.equals("[::1]");
      if (!scheme.equals("https") && !(scheme.equals("http") && here)) return null;
      return scheme + "://" + host + (u.getPort() < 0 ? "" : ":" + u.getPort());
    } catch (URISyntaxException e) {
      return null;
    }
  }

  /** Asks Still Cloud one thing, on a thread of its own: the answer may take a while, and every server would wait
   *  for it here. `done` hears of it on this thread. */
  private void ask(String url, String token, String path, JSONObject post, Answered done) {
    ask(url, token, path, post, 15_000, done);
  }

  private void ask(String url, String token, String path, JSONObject post, int within, Answered done) {
    Thread t = new Thread(() -> {
      int code = 0;
      JSONObject said = new JSONObject();
      HttpURLConnection c = null;
      try {
        c = (HttpURLConnection) new URL(url + path).openConnection();
        c.setConnectTimeout(15_000);
        c.setReadTimeout(within);
        c.setRequestProperty("Accept", "application/json");
        if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
        if (post != null) {
          c.setRequestMethod("POST");
          c.setRequestProperty("Content-Type", "application/json");
          c.setDoOutput(true);
          try (OutputStream body = c.getOutputStream()) {
            body.write(post.toString().getBytes(StandardCharsets.UTF_8));
          }
        }
        code = c.getResponseCode();
        try (InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream()) {
          if (in != null) said = new JSONObject(new String(read(in, 4 << 20), StandardCharsets.UTF_8));
        }
      } catch (Exception e) {
        // not reached, which leaves no status, or an answer that says nothing
      } finally {
        if (c != null) c.disconnect();
      }
      int status = code;
      JSONObject fields = said;
      try {
        loop.execute(() -> done.run(status, fields));
      } catch (RejectedExecutionException e) {
        // the app is going, and nobody waits for the answer
      }
    }, "still-cloud");
    t.setDaemon(true);
    t.start();
  }

  /** What a stream holds, or the first `most` bytes of it and a little more. */
  private static byte[] read(InputStream in, int most) throws IOException {
    ByteArrayOutputStream all = new ByteArrayOutputStream();
    byte[] buffer = new byte[1 << 14];
    for (int n = in.read(buffer); n > 0 && all.size() < most; n = in.read(buffer)) all.write(buffer, 0, n);
    return all.toByteArray();
  }

  /** A field that is text, or nothing: a number or a yes is no token, and no name. */
  private static String text(JSONObject o, String name) {
    Object v = o.opt(name);
    return v instanceof String ? (String) v : "";
  }

  private static Object orNull(Object v) { return v == null ? JSONObject.NULL : v; }

  /** An invite link, `still://join/<host:port>[,…]/<pin>#<secret>`. */
  static final class Invite {
    private static final Pattern LINK = Pattern.compile("still://join/([^/#]+)/([A-Za-z0-9_-]{43})#([A-Za-z0-9_-]{16,128})");
    final List<String> addrs;
    final String pin, secret;

    private Invite(List<String> addrs, String pin, String secret) {
      this.addrs = addrs;
      this.pin = pin;
      this.secret = secret;
    }

    static Invite read(String text) {
      Matcher m = LINK.matcher(text.trim());
      if (!m.matches()) return null;
      List<String> addrs = new ArrayList<>();
      for (String a : m.group(1).split(",")) {
        if (a.isEmpty()) continue;
        try {
          URI u = new URI("wss://" + a + "/");
          if (u.getHost() == null || u.getPort() < 0) return null;
        } catch (java.net.URISyntaxException e) {
          return null;
        }
        addrs.add(a);
      }
      return addrs.isEmpty() || addrs.size() > 8 ? null : new Invite(addrs, m.group(2), m.group(3));
    }
  }

  /** The connection to one server. */
  private final class Link implements WebSocket.Listener {
    /** What the page calls the server, and what its events are named by: its pin, or a computer's id at Still Cloud. */
    final String pin;
    /** Still Cloud and this phone's token there, when the server is a computer reached through it:
     *  `wss://<cloud>/app/c/<computer>/`, with Still Cloud's own certificate, and let in on the account's word. */
    final Cloud through;
    /** The server's own pin: the one an invite named, or the one a computer's server showed in its greeting. */
    private String key;
    List<String> addrs;
    /** The addresses of the link being joined by, tried before the server's own until the join has ended. */
    List<String> offered;
    String device;
    /** Keep it connected: once this phone has signed in, a connection that drops is made again. */
    boolean wanted, up, greeted;
    String nonce = "", person = "", lastWord;
    private JSONObject hello = new JSONObject();
    private WebSocket conn;
    private int trying, failures; // which address
    private String at; // the address `conn` is to
    private ScheduledFuture<?> retry, pings;
    private long nextId;
    private int nextChannel;
    private Map<Long, Done> pending = new HashMap<>();
    private List<Done> onGreeted = new ArrayList<>(), onUp = new ArrayList<>();
    private final Map<Integer, String> channels = new HashMap<>();
    final Map<String, Integer> byRun = new HashMap<>();
    /** What came of a long frame so far, by channel. */
    private final Map<Integer, ByteArrayOutputStream> pieces = new HashMap<>();

    Link(String pin, List<String> addrs) { this(pin, addrs, null); }

    Link(String pin, List<String> addrs, Cloud through) {
      this.pin = pin;
      this.addrs = addrs;
      this.through = through;
      key = through == null ? pin : "";
    }

    JSONObject describe() {
      try {
        return new JSONObject().put("id", pin).put("name", hello.optString("name", "")).put("os", hello.optString("os", ""))
            .put("version", hello.optString("version", "")).put("addrs", new JSONArray(addrs))
            .put("device", device == null ? "" : device).put("person", person).put("pin", key);
      } catch (JSONException e) {
        throw new IllegalStateException(e);
      }
    }

    // ---- connecting

    /** Calls back once the server has said hello, with what went wrong if it never did. */
    void whenGreeted(Done done) {
      if (greeted) { done.run(null, null); return; }
      onGreeted.add(done);
      if (conn == null) { trying = 0; dial(); }
    }

    /** Calls back once this phone is signed in. */
    void whenUp(Done done) {
      if (up) { done.run(null, null); return; }
      onUp.add(done);
      if (conn == null) { cancelRetry(); trying = 0; dial(); }
    }

    private void cancelRetry() {
      if (retry != null) retry.cancel(false);
      retry = null;
    }

    /** Takes the addresses of a link to join by. An address that is being tried is left to answer, and the first
     *  of these comes after it: a server that has moved answers at none of the old ones. */
    void offer(List<String> addrs) {
      offered = addrs;
      if (conn != null && !greeted) trying = -1;
    }

    /** Where the server is looked for, in turn. */
    List<String> route() {
      if (offered == null) return addrs;
      List<String> all = new ArrayList<>(offered);
      for (String a : addrs) if (!all.contains(a)) all.add(a);
      return all;
    }

    private void dial() {
      List<String> to = route();
      if (conn != null || trying >= (through != null ? 1 : to.size())) return;
      if (through != null) {
        // A computer has the one address, at Still Cloud, which lets this connection through on the token's word.
        String url = through.url;
        at = "";
        conn = new WebSocket(url.substring(url.indexOf("//") + 2), url.startsWith("https:"), "/app/c/" + pin + "/", this,
            "Authorization: Bearer " + through.token);
      } else {
        at = to.get(trying);
        conn = new WebSocket(at, pin, this);
      }
      conn.start();
      // A network that takes a connection and then loses what is said on it would keep this one waiting for good.
      WebSocket c = conn;
      loop.schedule(() -> { if (!up) lost(c, through != null ? "The computer can’t be reached through Still Cloud." : "The server can’t be reached."); }, 15, TimeUnit.SECONDS);
    }

    @Override public void message(WebSocket from, byte[] data) {
      loop.execute(() -> { if (conn == from) received(data); });
    }

    @Override public void closed(WebSocket from, String why) {
      try {
        loop.execute(() -> lost(from, why));
      } catch (RejectedExecutionException e) {
        // the app is going, and nobody waits to hear of it
      }
    }

    /** The connection is gone: the next address is tried, or, signed in before, it is made again in a while. */
    private void lost(WebSocket c, String why) {
      if (conn != c || c == null) return;
      boolean wasUp = up, wasGreeted = greeted;
      teardown(why);
      if (!wasGreeted && trying + 1 < route().size() && !paused) { trying++; dial(); return; } // the next address may be the one that works from here
      List<Done> greetings = onGreeted, ups = onUp;
      onGreeted = new ArrayList<>();
      onUp = new ArrayList<>();
      String word = lastWord != null ? lastWord : why;
      for (Done d : greetings) d.run(null, word);
      for (Done d : ups) d.run(null, word);
      lastWord = null;
      if (!wanted || device == null || paused) return;
      failures = wasUp ? 0 : failures + 1;
      long wait = wasUp ? 1 : Math.min(15, 1L << Math.min(failures, 4));
      retry = loop.schedule(() -> {
        if (conn != null || !wanted || paused) return;
        trying = 0;
        dial();
      }, wait, TimeUnit.SECONDS);
    }

    /** Closes the connection and tells everyone who waited on it. */
    private void teardown(String why) {
      WebSocket c = conn;
      conn = null;
      if (c != null) c.close();
      if (pings != null) pings.cancel(false);
      pings = null;
      boolean wasUp = up;
      up = false;
      greeted = false;
      Map<Long, Done> waiting = pending;
      pending = new HashMap<>();
      for (Done d : waiting.values()) d.run(null, why);
      for (String run : new ArrayList<>(channels.values())) {
        out.frame(run, 'c', "offline".getBytes(StandardCharsets.UTF_8));
        gone(run);
      }
      channels.clear();
      byRun.clear();
      pieces.clear();
      if (wasUp) {
        try {
          out.event(pin, "down", new JSONObject().put("reason", why).toString());
        } catch (JSONException e) {
          out.event(pin, "down", "null");
        }
      }
    }

    private void gone(String run) {
      if (Connect.this.byRun.get(run) == this) Connect.this.byRun.remove(run);
    }

    /** Closes the connection and leaves it closed until it is asked for again. */
    void drop(String why) {
      cancelRetry();
      if (conn == null) return;
      teardown(why);
      List<Done> greetings = onGreeted, ups = onUp;
      onGreeted = new ArrayList<>();
      onUp = new ArrayList<>();
      for (Done d : greetings) d.run(null, why);
      for (Done d : ups) d.run(null, why);
    }

    void close() {
      wanted = false;
      drop("Disconnected.");
    }

    void wake() {
      if (conn == null) {
        if (!wanted || device == null) return;
        cancelRetry();
        trying = 0;
        failures = 0;
        dial();
        return;
      }
      if (!up) return;
      WebSocket c = conn;
      long before = c.heard;
      c.ping();
      loop.schedule(() -> { if (conn == c && c.heard == before) lost(c, "The connection to the server was lost."); }, 6, TimeUnit.SECONDS);
    }

    private void signIn() {
      if (device == null && through == null) return;
      String d = device == null ? "" : device;
      JSONObject args = new JSONObject();
      try {
        // Through Still Cloud the server takes this phone's key on the account's word, and says which device it is.
        if (through != null) args.put("device", deviceName).put("key", signer.publicKey()).put("sig", sign("signin", nonce, key));
        else args.put("device", d).put("sig", sign("auth", nonce, pin));
      } catch (Exception e) {
        lastWord = "This phone couldn’t sign in: " + e.getMessage();
        lost(conn, lastWord);
        return;
      }
      WebSocket c = conn;
      call(through != null ? "cloud" : "auth", args, false, (r, e) -> {
        if (r instanceof JSONObject) {
          JSONObject in = (JSONObject) r;
          signedIn(through != null ? in.optString("device", d) : d, in.optString("person", ""));
          return;
        }
        if (conn != c) return; // the connection went first
        // Turned away, and not for want of a network: the server no longer knows this phone. Asking again won't help.
        wanted = false;
        lastWord = e;
        try {
          out.event(pin, "denied", new JSONObject().put("reason", e == null ? "" : e).toString());
        } catch (JSONException x) {
          out.event(pin, "denied", "null");
        }
        lost(c, e != null ? e : "The server didn’t let this phone in.");
      });
    }

    void signedIn(String device, String person) {
      this.device = device;
      this.person = person;
      wanted = true;
      up = true;
      failures = 0;
      // The address that answered is asked first from now on, here and in what the page keeps: on another network
      // the ones before it may never answer, and each is waited on for 8 seconds at every connection.
      if (addrs.indexOf(at) > 0) {
        addrs = new ArrayList<>(addrs);
        addrs.remove(at);
        addrs.add(0, at);
      }
      List<Done> ups = onUp;
      onUp = new ArrayList<>();
      for (Done d : ups) d.run(null, null);
      out.event(pin, "up", describe().toString());
      // Heard or not is the socket's business: it gives up on silence. This keeps the way to the server open.
      WebSocket c = conn;
      if (pings != null) pings.cancel(false);
      pings = loop.scheduleWithFixedDelay(() -> { if (c != null) c.ping(); }, 8, 8, TimeUnit.SECONDS);
    }

    // ---- frames

    void write(int channel, char type, byte[] payload) {
      if (conn == null) return;
      ByteBuffer f = ByteBuffer.allocate(9 + payload.length).order(ByteOrder.LITTLE_ENDIAN);
      f.putInt(channel).put((byte) type).putInt(payload.length).put(payload);
      conn.send(f.array());
    }

    private void received(byte[] data) {
      ByteBuffer b = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
      while (b.remaining() >= 9) {
        int channel = b.getInt();
        char type = (char) (b.get() & 0xff);
        int length = b.getInt();
        if (length < 0 || length > b.remaining()) return;
        byte[] payload = new byte[length];
        b.get(payload);
        String run = channels.get(channel);
        if (channel != 0 && run == null) continue; // a frame that was on its way when the channel closed
        // A long frame comes in pieces, `+`, up to one of its own type. Among those of an answer there may be events.
        if (type == '+') {
          pieces.computeIfAbsent(channel, k -> new ByteArrayOutputStream()).write(payload, 0, payload.length);
          continue;
        }
        if (channel != 0 || type == 'p') {
          ByteArrayOutputStream whole = pieces.remove(channel);
          if (whole != null && type != 'c') {
            whole.write(payload, 0, payload.length);
            payload = whole.toByteArray();
          }
        }
        if (channel == 0) { control(type, payload); continue; }
        out.frame(run, type, payload);
        if (type == 'c') {
          channels.remove(channel);
          Integer mine = byRun.get(run);
          if (mine != null && mine == channel) { byRun.remove(run); gone(run); }
        }
      }
    }

    private void control(char type, byte[] payload) {
      JSONObject o;
      try {
        o = new JSONObject(new String(payload, StandardCharsets.UTF_8));
      } catch (JSONException e) {
        return;
      }
      if (type == 'p') {
        Done done = pending.remove(o.optLong("id", -1));
        if (done == null) return;
        JSONObject e = o.optJSONObject("e");
        if (e != null) done.run(null, e.optString("message", "The server refused."));
        else done.run(o.has("r") ? o.opt("r") : JSONObject.NULL, null);
        return;
      }
      if (type != 'v') return;
      String name = o.optString("e", "");
      Object data = o.opt("d");
      JSONObject d = data instanceof JSONObject ? (JSONObject) data : new JSONObject();
      switch (name) {
        case "hello": {
          String n = d.optString("nonce", ""), p = d.optString("pin", "");
          if (n.isEmpty() || (through == null && !p.equals(pin))) return;
          if (through != null) {
            // Still Cloud passed the connection on to the computer's own server, which says so and shows its key.
            if (text(d, "cloud").isEmpty()) {
              lastWord = "The server on that computer is older than Still Cloud. Update it.";
              lost(conn, lastWord);
              return;
            }
            key = p;
          }
          if (d.optInt("v", 0) > VERSION) {
            lastWord = "This server is newer than your Still. Update Still to connect to it.";
            wanted = false;
            lost(conn, lastWord);
            return;
          }
          hello = d;
          nonce = n;
          greeted = true;
          List<Done> greetings = onGreeted;
          onGreeted = new ArrayList<>();
          for (Done done : greetings) done.run(null, null);
          if ((device != null || through != null) && (wanted || !onUp.isEmpty())) signIn();
          return;
        }
        case "bye":
          lastWord = d.has("reason") ? d.optString("reason") : null;
          return;
        default:
          out.event(pin, name, json(data));
      }
    }

    /** Asks the server. `done` gets the answer, or the server's words for why not. */
    void call(String method, JSONObject args, boolean needsUp, Done done) {
      if (conn == null || !greeted || (needsUp && !up)) {
        done.run(null, "Not connected to " + hello.optString("name", "the server") + ".");
        return;
      }
      long id = ++nextId;
      pending.put(id, done);
      try {
        if (!needsUp) args.put("parts", true); // signing in says that this end takes long frames in pieces
        String body = new JSONObject().put("id", id).put("m", method).put("a", args).toString();
        write(0, 'q', body.getBytes(StandardCharsets.UTF_8));
      } catch (JSONException e) {
        pending.remove(id);
        done.run(null, "Bad request");
      }
    }

    // ---- terminals

    /** `after`: the last of what the page has of this run, in base64. It is told only what came since, where that is found. */
    void attach(String run, String after, java.util.function.Consumer<Boolean> done) {
      Integer old = byRun.get(run);
      if (old != null) closeChannel(old);
      int ch = ++nextChannel;
      channels.put(ch, run);
      byRun.put(run, ch);
      JSONObject args = new JSONObject();
      try {
        // A phone asks for the end of what was printed, not all of it: a full-screen program draws again when
        // asked, and what an agent said is read from its conversation.
        args.put("run", run).put("channel", ch).put("tail", 256 << 10).put("short", true);
        if (!after.isEmpty()) args.put("after", after);
      } catch (JSONException e) {
        done.accept(false);
        return;
      }
      call("run.open", args, true, (r, e) -> {
        if (r == null || !run.equals(channels.get(ch))) {
          if (run.equals(channels.get(ch))) channels.remove(ch);
          Integer mine = byRun.get(run);
          if (mine != null && mine == ch) { byRun.remove(run); gone(run); }
          done.accept(false);
          return;
        }
        write(ch, 'H', new byte[0]);
        done.accept(true);
      });
    }

    void closeChannel(int ch) {
      channels.remove(ch);
      pieces.remove(ch);
      if (!up) return;
      try {
        call("run.close", new JSONObject().put("channel", ch), true, (r, e) -> { });
      } catch (JSONException ignored) {
        // a number can always be put
      }
    }
  }

  /** A value as the JSON text the page reads. */
  static String json(Object v) {
    if (v == null || v == JSONObject.NULL) return "null";
    if (v instanceof JSONObject || v instanceof JSONArray || v instanceof Boolean || v instanceof Number) return v.toString();
    return JSONObject.quote(v.toString());
  }
}
