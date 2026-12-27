// The Windows and Linux app. A module of its own so that still-server stays without dependencies; its path lies
// under the server's so that it can use the server's internal packages.
module github.com/andrei-m-code/still/server/desktop

go 1.26.0

require (
	github.com/andrei-m-code/still/server v0.0.0
	golang.org/x/sys v0.48.0
)

require (
	git.sr.ht/~jackmordaunt/go-toast/v2 v2.0.3 // indirect
	github.com/coder/websocket v1.8.14 // indirect
	github.com/ebitengine/purego v0.11.3 // indirect
	github.com/go-ole/go-ole v1.3.0 // indirect
	github.com/godbus/dbus/v5 v5.2.2 // indirect
	github.com/wailsapp/wails/v3 v3.2.0
	golang.org/x/term v0.46.0 // indirect
)

replace github.com/andrei-m-code/still/server => ../server
