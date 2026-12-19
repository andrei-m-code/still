#!/bin/sh
# Takes the README screenshots, docs/screenshots/{midnight,paper,harbor}.png, from demo projects and demo Claude
# and Codex sessions in a hidden Still with its own data folder. Nothing comes from your projects or your Still.
# Run it with `make screenshots`. See docs/screenshots.md.
set -eu
cd "$(dirname "$0")/.."
ROOT=$(pwd)
# Always the same folder: Codex saves its trust in a folder under its path, so it is asked once, not every run.
rm -rf /tmp/still-shots && mkdir /tmp/still-shots
WORK=$(cd /tmp/still-shots && pwd -P) # its real path is the one Claude records
DEMO=$WORK/demo
OUT=$ROOT/docs/screenshots
PORT=5179
export DBG_CHANNEL=shots
step() { build/still-dbg eval "$(cat scripts/screenshots.js)
return await shots.$1"; }

APP_PID=
cleanup() {
  if [ -n "$APP_PID" ]; then
    step "cleanup()" >/dev/null 2>&1 || true
    { kill -9 "$APP_PID"; wait "$APP_PID"; } 2>/dev/null || true
  fi
  pkill -f "$WORK/data/runs" 2>/dev/null || true # a worker that outlived its session
  # Claude's transcripts of the demo sessions, in folders named after their working directories.
  for d in "$DEMO"/*; do rm -rf "$HOME/.claude/projects/$(printf %s "$d" | sed 's/[^A-Za-z0-9]/-/g')"; done
  if [ -n "${KEEP:-}" ]; then echo "kept $WORK"; else rm -rf "$WORK"; fi
}
trap cleanup EXIT INT TERM

sh scripts/demo-projects.sh "$DEMO"
mkdir -p "$WORK/data" "$OUT"
STILL_HIDDEN=1 STILL_DEBUG=1 STILL_DEBUG_CHANNEL=shots STILL_DATA_DIR="$WORK/data" \
  build/Still.app/Contents/MacOS/Still >"$WORK/app.log" 2>&1 &
APP_PID=$!
sleep 3

echo "projects: $(step "setup(['$DEMO/acme-web', '$DEMO/orbit-api', '$DEMO/pixel-notes'])")"
echo "asking Claude (Haiku) and Codex (low effort), read-only questions..."
step "ask()"
step "server($PORT)" >/dev/null
for p in / /src/pages/Checkout.tsx /src/lib/cart.ts /src/components/Header.tsx / /src/lib/format.ts /index.html; do
  curl -s -o /dev/null "http://127.0.0.1:$PORT$p" || true
  sleep 0.3
done

step "paper()" >/dev/null
build/still-dbg snap "$WORK/paper.png"
step "harbor()"
build/still-dbg snap "$WORK/harbor.png"
echo "resuming the windows in the dark theme..."
step "midnight()"
build/still-dbg snap "$WORK/midnight.png"

# The sidebar material under each page (the snapshot leaves it transparent), then the backdrop gradient.
swift scripts/frame.swift "$WORK/paper.png" "$OUT/paper.png" '#e4e4e2' 0 '#e8edf6' '#f4ecef'
swift scripts/frame.swift "$WORK/harbor.png" "$OUT/harbor.png" '#1e2636' 0 '#e6ecf5' '#eef0f7'
swift scripts/frame.swift "$WORK/midnight.png" "$OUT/midnight.png" '#24262d' 1 '#1a2140' '#3b2a4a'
echo "wrote docs/screenshots/midnight.png, paper.png and harbor.png"
