#!/bin/sh
# Installs or updates Still on a Mac or on Linux:  curl -fsSL <this file> | sh
# Downloads the latest release, checks it against the release's checksums, and puts Still.app in Applications, or
# on Linux the app in ~/.local/lib/still with an entry in the applications menu and a `still` command.
# STILL_DIR installs somewhere else. STILL_NO_OPEN=1 doesn't open it afterwards.
set -eu

say() { printf '%s\n' "$*"; }
fail() { printf 'still: %s\n' "$*" >&2; exit 1; }

releases=${STILL_RELEASES:-https://github.com/andrei-m-code/still/releases/latest/download}

# fetch <pattern> <what it is>: the release's file of that name, checked, as $tmp/$name
fetch() {
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "$releases/SHA256SUMS" -o "$tmp/sums" || fail "no release was found at $releases"
  name=$(awk -v p="$1" '$2 ~ p { print $2; exit }' "$tmp/sums")
  [ -n "$name" ] || fail "the latest release has no $2."
  say "Installing Still, a desktop app for Claude Code, Codex and Antigravity."
  say "Downloading $name"
  curl -fSL --progress-bar "$releases/$name" -o "$tmp/$name"
  if command -v sha256sum >/dev/null; then check='sha256sum -c -'; else check='shasum -a 256 -c -'; fi
  (cd "$tmp" && grep "  $name\$" sums | $check >/dev/null) || fail "the download doesn't match its checksum."
  mkdir "$tmp/new"
}

agents() { say "It runs the agents you already have: install Claude Code, Codex or Antigravity for agent sessions."; }
running() { say "Still is running. Close and reopen it for the new version; your sessions come back."; }

mac() {
  [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || fail "Still needs macOS 13 or later."
  dir=${STILL_DIR:-/Applications}
  [ -z "${STILL_DIR:-}" ] && [ ! -w "$dir" ] && dir=$HOME/Applications
  mkdir -p "$dir"
  fetch '^Still-[0-9.]+[.]zip$' 'Mac app'
  ditto -x -k "$tmp/$name" "$tmp/new"
  [ -d "$tmp/new/Still.app" ] || fail "there is no Still.app in $name."

  # The old app is moved aside first, so a failure leaves it where it was.
  [ ! -d "$dir/Still.app" ] || mv "$dir/Still.app" "$tmp/old.app"
  if ! mv "$tmp/new/Still.app" "$dir/Still.app"; then
    [ ! -d "$tmp/old.app" ] || mv "$tmp/old.app" "$dir/Still.app"
    fail "couldn't write to $dir."
  fi
  say "Installed $dir/Still.app"
  agents
  say "To remove it, delete the app and ~/Library/Application Support/Still."
  if pgrep -x Still >/dev/null 2>&1; then running
  elif [ -z "${STILL_NO_OPEN:-}" ]; then open "$dir/Still.app"
  fi
}

# What the window is drawn with. Each distribution has its own name for it.
webkit() {
  if [ "$(id -u)" = 0 ]; then sudo=; else sudo=sudo; fi
  if command -v apt-get >/dev/null; then set -- $sudo apt-get install -y libwebkitgtk-6.0-4
  elif command -v dnf >/dev/null; then set -- $sudo dnf install -y webkitgtk6.0
  elif command -v pacman >/dev/null; then set -- $sudo pacman -S --needed --noconfirm webkitgtk-6.0
  elif command -v zypper >/dev/null; then set -- $sudo zypper --non-interactive install libwebkitgtk-6_0-4
  else fail "Still needs GTK 4 and WebKitGTK 6.0. Install them with your system's package manager, then run this again."
  fi
  say "Still draws its window with WebKitGTK, which isn't here yet. Installing it:  $*"
  "$@" </dev/null || fail "that didn't work. Install WebKitGTK 6.0, then run this again."
}

linux() {
  case "$(uname -m)" in
    x86_64 | amd64) arch=amd64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) fail "there is no build for $(uname -m)." ;;
  esac
  dir=${STILL_DIR:-$HOME/.local/lib/still}
  share=${XDG_DATA_HOME:-$HOME/.local/share}
  fetch "^Still-[0-9.]+-linux-$arch[.]tar[.]gz\$" "Linux app for $arch"
  tar -xzf "$tmp/$name" -C "$tmp/new"
  [ -f "$tmp/new/still" ] || fail "there is no app in $name."
  if ldd "$tmp/new/still" 2>&1 | grep -q 'lib[a-z0-9.-]* => not found'; then webkit; fi
  missing=$(ldd "$tmp/new/still" 2>&1 | grep 'not found' || true)
  [ -z "$missing" ] || fail "this system is too old for Still, or something is missing:
$missing"

  # Moved into place under the same name: a running program can be replaced that way, not written over.
  mkdir -p "$dir" "$HOME/.local/bin" "$share/applications" "$share/icons/hicolor/256x256/apps"
  for f in still still-worker still.png; do
    cp "$tmp/new/$f" "$dir/.$f.new"
    mv -f "$dir/.$f.new" "$dir/$f"
  done
  ln -sf "$dir/still" "$HOME/.local/bin/still"
  cp "$dir/still.png" "$share/icons/hicolor/256x256/apps/app.still.Still.png"
  cat > "$share/applications/app.still.Still.desktop" <<END
[Desktop Entry]
Type=Application
Name=Still
Comment=Claude Code, Codex and Antigravity sessions, sorted by project
Exec="$dir/still"
Icon=app.still.Still
Terminal=false
Categories=Development;
StartupWMClass=app.still.Still
END
  if command -v update-desktop-database >/dev/null; then update-desktop-database -q "$share/applications" || true; fi
  say "Installed $dir/still, and added Still to the applications menu."
  agents
  say "To remove it, delete $dir, ~/.local/bin/still, $share/applications/app.still.Still.desktop and ~/.config/Still."
  if pgrep -x -u "$(id -u)" still >/dev/null 2>&1; then running
  elif [ -z "${STILL_NO_OPEN:-}" ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    nohup "$dir/still" >/dev/null 2>&1 &
  fi
}

main() {
  case "$(uname -s)" in
    Darwin) mac ;;
    Linux) linux ;;
    *) fail "there is no app for $(uname -s). On Windows, use install.ps1." ;;
  esac
}

main "$@" # called last, so that half a download runs nothing
