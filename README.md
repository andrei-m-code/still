<p align="center">
  <img src="docs/icon.png" width="112" height="112" alt="Still app icon">
</p>

<h1 align="center">Still</h1>

<p align="center">
  <b>A calm desk for your coding agents.</b><br>
  Run Claude Code, Codex and Antigravity side by side, with your files, Git and dev servers in the same window.
</p>

<p align="center">
  <a href="#install"><img src="docs/buttons/install.svg" height="44" alt="Install Still"></a>
  &nbsp;
  <a href="https://stilldesk.dev"><img src="docs/buttons/website.svg" height="44" alt="Website"></a>
</p>

<p align="center">
  <sub>macOS, Windows and Linux &nbsp;·&nbsp; 2 MB Mac download &nbsp;·&nbsp; No Electron &nbsp;·&nbsp; Free and open source</sub>
</p>

<p align="center">
  <img src="docs/screenshots/hero.webp" alt="Still with a web shop open: a Claude session that has fixed the checkout, its diff beside it, another Claude glowing amber because it asks for permission, one with two subagents, and a Codex session glowing blue because it has finished." width="100%">
</p>

## One window for all of them

<table>
<tr>
<td width="50%" valign="top">
  <img src="docs/screenshots/needs-you.webp" alt="A permission request from Claude, with its four answers as buttons" width="100%">
  <h3>See who needs you</h3>
  <p>A session that waits for an answer glows amber, and one that finished while you were away glows blue. <kbd>⌘J</kbd> takes you to the next one.</p>
</td>
<td width="50%" valign="top">
  <img src="docs/screenshots/conversation.webp" alt="A Claude session as a conversation, and a Codex session as its terminal" width="100%">
  <h3>Conversation or terminal</h3>
  <p>Read any agent as a clean page you can scroll, search and write in, or switch to its live terminal with <kbd>⇧⌘C</kbd>. It is the same session either way.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
  <img src="docs/screenshots/subagents.webp" alt="Two subagents of a Claude session, both done, over what they found" width="100%">
  <h3>Follow the subagents</h3>
  <p>See what each subagent is for, whether it is still working and what it came back with, including other agents that yours started.</p>
</td>
<td width="50%" valign="top">
  <img src="docs/screenshots/git.webp" alt="The Changes panel beside the diff of a file" width="100%">
  <h3>Review and commit</h3>
  <p>Browse and edit files, read diffs side by side or inline, then stage, commit, switch branches, pull and push without leaving.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
  <img src="docs/screenshots/limits.webp" alt="Codex session and weekly limits, with a chart of the week against an even pace" width="100%">
  <h3>Know your limits</h3>
  <p>Session and weekly limits for every agent stay in the sidebar. Open one to see whether this week will last.</p>
</td>
<td width="50%" valign="top">
  <img src="docs/screenshots/anywhere.webp" alt="Still on two phones: the list of sessions, and a permission request with its answers" width="100%">
  <h3>Pick it up anywhere</h3>
  <p>Optional <a href="https://stilldesk.dev">Still Cloud</a> opens your live sessions on another computer, in a browser or on a phone, and lets you invite a teammate.</p>
</td>
</tr>
</table>

### Ask Still itself

Press <kbd>⌘K</kbd> and type a name to find it, or say what you want: *how much of my week is left?*, *switch every
agent in api to Opus*, *put the two reviews side by side*, *commit this with a good message*. Still tells a search from
a request as you type, does it through your own Claude Code or Codex, and asks first before anything that can't be taken
back. Hold the microphone to say it instead, or write *to session: run the tests* to send your words straight to the session in front.

### Let it work without you

Say what you want and when, such as *every weekday at 8, tell me which mail needs an answer*, and an agent sets it up as an
automation: a script where one will do, which costs no tokens, and an agent only for what takes judgment. Automations run
while Still is open: on a schedule, when files arrive in a folder, or when you ask.

To reach a mailbox, a messenger or any other service, describe it and an agent builds the connector with you. You type
passwords into Still's own window, not into the chat. You agree once to what an automation may do, and in a conversation Still
asks you before a connector sends or changes anything.

<p align="center">
  <img src="docs/screenshots/themes.webp" alt="One Still window cut into eight slanted strips, each in another color theme" width="100%">
</p>

<p align="center">
  <b>Fifteen color themes, for the whole app or for a single session.</b>
</p>

## Quiet by design

- **Your agents, your accounts.** Still runs the CLIs you already have. It needs no sign-in and writes nothing to their settings. While it is open it tells us that it is in use (its version, your system and country, and a random number), never what you do in it, and a switch in Settings turns that off.
- **Small and native.** Swift and AppKit on the Mac, with no Electron and no UI framework.
- **Everything comes back.** Quit, and the next launch resumes each conversation, even one cut off mid-turn, and restarts your shells and dev servers under their old output.
- **Tiles or splits.** Watch a whole workspace as tiles you can drag and resize (<kbd>⌥⌘G</kbd>), or work in tabs and split panes.
- **Say it instead.** On macOS 26 or newer, hold the microphone and talk. Your Mac writes it down itself, so the sound never leaves it.
- **Awake while it matters.** Keep Awake holds off sleep only while an agent works, if you like.
- **Yours to shape.** Every shortcut can be changed, and Still speaks English, Spanish, French, Simplified Chinese and Russian.

## Install

**macOS & Linux**
```sh
curl -fsSL https://github.com/andrei-m-code/still/raw/main/scripts/install.sh | sh
```

**Windows 11**
```powershell
irm https://github.com/andrei-m-code/still/raw/main/scripts/install.ps1 | iex
```

**Requirements:** macOS 13+, Windows 11, or a modern Linux distro (Ubuntu 24.04, Debian 13, Fedora 40, etc. with WebKitGTK 6.0, installed automatically by the script). The Mac app is the primary build; Windows and Linux are newer—bug reports welcome.

**Agent CLIs:** Claude sessions use [Claude Code](https://code.claude.com/docs/en/overview), Codex sessions use the Codex CLI (also auto-detected inside the Codex desktop app), and Antigravity sessions use [`agy`](https://antigravity.google/docs). One that isn't installed yet, on this computer or another of yours, is a click away: its first session offers to install it. Shells and dev servers work with no agent installed.

<details>
<summary><b>Manual macOS install (.dmg) &amp; Gatekeeper note</b></summary>

1. Download the `.dmg` from [Releases](https://github.com/andrei-m-code/still/releases/latest) and drag **Still** to Applications.
2. Still isn't notarized yet, so macOS blocks the first launch. Open **System Settings › Privacy & Security** and click **Open Anyway**, or run:
   ```sh
   xattr -dr com.apple.quarantine /Applications/Still.app
   ```

</details>

<details>
<summary><b>Install locations &amp; uninstall</b></summary>

| | macOS | Windows | Linux |
| --- | --- | --- | --- |
| **App** | `/Applications/Still.app` | `%LOCALAPPDATA%\Programs\Still` & Start menu | `~/.local/lib/still`, `~/.local/bin/still` & desktop entry |
| **Data** | `~/Library/Application Support/Still` | `%LOCALAPPDATA%\Still` | `~/.config/Still` |

To uninstall, delete those paths. Your workspaces and agent conversation histories are never touched.

</details>

## Shortcuts

<details>
<summary><b>The ones worth knowing</b></summary>

<br>

| Shortcut | Action | | Shortcut | Action |
| --- | --- | --- | --- | --- |
| `⌘K` | Search, or ask Still | | `⇧⌘C` | Toggle conversation / terminal |
| `⌘P` | Quick open file | | `⇧⌘L` | Choose model & effort |
| `⇧⌘P` | Command palette | | `⌘E` | Edit file in place |
| `⌘J` | Next session needing you | | `⌥⌘G` | Toggle Tiles view |
| `⌘O` | Open workspace | | `⌘D` / `⇧⌘D` | Split shell right / below |
| `⇧⌘T` / `⌘T` | New Claude / new shell | | `⌘1` `⌘2` `⌘3` | Sessions, Files, Changes |
| `⇧⌘X` / `⇧⌘A` | New Codex / new Antigravity | | `⌘B` | Toggle sidebar |
| `⌘W` / `⇧⌘H` | Hide pane / reopen pane | | `⌘Z` | Undo layout |

On Windows and Linux most are `Ctrl+Shift` and the letter, so `Ctrl` and a letter stays with your terminal. All of them are in **Settings › Shortcuts**.

</details>

## Under the hood

One small C program per session owns its terminal. A Swift shell on the Mac, and a Go one on Windows and Linux, shows the same TypeScript page. How it fits together, how each agent is started and how to build it is in **[docs/development.md](docs/development.md)**.

```sh
git clone https://github.com/andrei-m-code/still && cd still && make run
```

## License

[MIT](LICENSE)
