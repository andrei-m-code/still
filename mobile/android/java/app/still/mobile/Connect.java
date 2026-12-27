package app.still.mobile;

import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Still Connect: projects that live on a server a team shares (server/README.md). native/Connect.swift in Java.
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

  private final Output out;
  private final Signer signer;
  private final String deviceName;
  private final ScheduledExecutorService loop = Executors.newSingleThreadScheduledExecutor(r -> {
    Thread t = new Thread(r, "still-connect");
    t.setDaemon(true);
    return t;
  });
  private final Map<String, Link> links = new HashMap<>(); // by the server's pin, which is also how the page names it
  private final Map<String, Link> byRun = new HashMap<>();
  private boolean paused;

  Connect(Signer signer, String deviceName, Output out) {
    this.signer = signer;
    this.deviceName = deviceName;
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
      List<String> addrs = new ArrayList<>(inv.addrs);
      for (String a : l.addrs) if (!addrs.contains(a)) addrs.add(a);
      l.addrs = addrs;
      // A phone that is on this server already joins one more project there, over the connection it has.
      l.whenGreeted((ignored, err) -> {
        if (err != null) { if (l.device == null) links.remove(inv.pin); reply.fail(err); return; }
        JSONObject args = new JSONObject();
        try {
          args.put("secret", inv.secret).put("name", name).put("email", email).put("device", deviceName)
              .put("key", signer.publicKey()).put("sig", sign("join", l.nonce, l.pin));
        } catch (Exception e) {
          reply.fail("This phone couldn’t make its key: " + e.getMessage());
          return;
        }
        l.call("join", args, false, (r, e) -> {
          String device = r instanceof JSONObject ? ((JSONObject) r).optString("device", "") : "";
          if (device.isEmpty()) {
            if (l.device == null) { l.close(); links.remove(inv.pin); }
            reply.fail(e != null ? e : "The server didn’t let this phone in.");
            return;
          }
          JSONObject res = (JSONObject) r;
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
    loop.execute(() -> {
      Link l = links.remove(pin);
      if (l != null) l.close();
      byRun.values().removeIf(x -> x.pin.equals(pin));
    });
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
        l.attach(run, reply::ok);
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
    final String pin;
    List<String> addrs;
    String device;
    /** Keep it connected: once this phone has signed in, a connection that drops is made again. */
    boolean wanted, up, greeted;
    String nonce = "", person = "", lastWord;
    private JSONObject hello = new JSONObject();
    private WebSocket conn;
    private int trying, failures; // which address
    private ScheduledFuture<?> retry, pings;
    private long nextId;
    private int nextChannel;
    private Map<Long, Done> pending = new HashMap<>();
    private List<Done> onGreeted = new ArrayList<>(), onUp = new ArrayList<>();
    private final Map<Integer, String> channels = new HashMap<>();
    final Map<String, Integer> byRun = new HashMap<>();

    Link(String pin, List<String> addrs) {
      this.pin = pin;
      this.addrs = addrs;
    }

    JSONObject describe() {
      try {
        return new JSONObject().put("id", pin).put("name", hello.optString("name", "")).put("os", hello.optString("os", ""))
            .put("version", hello.optString("version", "")).put("addrs", new JSONArray(addrs))
            .put("device", device == null ? "" : device).put("person", person);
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

    private void dial() {
      if (conn != null || trying >= addrs.size()) return;
      conn = new WebSocket(addrs.get(trying), pin, this);
      conn.start();
    }

    @Override public void message(WebSocket from, byte[] data) {
      loop.execute(() -> { if (conn == from) received(data); });
    }

    @Override public void closed(WebSocket from, String why) {
      if (!loop.isShutdown()) loop.execute(() -> lost(from, why));
    }

    /** The connection is gone: the next address is tried, or, signed in before, it is made again in a while. */
    private void lost(WebSocket c, String why) {
      if (conn != c || c == null) return;
      boolean wasUp = up, wasGreeted = greeted;
      teardown(why);
      if (!wasGreeted && trying + 1 < addrs.size() && !paused) { trying++; dial(); return; } // the next address may be the one that works from here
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
      loop.schedule(() -> { if (conn == c && c.heard == before) lost(c, "The connection to the server was lost."); }, 3, TimeUnit.SECONDS);
    }

    private void signIn() {
      if (device == null) return;
      String d = device;
      JSONObject args = new JSONObject();
      try {
        args.put("device", d).put("sig", sign("auth", nonce, pin));
      } catch (Exception e) {
        lastWord = "This phone couldn’t sign in: " + e.getMessage();
        lost(conn, lastWord);
        return;
      }
      WebSocket c = conn;
      call("auth", args, false, (r, e) -> {
        if (r instanceof JSONObject) { signedIn(d, ((JSONObject) r).optString("person", "")); return; }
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
      List<Done> ups = onUp;
      onUp = new ArrayList<>();
      for (Done d : ups) d.run(null, null);
      out.event(pin, "up", describe().toString());
      // Heard or not is the socket's business: it gives up on silence. This keeps the way to the server open.
      WebSocket c = conn;
      if (pings != null) pings.cancel(false);
      pings = loop.scheduleWithFixedDelay(() -> { if (c != null) c.ping(); }, 20, 20, TimeUnit.SECONDS);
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
        if (channel == 0) { control(type, payload); continue; }
        String run = channels.get(channel);
        if (run == null) continue; // a frame that was on its way when the channel closed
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
          String n = d.optString("nonce", "");
          if (n.isEmpty() || !d.optString("pin", "").equals(pin)) return;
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
          if (device != null && (wanted || !onUp.isEmpty())) signIn();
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
        String body = new JSONObject().put("id", id).put("m", method).put("a", args).toString();
        write(0, 'q', body.getBytes(StandardCharsets.UTF_8));
      } catch (JSONException e) {
        pending.remove(id);
        done.run(null, "Bad request");
      }
    }

    // ---- terminals

    void attach(String run, java.util.function.Consumer<Boolean> done) {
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
