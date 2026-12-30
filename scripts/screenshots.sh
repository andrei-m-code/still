#!/bin/sh
# Takes the README's pictures, docs/screenshots/*.webp, from demo projects and demo Claude and Codex sessions in a
# hidden Still with its own data folder. Nothing comes from your projects or your Still.
# Run it with `make screenshots`. The phones need STILL_SERVER, a built still-cloud-connector. See docs/screenshots.md.
set -eu
cd "$(dirname "$0")/.."
ROOT=$(pwd)
command -v cwebp >/dev/null || { echo "cwebp isn't here: brew install webp"; exit 1; }
# Always the same folder: Codex saves its trust in a folder under its path, so it is asked once, not every run.
rm -rf /tmp/still-shots && mkdir /tmp/still-shots
WORK=$(cd /tmp/still-shots && pwd -P) # its real path is the one Claude records
DEMO=$WORK/demo
OUT=$ROOT/docs/screenshots
PORT=5179
export DBG_CHANNEL=shots
step() { build/still-dbg eval "$(cat scripts/screenshots.js)
return await shots.$1"; }

APP_PID= SERVER_PID=
cleanup() {
  [ -z "$SERVER_PID" ] || kill "$SERVER_PID" 2>/dev/null || true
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
mkdir -p "$WORK/data" "$WORK/raw" "$WORK/pictures" "$OUT"
STILL_HIDDEN=1 STILL_DEBUG=1 STILL_DEBUG_CHANNEL=shots STILL_DATA_DIR="$WORK/data" \
  build/Still.app/Contents/MacOS/Still >"$WORK/app.log" 2>&1 &
APP_PID=$!
sleep 3

echo "projects: $(step "setup(['$DEMO/acme-web', '$DEMO/orbit-api', '$DEMO/pixel-notes'])")"
echo "asking Claude (Haiku) and Codex, read-only questions..."
step "ask()"
step "server($PORT)" >/dev/null
for p in / /src/pages/Checkout.tsx /src/lib/cart.ts /src/components/Header.tsx / /src/lib/format.ts /index.html; do
  curl -s -o /dev/null "http://127.0.0.1:$PORT$p" || true
  sleep 0.3
done

echo "giving them something to do..."
step "work()"

snap() { build/still-dbg snap "$WORK/raw/$1.png"; }
step "hero()"; snap hero
step "one('Checkout flow', 'Price formatting')"; snap both
step "one('Dark mode')"; snap asks
step "one('Release check')"; snap agents
step "one('diff')"; snap git
step "usage()"; snap usage

if [ -n "${STILL_SERVER:-}" ]; then
  export STILL_SERVER_DATA="$WORK/server"
  "$STILL_SERVER" serve --listen 127.0.0.1:7466 --addr 127.0.0.1:7466 --name "Studio Mac" --app "$WORK/data" >"$WORK/server.log" 2>&1 &
  SERVER_PID=$!
  sleep 2
  echo demo-password | "$STILL_SERVER" user add sam --admin --name Sam >/dev/null
  for d in "$DEMO"/*; do "$STILL_SERVER" project add "$d" >/dev/null; done
  node scripts/phone.mjs http://localhost:7466/ sam demo-password "$WORK"
fi

for t in paper honey blossom harbor lagoon cobalt plum ember; do step "theme('$t')" >/dev/null; snap "t-$t"; done

swift scripts/frame.swift "$WORK/raw" "$WORK/pictures"
for f in "$WORK"/pictures/*.png; do
  cwebp -quiet -q 90 -alpha_q 100 -m 6 -sharp_yuv "$f" -o "$OUT/$(basename "$f" .png).webp"
done
ls -l "$OUT"
