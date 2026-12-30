#!/bin/sh
# Signs a release's Mac app with Still's own certificate, the same for every version. What a person allows Still in
# System Settings (App Management, the microphone, a folder) macOS keeps for whoever is signed like that: with none, it
# is kept for that one build, and each update asks for all of it again. No Apple certificate: nothing is notarized.
# Without the certificate, which is kept where the release key is, the app is signed for this build alone.
set -eu
app=$1
cert=${STILL_CERT:-$(cd "$(dirname "$0")/.." && pwd)/../still-cloud/keys/app.pem}
if [ ! -f "$cert" ]; then
  echo "no certificate at $cert: signed for this build alone, not to be released" >&2
  exec codesign --force --deep --timestamp=none --sign - "$app"
fi
# A keychain for this moment, so that nothing is left in the person's own.
tmp=$(mktemp -d)
trap 'security delete-keychain "$tmp/sign.keychain-db" 2>/dev/null; rm -rf "$tmp"' EXIT
security create-keychain -p still "$tmp/sign.keychain-db"
security unlock-keychain -p still "$tmp/sign.keychain-db"
security import "$cert" -k "$tmp/sign.keychain-db" -f pemseq -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple: -s -k still "$tmp/sign.keychain-db" >/dev/null 2>&1
id=$(openssl x509 -in "$cert" -noout -fingerprint -sha1 | sed 's/.*=//;s/://g')
codesign --force --deep --timestamp=none --keychain "$tmp/sign.keychain-db" --sign "$id" "$app"
