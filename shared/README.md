# shared

The Go packages the Windows and Linux app (`desktop/`) is built from: what the Swift code does for the Mac app.
The server behind Still Cloud is built from them too, so both speak and behave the same.

| Package | What |
| --- | --- |
| `runs` | Starts sessions in `still-session` and attaches to them. |
| `proc` | Runs a short program and collects what it prints. |
| `files`, `git` | A project's files and its checkout, with the answers the page knows from the Mac app. |
| `chat` | Reads a Claude conversation from its transcript. |
| `wire`, `ws`, `keys`, `invite`, `client` | Still Connect: the framing, the WebSocket it rides on, the keys both sides prove themselves with, the invite link, and a client. |

No dependencies. The tests of `runs` start real sessions, so they need the worker: `make go-test` builds it and
runs them all.
