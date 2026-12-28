package app.still.mobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.drawable.ColorDrawable;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.AtomicFile;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The window around the web UI (mobile/web), and its bridge: what native/App.swift and Runs.swift do on the Mac,
 * for a phone, where every session is on a server. The page is served from the app itself and reaches nothing
 * else: what it says to a server goes through Bridge and Connect.
 */
public class MainActivity extends Activity {
  private static final String ORIGIN = "https://still.invalid";
  /** How long the connections stay up, and the page's timers run, after the app has left the screen. */
  private static final long LINGER = 60_000;

  private final Handler main = new Handler(Looper.getMainLooper());
  private final ExecutorService disk = Executors.newSingleThreadExecutor();
  private final Bridge bridge = new Bridge(new Bridge.Page() {
    @Override public void later(Runnable r, int ms) { main.postDelayed(r, ms); }
    @Override public void run(String code) { if (!isDestroyed()) js(code); }
  });
  private boolean loaded, started;
  private String invite;
  /** Tells the page how much of it the system's bars lie over. */
  private String edges;
  private WebView web;
  private FrameLayout root;
  private Connect connect;
  private Runnable pause;

  @SuppressLint("SetJavaScriptEnabled")
  @Override protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    String device = Settings.Global.getString(getContentResolver(), Settings.Global.DEVICE_NAME);
    connect = new Connect(new DeviceKey(), device != null && !device.isEmpty() ? device : Build.MODEL, new File(getFilesDir(), "cloud.json"), bridge);
    bridge.connect = connect;
    pause = () -> {
      connect.pause();
      web.pauseTimers(); // the page's own clocks tick for nothing by then
    };

    web = new WebView(this);
    web.setBackgroundColor(getColor(R.color.ground));
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setTextZoom(100); // the terminal measures its own text
    web.addJavascriptInterface(new Android(), "StillAndroid");
    web.setWebViewClient(new Page());

    root = new FrameLayout(this);
    root.setBackgroundColor(getColor(R.color.ground));
    root.addView(web);
    // The page runs under the status and navigation bars and keeps clear of them itself, as on an iPhone, so that
    // what dims the screen behind a sheet dims all of it. It never runs under the keyboard. (Android 10 keeps the
    // bars to itself.)
    if (Build.VERSION.SDK_INT >= 30) {
      getWindow().setDecorFitsSystemWindows(false);
      getWindow().setStatusBarColor(Color.TRANSPARENT);
      getWindow().setNavigationBarColor(Color.TRANSPARENT);
    }
    root.setOnApplyWindowInsetsListener((v, insets) -> {
      if (Build.VERSION.SDK_INT >= 30) {
        Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
        int keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom;
        v.setPadding(bars.left, 0, bars.right, keyboard);
        float dp = getResources().getDisplayMetrics().density;
        edges = "document.documentElement.style.setProperty('--top','" + bars.top / dp + "px');"
            + "document.documentElement.style.setProperty('--bottom','" + (keyboard > 0 ? 0 : bars.bottom / dp) + "px')";
        if (loaded) js(edges);
        return WindowInsets.CONSUMED;
      }
      v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
      return insets.consumeSystemWindowInsets();
    });
    setContentView(root);

    // Not the link that started the app, when this is the same start again: it has been offered.
    invite = saved == null ? inviteIn(getIntent()) : null;
    web.loadUrl(ORIGIN + "/index.html");
  }

  // ------------------------------------------------------------ life

  @Override protected void onStart() {
    super.onStart();
    started = true;
    main.removeCallbacks(pause);
    web.resumeTimers();
    connect.wake();
    if (loaded) js("__still.focus(true)");
  }

  @Override protected void onStop() {
    super.onStop();
    started = false;
    if (loaded) js("__still.focus(false)");
    main.postDelayed(pause, LINGER);
  }

  @Override protected void onDestroy() {
    main.removeCallbacks(pause);
    connect.shutdown();
    web.destroy();
    disk.shutdown();
    super.onDestroy();
  }

  /** Dark and light change under the page, which stays: starting over would lose where you are. */
  @Override public void onConfigurationChanged(Configuration config) {
    super.onConfigurationChanged(config);
    getTheme().applyStyle(R.style.Still, true);
    paint(config);
  }

  /** What the page says it wears: "light", "dark", or anything else for as the system is. */
  private String look = "system";

  /** The ground behind the page, and the system bars' icons, light or dark. */
  @SuppressWarnings("deprecation")
  private void paint(Configuration config) {
    boolean light = look.equals("light") || !look.equals("dark") && (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) != Configuration.UI_MODE_NIGHT_YES;
    Configuration as = new Configuration(config);
    as.uiMode = as.uiMode & ~Configuration.UI_MODE_NIGHT_MASK | (light ? Configuration.UI_MODE_NIGHT_NO : Configuration.UI_MODE_NIGHT_YES);
    int ground = createConfigurationContext(as).getColor(R.color.ground);
    Window window = getWindow();
    window.setBackgroundDrawable(new ColorDrawable(ground));
    if (Build.VERSION.SDK_INT < 30) {
      window.setStatusBarColor(ground);
      window.setNavigationBarColor(ground);
    }
    root.setBackgroundColor(ground);
    web.setBackgroundColor(ground);
    if (Build.VERSION.SDK_INT >= 30) {
      int bars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
      window.getInsetsController().setSystemBarsAppearance(light ? bars : 0, bars);
    } else {
      View decor = window.getDecorView();
      int bars = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
      decor.setSystemUiVisibility(light ? decor.getSystemUiVisibility() | bars : decor.getSystemUiVisibility() & ~bars);
    }
  }

  @Override protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    String link = inviteIn(intent);
    if (link == null) return;
    if (loaded) js("__still.join(" + JSONObject.quote(link) + ")");
    else invite = link;
  }

  /** The back button closes what is on top in the page. With nothing to close, the app goes behind the others. */
  @SuppressWarnings("deprecation")
  @Override public void onBackPressed() {
    web.evaluateJavascript("__still.back()", closed -> { if (!"true".equals(closed)) moveTaskToBack(true); });
  }

  private static String inviteIn(Intent intent) {
    String data = intent == null ? null : intent.getDataString();
    return data != null && data.startsWith("still://join/") ? data : null;
  }

  // ------------------------------------------------------------ the page

  private final class Page extends WebViewClient {
    /** The page and its files come from the app's own assets, and nothing else loads. */
    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
      Uri u = request.getUrl();
      String path = u.getPath() == null ? "" : u.getPath();
      String name = path.startsWith("/") ? path.substring(1) : path;
      if ("still.invalid".equals(u.getHost()) && !name.isEmpty() && !name.contains("/") && !name.contains("..")) {
        String type = name.endsWith(".html") ? "text/html" : name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : name.endsWith(".png") ? "image/png" : name.endsWith(".woff2") ? "font/woff2" : "application/octet-stream";
        try {
          return new WebResourceResponse(type, "utf-8", getAssets().open(name));
        } catch (IOException e) {
          // not there
        }
      }
      return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
    }

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
      openUrl(request.getUrl().toString());
      return true;
    }

    @Override public void onPageFinished(WebView view, String url) {
      loaded = true;
      if (edges != null) js(edges);
      if (invite != null) js("__still.join(" + JSONObject.quote(invite) + ")");
      invite = null;
    }

    /** The system took the page's process, and the app would go with it. In front, that is under the finger: it
     *  starts over with a new page instead, as on an iPhone. Out of sight it goes, as before, and starts afresh
     *  when it is opened, with nothing connecting until then. A page that crashed would crash again. */
    @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
      if (detail.didCrash() || !started) return false;
      loaded = false;
      root.removeView(web);
      web.destroy(); // what is still said to it falls on nothing
      recreate();
      return true;
    }
  }

  private void js(String code) { web.evaluateJavascript(code, null); }

  private void openUrl(String url) {
    Uri u = Uri.parse(url);
    String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase();
    if (!scheme.equals("http") && !scheme.equals("https")) return;
    try {
      startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE));
    } catch (RuntimeException e) {
      // no browser to take it
    }
  }

  private File workspace() { return new File(getFilesDir(), "workspace.json"); }

  private String readWorkspace() {
    try (InputStream in = new AtomicFile(workspace()).openRead()) {
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] buffer = new byte[1 << 14];
      for (int n = in.read(buffer); n > 0; n = in.read(buffer)) out.write(buffer, 0, n);
      return new String(out.toByteArray(), StandardCharsets.UTF_8);
    } catch (IOException e) {
      return "";
    }
  }

  private boolean writeWorkspace(String text) {
    AtomicFile file = new AtomicFile(workspace());
    FileOutputStream out = null;
    try {
      out = file.startWrite();
      out.write(text.getBytes(StandardCharsets.UTF_8));
      file.finishWrite(out);
      return true;
    } catch (IOException e) {
      if (out != null) file.failWrite(out);
      return false;
    }
  }

  /** What the page calls. Both methods run on a thread of the web view's own. */
  private final class Android {
    /** What the page starts from (bridge.ts `Boot`). */
    @JavascriptInterface public String boot() {
      try {
        String version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        return new JSONObject().put("os", "android").put("version", version).put("ws", readWorkspace())
            .put("home", "/").put("worker", "").put("runs", "").put("shell", "/bin/sh").toString();
      } catch (Exception e) {
        return "{\"os\":\"android\",\"ws\":\"\"}";
      }
    }

    @JavascriptInterface public void post(String message) {
      try {
        JSONObject o = new JSONObject(message);
        String m = o.getString("m");
        JSONObject a = o.optJSONObject("a");
        if (a == null) a = new JSONObject();
        if (!o.has("id")) { bridge.tell(m, a); return; }
        int id = o.getInt("id");
        try {
          request(id, m, a);
        } catch (JSONException e) {
          bridge.replyTo(id).fail("Bad request"); // or the page would wait for its answer for good
        }
      } catch (JSONException e) {
        // a message of the page that says nothing
      }
    }
  }

  /** What needs the phone itself: its storage, clipboard, share sheet and browser. The rest goes to a server. */
  private void request(int id, String m, JSONObject a) throws JSONException {
    Connect.Reply reply = bridge.replyTo(id);
    switch (m) {
      case "ready":
        reply.ok(null);
        break;
      case "ws.save": {
        String json = a.getString("json");
        disk.execute(() -> { if (writeWorkspace(json)) reply.ok(true); else reply.fail("The phone couldn’t save."); });
        break;
      }
      case "clip.write": {
        String text = a.getString("text");
        main.post(() -> {
          getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Still", text));
          reply.ok(true);
        });
        break;
      }
      case "clip.read":
        main.post(() -> {
          ClipData clip = getSystemService(ClipboardManager.class).getPrimaryClip();
          CharSequence text = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).coerceToText(this);
          reply.ok(text == null ? "" : text.toString());
        });
        break;
      case "share": {
        Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, a.getString("text"));
        main.post(() -> {
          startActivity(Intent.createChooser(send, null));
          reply.ok(true);
        });
        break;
      }
      case "appearance": {
        String theme = a.optString("theme");
        main.post(() -> {
          look = theme;
          paint(getResources().getConfiguration());
          reply.ok(true);
        });
        break;
      }
      case "open.url": {
        String url = a.getString("url");
        main.post(() -> openUrl(url));
        reply.ok(true);
        break;
      }
      default:
        bridge.ask(m, a, reply);
    }
  }
}
