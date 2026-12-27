package app.still.mobile;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.security.interfaces.ECPublicKey;
import java.util.Arrays;
import java.util.Base64;
import java.util.concurrent.LinkedBlockingQueue;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * As much of a WebSocket client (RFC 6455) as Still Connect needs: binary messages over TLS 1.3, to a server
 * whose key is the one the invite link named. Android has no such client of its own without a library.
 */
final class WebSocket {
  /** Told from the reading thread. `closed` comes once, however the connection ended. */
  interface Listener {
    void message(WebSocket from, byte[] data);
    void closed(WebSocket from, String why);
  }

  private static final int MAX_MESSAGE = 17 << 20;
  private static final int CONTINUATION = 0, BINARY = 2, CLOSE = 8, PING = 9, PONG = 10;
  private static final SecureRandom random = new SecureRandom();

  private final String address, pin;
  private final Listener listener;
  private final LinkedBlockingQueue<byte[]> outgoing = new LinkedBlockingQueue<>();
  private volatile Socket socket;
  private volatile boolean closed;
  /** When anything last came from the server, to tell a connection that died without a word. */
  volatile long heard;

  WebSocket(String address, String pin, Listener listener) {
    this.address = address;
    this.pin = pin;
    this.listener = listener;
  }

  void start() {
    Thread t = new Thread(this::run, "still-read");
    t.setDaemon(true);
    t.start();
  }

  void send(byte[] data) { if (!closed) outgoing.add(frame(BINARY, data)); }

  void ping() { if (!closed) outgoing.add(frame(PING, new byte[0])); }

  void close() {
    closed = true;
    outgoing.add(new byte[0]); // wakes the writer so it can leave
    Socket s = socket;
    // Closing a TLS socket writes to it, which may wait on a network that is gone.
    if (s != null) new Thread(() -> { try { s.close(); } catch (IOException ignored) { } }).start();
  }

  /** The point of a P-256 key in the uncompressed form (04, x, y), as the server writes keys and pins. */
  static byte[] point(ECPublicKey key) {
    byte[] out = new byte[65];
    out[0] = 4;
    byte[][] parts = { key.getW().getAffineX().toByteArray(), key.getW().getAffineY().toByteArray() };
    for (int i = 0; i < 2; i++) {
      byte[] p = parts[i];
      int skip = Math.max(0, p.length - 32), length = p.length - skip; // a leading zero for the sign, or one short
      System.arraycopy(p, skip, out, 1 + 32 * i + (32 - length), length);
    }
    return out;
  }

  static String base64url(byte[] b) { return Base64.getUrlEncoder().withoutPadding().encodeToString(b); }

  /** The server shows a certificate it made itself. What is checked is its key: the one the invite named. */
  private X509TrustManager pinned() {
    return new X509TrustManager() {
      @Override public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {
        throw new CertificateException("Not a client check.");
      }
      @Override public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
        if (chain == null || chain.length == 0 || !(chain[0].getPublicKey() instanceof ECPublicKey)) throw new CertificateException("No key.");
        try {
          String found = base64url(MessageDigest.getInstance("SHA-256").digest(point((ECPublicKey) chain[0].getPublicKey())));
          if (!found.equals(pin)) throw new CertificateException("Another key.");
        } catch (java.security.NoSuchAlgorithmException e) {
          throw new CertificateException(e);
        }
      }
      @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
    };
  }

  private void run() {
    String why = "The server can’t be reached.";
    boolean open = false;
    try {
      URI u = new URI("wss://" + address + "/");
      if (u.getHost() == null || u.getPort() < 0) throw new IOException("bad address");
      Socket plain = new Socket();
      socket = plain;
      plain.connect(new InetSocketAddress(u.getHost(), u.getPort()), 8000);
      plain.setTcpNoDelay(true);
      plain.setSoTimeout(45_000); // the server pings every 20 seconds: longer silence is a dead connection
      SSLContext tls = SSLContext.getInstance("TLSv1.3");
      tls.init(null, new TrustManager[] { pinned() }, null);
      SSLSocket s = (SSLSocket) tls.getSocketFactory().createSocket(plain, u.getHost(), u.getPort(), true);
      socket = s;
      if (closed) { s.close(); throw new IOException("closed"); }
      s.setEnabledProtocols(new String[] { "TLSv1.3" });
      s.startHandshake();

      DataInputStream in = new DataInputStream(new BufferedInputStream(s.getInputStream(), 1 << 16));
      OutputStream out = s.getOutputStream();
      upgrade(in, out, address);
      open = true;
      heard = System.nanoTime();
      writer(out);
      read(in);
      why = "The server closed the connection.";
    } catch (SSLException e) {
      why = open ? "The connection to the server was lost." : "The server at that address has a different key than the invite named.";
    } catch (Exception e) {
      if (open) why = "The connection to the server was lost.";
    } finally {
      close();
      listener.closed(this, why);
    }
  }

  private static void upgrade(DataInputStream in, OutputStream out, String host) throws Exception {
    byte[] nonce = new byte[16];
    random.nextBytes(nonce);
    String key = Base64.getEncoder().encodeToString(nonce);
    out.write(("GET / HTTP/1.1\r\nHost: " + host + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        + "Sec-WebSocket-Key: " + key + "\r\nSec-WebSocket-Version: 13\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
    out.flush();
    String status = line(in);
    if (!status.startsWith("HTTP/1.1 101")) throw new IOException("refused: " + status);
    String accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1")
        .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII)));
    boolean accepted = false;
    for (String h = line(in); !h.isEmpty(); h = line(in)) {
      int colon = h.indexOf(':');
      if (colon > 0 && h.substring(0, colon).equalsIgnoreCase("Sec-WebSocket-Accept")) accepted = h.substring(colon + 1).trim().equals(accept);
    }
    if (!accepted) throw new IOException("not a WebSocket");
  }

  private static String line(DataInputStream in) throws IOException {
    StringBuilder b = new StringBuilder();
    for (int c = in.read(); c != '\n'; c = in.read()) {
      if (c < 0 || b.length() > 4096) throw new EOFException();
      if (c != '\r') b.append((char) c);
    }
    return b.toString();
  }

  private void writer(OutputStream out) {
    Thread t = new Thread(() -> {
      try {
        while (!closed) {
          byte[] f = outgoing.take();
          if (closed) break;
          out.write(f);
          if (outgoing.isEmpty()) out.flush();
        }
      } catch (IOException | InterruptedException e) {
        close(); // the reader hears of it, and tells
      }
    }, "still-write");
    t.setDaemon(true);
    t.start();
  }

  private void read(DataInputStream in) throws IOException {
    byte[] message = new byte[0];
    boolean within = false;
    while (!closed) {
      int first = in.readUnsignedByte(), second = in.readUnsignedByte();
      int opcode = first & 0x0f;
      boolean fin = (first & 0x80) != 0;
      if ((second & 0x80) != 0) throw new IOException("a server masks nothing");
      long length = second & 0x7f;
      if (length == 126) length = in.readUnsignedShort();
      else if (length == 127) length = in.readLong();
      if (length < 0 || length + message.length > MAX_MESSAGE) throw new IOException("too large");
      byte[] payload = new byte[(int) length];
      in.readFully(payload);
      heard = System.nanoTime();
      if (opcode == CLOSE) return;
      if (opcode == PING) { outgoing.add(frame(PONG, payload)); continue; }
      if (opcode == PONG) continue;
      if (opcode != (within ? CONTINUATION : BINARY)) throw new IOException("unexpected frame");
      if (within) {
        int at = message.length;
        message = Arrays.copyOf(message, at + payload.length);
        System.arraycopy(payload, 0, message, at, payload.length);
      } else {
        message = payload;
      }
      within = !fin;
      if (fin) {
        listener.message(this, message);
        message = new byte[0];
      }
    }
  }

  /** One whole frame from the client, which masks what it sends. */
  private static byte[] frame(int opcode, byte[] data) {
    int n = data.length, header = n < 126 ? 2 : n < 65536 ? 4 : 10;
    byte[] f = new byte[header + 4 + n];
    f[0] = (byte) (0x80 | opcode);
    if (n < 126) {
      f[1] = (byte) (0x80 | n);
    } else if (n < 65536) {
      f[1] = (byte) (0x80 | 126);
      f[2] = (byte) (n >> 8);
      f[3] = (byte) n;
    } else {
      f[1] = (byte) (0x80 | 127);
      for (int i = 0; i < 8; i++) f[2 + i] = (byte) ((long) n >> (56 - 8 * i));
    }
    byte[] mask = new byte[4];
    random.nextBytes(mask);
    System.arraycopy(mask, 0, f, header, 4);
    for (int i = 0; i < n; i++) f[header + 4 + i] = (byte) (data[i] ^ mask[i & 3]);
    return f;
  }
}
