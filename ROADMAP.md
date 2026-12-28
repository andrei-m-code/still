# Roadmap

Ideas for what Still could do next, in rough order. Nothing here is promised. Surveyed December 2026.

Every idea has to pass the same test as the rest of the app: it keeps the bundle around 2 MB, adds no runtime
dependency, writes nothing to the user's agent configuration, and looks like it belongs in macOS.

Size is how much of the app a change touches: **S** is one or two files, **M** crosses the UI and the native side,
**L** adds a new concept to the workspace.

## Where Still stands

| | Others | Still |
| --- | --- | --- |
| Sessions come back | Often a resume from the saved conversation. cmux says it doesn't checkpoint live processes | Ended when Still closes, brought back when it opens: agents resume their conversations, shells and processes start again |
| Who needs you | Common: rings, badges, notifications | Has it. Notifications can't be answered yet |
| All agents at once | Mostly lists, tabs and splits | Windows view with free layout |
| Usage limits | Conductor added spending and usage views in November | Has it, with a burn-up chart |
| A worktree per task | Standard in Conductor, Paradev (once Superset), T3 Code and the Codex app | Recognizes a worktree, can't make one |
| Comments on a diff, sent to the agent | Conductor, Paradev, Codex app | Missing |
| Pull requests and checks | Conductor and Paradev; cmux shows PR status | Missing |
| Search in conversations | cmux, Conductor | Names only |
| Scripting | cmux (CLI and socket), Paradev (CLI, SDK, MCP) | Missing |
| Phone | Conductor, Paradev, cmux (beta), and the agents' own apps | iOS and Android apps, built from source, in no store |

Still's edge is being small and native. The biggest gap is what happens after an agent finishes:
isolating its work, reviewing it and sending it back.

## Next

### 1. Comment on a diff, send it to the agent (M)

Click a line or drag over several in a diff, write a note, and collect as many as you like. **Send to…** pastes them
into a session as one message, each with its file, line numbers and the quoted code.

- Why: reading what agents wrote is the slow part of running several, and today a remark means retyping paths and
  line numbers by hand.
- How: `DiffView` already knows the old and new number of every line. Notes live in the workspace until sent. The
  text goes in as a bracketed paste, so it works the same for every agent, and you press Return.
- Watch out for: a file that changed after the note was written. Keep the quoted code with the note.

### 2. New session in a worktree (L)

**New Claude in Worktree…** asks for a branch name, makes the worktree and starts the session there. Its row shows the
branch, and Files and Changes follow it. Removing the session offers to remove the worktree, and warns about
uncommitted or unpushed work first.

- Why: two agents in one folder overwrite each other. This is the feature most comparable apps are built around.
- How: Still runs `git worktree add` itself, so both agents get the same behavior and any base branch. Claude's own
  `--worktree` starts from the remote's default branch or the local HEAD only, and may delete the worktree on exit. A
  project already holds a list of roots, but nothing adds a second one yet; that is the real work.
- Include: copying ignored files such as `.env`, reading the same `.worktreeinclude` file Claude Code uses, and one
  optional setup command per project (`npm install`).
- Leave out at first: separate ports and databases per worktree. Pass the worktree's name to the setup command and
  let the project decide.

### 3. Context meter (S)

A thin ring or percentage in a Claude session's title bar showing how full its context is, turning amber near
compaction.

- Why: it tells you when to wrap up or start fresh, and it matters more with six sessions than with one.
- How: the worker already forwards `context_window` from the status line, and the UI ignores it. For Codex, first
  check what its rollout files record.

### 4. Answer from the notification (M)

**Allow** and **Deny** on a permission notification, without switching to Still.

- Why: most interruptions are a one-word answer.
- How: Claude's `PermissionRequest` hook can return a decision. `still-worker hook` would wait for the app's answer.
- Test first: whether the terminal still shows its own prompt while the hook waits. The docs don't say. If it
  doesn't, the hook must give up quickly, or only be used while Still is in the background.
- Rules: show the whole command, never offer Allow when it was cut off, and fall back to the terminal's prompt
  whenever anything goes wrong. Off by default.
- Codex: its hooks can decide too, but must be trusted by the user first, so Codex notifications keep opening the
  session.

### 5. Notarized builds and updates (M)

Sign with a Developer ID, notarize, and check GitHub for a newer release, showing a quiet **Update Available** in the
app menu.

- Why: today the first launch needs a trip to System Settings, which is where many people will stop.
- How: `notarytool` in `make release`, a Homebrew cask, and a small version check that can be turned off. Opening the
  release page is enough to begin with; a self-updater can wait. Needs a paid Apple Developer account.

## After that

### 6. Search inside conversations (M)

⌘K, or a mode of its own, finds sessions by what was said in them, archived ones included, and opens at the match.
Read Claude's transcripts and Codex's rollouts on demand from the native side. Try a plain scan before building an
index.

### 7. Prompt queue and "when limits reset" (M)

Write the next prompt while an agent works, and Still sends it when the turn ends. The same queue can hold a prompt
until a usage limit resets, which Still already knows the time of, and Keep Awake can hold the Mac for it. Never send
into a session that is asking a question, and show queued prompts on the row so nothing fires as a surprise.

### 8. Pull request on the branch (M)

In the Changes panel: create a pull request, see its number, state and checks, and **Send Failure to Agent** when a
check fails. Use the `gh` command if it is installed, and show nothing if it isn't, so Still handles no tokens.

### 9. Stage by hunk (S)

Stage, unstage or discard one hunk from the diff view with `git apply --cached`. Pairs with diff comments: accept what
is good, comment on the rest.

### 10. What changed this turn (M)

A **Last Turn** entry in Changes with only what the agent touched since your last prompt. Take a snapshot of the
working tree at each prompt, as a Git tree under a private ref made with a temporary index, so the user's index and
history are untouched. Restoring to a snapshot can follow, once viewing has proved itself. With several agents in one
folder the changes mix, so this is best after worktrees.

### 11. `still` command and URL scheme (M)

`still open .`, `still new claude --prompt "…"`, `still list --json`, `still send <session> "…"`, and `still://` links beyond today's invite links.
This opens Still to Raycast, Shortcuts and scripts, and lets one agent start another. Use a socket checked by user id,
as the workers do. `send` is powerful: keep it behind a setting.

### 12. Still Cloud (L)

The sessions that run on your computer, from anywhere, through a hosted relay, so there is no server to run: while
your computer is off, it shows as offline on the other devices. The apps stay free and open here; the service is a
product of its own. Built and not open yet: the relay, accounts, the browser client (`web/` here), and the Mac,
Windows, Linux and phone apps signing in to an account (Settings › Connect). Still to come: an address of its
own, so the apps need not ask for one, and teammates on one account.

## Small things

- **Saved prompts (S).** A short list per project or for all, inserted from ⌘K.
- **Fork a conversation (S).** Same history, new session beside the old one, to try a second approach.
- **Ask the other agent (S).** Send a Claude session's diff to a new Codex session for review, or the other way around.
- **Ports in the sidebar (S).** The `ports` lookup exists, but only runs when a session's menu opens. Show the port on
  a running process's row and open it with a click.
- **Menu bar item (S).** How many agents work and wait, with a menu that jumps to them. Off by default.
- **Session templates (S).** Agent, model, effort and first prompt saved under a name.
- **Notification detail (S).** Say what finished, using the agent's last message, not just that it did.
- **Dev servers with the project (S).** Mark a process to start when its project opens.

## Maybe

- **Browser pane.** cmux, Conductor and Paradev have one. A second `WKWebView` costs no bundle size, but a browser
  grows without end. If it happens: a preview of localhost, reload and nothing more.
- **More agents.** A generic agent kind for any command that sends OSC 9 notifications and a title would cover many
  at once without an integration for each.
- **Claude's background sessions.** `claude agents --json` lists them with their state, so ones started outside Still
  could be shown and attached to.
- **Codex app server.** `codex --remote` can attach the terminal interface to a server that reports events properly,
  which would replace reading titles. Its WebSocket transport is still called experimental, so wait.

## Not planned

- **Our own chat interface on the desktop.** The agents' terminals gain features weekly. Wrapping them means always being behind.
- **A full code editor.** Quick edits in place, and Open in Editor for the rest.
- **Boards and issue trackers.** They belong to other tools.
- **Automatic merging of several agents' work.** A clean merge can still be broken code. A person should look.

## Suggested order

1. **Quick wins:** context meter, ports in the sidebar, notification detail.
2. **The review release:** diff comments and staging by hunk.
3. **The isolation release:** worktrees, then pull requests.
4. **Reach:** notarization can go in any time, ideally before telling more people about Still.

## Sources

Features of other apps change quickly; check again before building against them. The comparison on DEV is by the
maintainer of one of the apps in it, and Conductor's entries were read as changelog titles.

- [Conductor changelog](https://www.conductor.build/changelog.md) and [diff viewer](https://www.conductor.build/docs/reference/diff-viewer)
- [cmux README](https://github.com/manaflow-ai/cmux) and [changelog](https://cmux.com/docs/changelog)
- [Paradev, formerly Superset](https://github.com/superset-sh/superset)
- [Codex app](https://developers.openai.com/codex/app/features), [Codex hooks](https://developers.openai.com/codex/hooks) and [app server](https://developers.openai.com/codex/app-server)
- Claude Code [hooks](https://code.claude.com/docs/en/hooks), [worktrees](https://code.claude.com/docs/en/worktrees) and [agent view](https://code.claude.com/docs/en/agent-view)
- [Desktop apps that run several coding agents at once, compared](https://dev.to/dspv/desktop-apps-that-run-several-coding-agents-at-once-compared-47dh)
- [Parallel agent conflicts](https://flaviocopes.com/parallel-agent-conflicts/)
