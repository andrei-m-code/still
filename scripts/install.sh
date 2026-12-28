#!/bin/sh
# Installs or updates Still on a Mac:  curl -fsSL <this file> | sh
# Downloads the latest release, checks it against the release's checksums and puts Still.app in Applications.
# STILL_DIR installs somewhere else. STILL_NO_OPEN=1 doesn't open it afterwards.
set -eu

say() { printf '%s\n' "$*"; }
fail() { printf 'still: %s\n' "$*" >&2; exit 1; }

main() {
  [ "$(uname -s)" = Darwin ] || fail "this installs the Mac app. On Windows, use install.ps1."
  [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || fail "Still needs macOS 13 or later."
  releases=${STILL_RELEASES:-https://github.com/andrei-m-code/still/releases/latest/download}
  dir=${STILL_DIR:-/Applications}
  [ -z "${STILL_DIR:-}" ] && [ ! -w "$dir" ] && dir=$HOME/Applications
  mkdir -p "$dir"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT

  curl -fsSL "$releases/SHA256SUMS" -o "$tmp/sums" || fail "no release was found at $releases"
  name=$(awk '$2 ~ /^Still-[0-9.]+\.zip$/ { print $2; exit }' "$tmp/sums")
  [ -n "$name" ] || fail "the latest release has no Mac app."
  say "Installing Still, a desktop app for Claude Code, Codex and Antigravity."
  say "Downloading $name"
  curl -fSL --progress-bar "$releases/$name" -o "$tmp/$name"
  (cd "$tmp" && grep "  $name\$" sums | shasum -a 256 -c - >/dev/null) || fail "the download doesn't match its checksum."
  ditto -x -k "$tmp/$name" "$tmp/new"
  [ -d "$tmp/new/Still.app" ] || fail "there is no Still.app in $name."

  # The old app is moved aside first, so a failure leaves it where it was.
  [ ! -d "$dir/Still.app" ] || mv "$dir/Still.app" "$tmp/old.app"
  if ! mv "$tmp/new/Still.app" "$dir/Still.app"; then
    [ ! -d "$tmp/old.app" ] || mv "$tmp/old.app" "$dir/Still.app"
    fail "couldn't write to $dir."
  fi
  say "Installed $dir/Still.app"
  say "It runs the agents you already have: install Claude Code, Codex or Antigravity for agent sessions."
  say "To remove it, delete the app and ~/Library/Application Support/Still."
  if pgrep -x Still >/dev/null 2>&1; then
    say "Still is running. Close and reopen it for the new version; your sessions come back."
  elif [ -z "${STILL_NO_OPEN:-}" ]; then
    open "$dir/Still.app"
  fi
}

main "$@" # called last, so that half a download runs nothing
