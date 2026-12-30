# Still for phones

Still Connect on iOS and Android: the projects and sessions on your computers, and the ones your team
shares on a server, from your phone. A phone runs no sessions of its own, so this is that and nothing else.

- Sign in to Still Cloud, and the computers linked to your account come as servers, each while it is on.
  Or join a server with an invite link: tap a `still://` link, or paste it.
- The first screen shows who else is on and what each of them is at, what needs you, then each project over
  its sessions, each saying what it is doing.
- A Claude or Antigravity session reads as a conversation, with its diffs and questions, and Claude's plans and
  checklists. Choices the agent asks for are buttons, which press the same keys in the terminal.
- Start Claude, Codex or Antigravity, installing one the server doesn't have, and watch or type into any session. A phone is
  for agents: shells and processes are neither listed nor started there. The terminal keeps the size the
  computer gave it, so looking from a phone reshapes nothing. Under the terminal are
  the keys a phone lacks (esc, arrows, ⇧⇥, ^C and so on) and a message box, which has the phone's dictation
  and autocorrect. The keyboard button types straight into the terminal.
- Read files, look at changes, stage, commit, switch branches, pull and push.
- Invite people, if you run the server.

There are no notifications while the app is closed: it hears from a server only while it is connected to it.

## Build

Both apps carry the same web UI, which needs Node:

```sh
node mobile/build.mjs
```

### Android

Plug in a phone (Android 10 or later) with USB debugging on:

```sh
node mobile/build.mjs install
```

That builds the app, installs it and opens it. `node mobile/build.mjs android` only builds
`build/mobile/Still.apk`.

Your computer needs Node, a JDK (17 or later) and the Android SDK. Android Studio brings the last two. With the
command-line tools alone:

```sh
sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0"   # newer ones on Windows want / for ;
```

No Gradle. `ANDROID_HOME` and `JAVA_HOME` say where the SDK and the JDK are, if the build doesn't find them.
The package is signed with this computer's debug key. To sign with your own, set `STILL_KEYSTORE` and
`STILL_KEYSTORE_PASS` (the key's alias is `androiddebugkey`).

### iOS

Needs a Mac with Xcode, Node, and iOS 17 or later on the phone. Open `mobile/ios/Still.xcodeproj`, pick your
team under Signing & Capabilities, and run. Xcode builds the web UI itself; it looks for `node` on the `PATH`
and in Homebrew's usual places. To use your own bundle identifier, change `app.still.mobile` there.

## Source

| | |
|---|---|
| `web/` | the UI of both apps. The session logic is the desktop's (`../ui/src`); the screens are its own |
| `web/src/web.ts` | what a phone's browser needs around the same UI, on Still Cloud and a server's own page (see `../web`) |
| `web/fonts/` | Inter and IBM Plex Mono, under the SIL Open Font License (beside them), so that text looks the same on both |
| `android/` | a `WebView`, and in Java the connection to a server, the key in the Android Keystore |
| `ios/` | a `WKWebView`. The connection to a server is the Mac's own `../native/Connect.swift` |
| `build.mjs` | the web UI, and the Android package |

The page talks to its app as it does on a desktop: `rpc` for what has an answer, `still` messages for what a
session is sent, and `__still` calls coming back (`ui/src/bridge.ts`). Alerts, prompts and menus, native on a
desktop, are sheets the page draws itself (`web/src/shim.ts`). `npx tsc --noEmit -p mobile/tsconfig.json`
type-checks it, and `make check` does so along with the desktop's.
