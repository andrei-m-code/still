package app.still.mobile;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Between the page and Connect: what the page asks of a server, and what a server tells the page. Nothing here
 * needs Android, so it runs, and can be tried, on any Java.
 */
final class Bridge implements Connect.Output {
  /** The thread that owns the page, and the page. */
  interface Page {
    void later(Runnable r, int ms);
    void run(String js);
  }

  private final Page page;
  private final List<Object[]> queue = new ArrayList<>(); // what waits to reach the page, in order
  private boolean flushing;
  Connect connect;

  Bridge(Page page) { this.page = page; }

  // ------------------------------------------------------------ from the page

  /** What the page sends and waits for no answer to: what goes into a session on a server. */
  void tell(String m, JSONObject a) throws JSONException {
    String run = a.optString("id", "");
    switch (m) {
      case "w":
      case "wa":
        connect.send(run, m.equals("w") ? 'i' : 'a', a.getString("d").getBytes(StandardCharsets.UTF_8));
        break;
      case "wb": // each character is a byte
        connect.send(run, 'i', a.getString("d").getBytes(StandardCharsets.ISO_8859_1));
        break;
      case "resize": {
        int cols = a.getInt("cols"), rows = a.getInt("rows");
        connect.send(run, 'r', new byte[] { (byte) cols, (byte) (cols >> 8), (byte) rows, (byte) (rows >> 8) });
        break;
      }
      case "nudge":
        connect.send(run, 'n', new byte[0]);
        break;
      case "detach":
        connect.detach(run);
        break;
      default:
    }
  }

  /** A request of the page. */
  void ask(String m, JSONObject a, Connect.Reply reply) throws JSONException {
    switch (m) {
      case "connect.join":
        connect.join(a.getString("link"), a.getString("name"), a.optString("email", ""), reply);
        return;
      case "connect.open": {
        if (a.optBoolean("cloud")) { connect.openComputer(a.optString("host", ""), reply); return; }
        JSONArray list = a.getJSONArray("addrs");
        List<String> addrs = new ArrayList<>();
        for (int i = 0; i < list.length(); i++) addrs.add(list.getString(i));
        connect.open(a.getString("host"), addrs, a.getString("device"), reply);
        return;
      }
      case "cloud.signin":
        connect.cloudSignIn(a.optString("url", ""), a.optString("email", ""), a.optString("password", ""), reply);
        return;
      case "cloud.here":
        connect.cloudHere(a.optString("url", ""), a.optString("id", ""), a.optString("os", ""), a.optString("version", ""), reply);
        return;
      case "cloud.computers":
        connect.cloudComputers(reply);
        return;
      case "cloud.changes":
        connect.cloudChanges(a.optString("since", ""), reply);
        return;
      case "cloud.unlink":
        connect.cloudUnlink(a.optString("id", ""), reply); return;
      case "cloud.contacts":
        connect.cloudContacts(a.optString("email", ""), reply); return;
      case "cloud.people":
        connect.cloudPeople(a.optString("act", ""), a.optString("id", ""), a.optString("email", ""), a.optString("name", ""), a.optBoolean("on"), reply); return;
      case "cloud.signout":
        connect.cloudSignOut(reply);
        return;
      case "connect.forget":
        connect.forget(a.getString("host"));
        reply.ok(true);
        return;
      default: {
        String host = a.optString("host", "");
        if (host.isEmpty()) reply.fail("Not available on a phone: " + m);
        else connect.rpc(host, m, a, reply);
      }
    }
  }

  /** How the page hears the answer to request `id`. */
  Connect.Reply replyTo(int id) {
    return new Connect.Reply() {
      @Override public void ok(Object result) { answer(Connect.json(result), null); }
      @Override public void fail(String message) { answer(null, message); }
      private void answer(String value, String error) {
        enqueue(new Object[] { "__stillReply(" + id + "," + quote(value) + "," + quote(error) + ")" });
      }
    };
  }

  private static String quote(String s) { return s == null ? "null" : JSONObject.quote(s); }

  // ------------------------------------------------------------ to the page

  @Override public void event(String host, String name, String json) {
    enqueue(new Object[] { "__still.remote(" + quote(host) + "," + quote(name) + "," + json + ")" });
  }

  @Override public void frame(String run, char type, byte[] p) {
    String id = quote(run);
    switch (type) {
      case 'o':
        enqueue(new Object[] { id, p });
        break;
      case 'I':
        call("info", id, quote(text(p)));
        break;
      case 'R':
      case 'T':
      case 'S':
        call("replay", id, "\"" + Base64.getEncoder().encodeToString(p) + "\"," + (type == 'T') + "," + (type == 'S'));
        break;
      case 'r':
        if (p.length >= 4) call("size", id, ((p[0] & 0xff) | (p[1] & 0xff) << 8) + "," + ((p[2] & 0xff) | (p[3] & 0xff) << 8));
        break;
      case 'e':
        call("ev", id, quote(text(p)));
        break;
      case 'x':
        call("exit", id, quote(text(p)));
        break;
      case 'c':
        call("closed", id, quote(text(p)));
        break;
      default:
    }
  }

  private static String text(byte[] p) { return new String(p, StandardCharsets.UTF_8); }

  private void call(String function, String id, String rest) { enqueue(new Object[] { "__still." + function + "(" + id + "," + rest + ")" }); }

  /** Lines up a call, or output of a run (its quoted id, the bytes). Output that waits is put together, so a
   *  stream costs the page one call at a time, not one a message. */
  private void enqueue(Object[] item) {
    synchronized (queue) {
      Object[] last = queue.isEmpty() ? null : queue.get(queue.size() - 1);
      if (item.length == 2 && last != null && last.length == 2 && last[0].equals(item[0])) {
        byte[] a = (byte[]) last[1], b = (byte[]) item[1];
        byte[] both = Arrays.copyOf(a, a.length + b.length);
        System.arraycopy(b, 0, both, a.length, b.length);
        last[1] = both;
      } else {
        queue.add(item);
      }
      if (flushing) return;
      flushing = true;
    }
    page.later(this::flush, 4);
  }

  private void flush() {
    List<Object[]> items;
    synchronized (queue) {
      items = new ArrayList<>(queue);
      queue.clear();
      flushing = false;
    }
    for (Object[] it : items) page.run(it.length == 2 ? "__still.d(" + it[0] + ",\"" + Base64.getEncoder().encodeToString((byte[]) it[1]) + "\")" : (String) it[0]);
  }
}
