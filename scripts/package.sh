#!/bin/sh
# What a release carries besides the Mac app (`make release`): the Windows and Linux apps, and SHA256SUMS over
# everything in build/release. The install scripts (scripts/install.sh, scripts/install.ps1) fetch these by name.
# On a Mac it also signs SHA256SUMS, into SHA256SUMS.sig: the apps update to nothing else.
# On Windows and on Linux it builds that system's app and packs it (desktop/README.md says what that needs), which
# is what the `apps` workflow runs. On a Mac it takes what that workflow built from the commit checked out here.
set -eu
cd "$(dirname "$0")/.."
root=$(pwd)
version=$(sed -n '/CFBundleShortVersionString/s/.*<string>\(.*\)<\/string>.*/\1/p' native/Info.plist)
out=$root/build/release
work=$root/build/package
rm -rf "$work"
mkdir -p "$out" "$work/app"

case "$(uname -s)" in
  Darwin)
    commit=$(git rev-parse HEAD)
    run=$(gh run list --workflow apps.yml --commit "$commit" --status success --limit 1 --json databaseId -q '.[0].databaseId')
    [ -n "$run" ] || { echo "the apps workflow has not finished for $commit: push it first" >&2; exit 1; }
    gh run download "$run" --dir "$work/run" --pattern 'app-*'
    rm -f "$out"/Still-*-windows-*.zip "$out"/Still-*-linux-*.tar.gz
    mv "$work"/run/app-*/Still-"$version"-* "$out/"
    ;;
  Linux)
    node desktop/build.mjs
    case "$(uname -m)" in aarch64 | arm64) arch=arm64 ;; *) arch=amd64 ;; esac
    cp build/linux/still build/linux/still-session build/linux/still.png "$work/app/"
    cp build/linux/still-session "$work/app/still-worker" # TODO: the old names. Up to 0.0.19 Still updates to nothing without it
    tar --owner=0 --group=0 -C "$work/app" -czf "$out/Still-$version-linux-$arch.tar.gz" still still-session still-worker still.png
    ;;
  *)
    node desktop/build.mjs
    cp build/windows/Still.exe build/windows/still-session.exe "$work/app/"
    cp build/windows/still-session.exe "$work/app/still-worker.exe" # TODO: the old names
    zip=$out/Still-$version-windows-x64.zip
    rm -f "$zip"
    (cd "$work/app" && /c/Windows/System32/tar.exe -a -cf "$(cygpath -w "$zip")" *) # writes zip, Git's tar doesn't
    ;;
esac

if command -v sha256sum >/dev/null; then sum=sha256sum; else sum='shasum -a 256'; fi
(cd "$out" && for f in Still-"$version"*; do $sum "$f"; done | sed 's/ \*/  /' > SHA256SUMS)
rm -rf "$work"
rm -f "$out/SHA256SUMS.sig"
if [ "$(uname -s)" = Darwin ]; then
  key=${STILL_KEY:-$root/../still-cloud/keys/release.pem}
  [ -f "$key" ] || { echo "no key to sign the release with at $key" >&2; exit 1; }
  # What the apps carry has to be this key's other half, or they would refuse the release.
  public=$(openssl ec -in "$key" -pubout -outform DER 2>/dev/null | tail -c 65 | base64)
  grep -qF "\"$public\"" native/Update.swift || { echo "the apps carry another key than $key" >&2; exit 1; }
  # An app without Still's own certificate would lose what people allowed it (scripts/sign.sh).
  cert=${STILL_CERT:-$root/../still-cloud/keys/app.pem}
  id=$(openssl x509 -in "$cert" -noout -fingerprint -sha1 | sed 's/.*=//;s/://g' | tr 'A-F' 'a-f')
  ditto -xk "$out/Still-$version.zip" "$work"
  codesign -d -r- "$work/Still.app" 2>/dev/null | grep -qF "certificate leaf = H\"$id\"" || { echo "Still-$version.zip isn't signed with $cert: make release again" >&2; exit 1; }
  rm -rf "$work"
  openssl dgst -sha256 -sign "$key" -out "$out/SHA256SUMS.sig" "$out/SHA256SUMS"
fi
cat "$out/SHA256SUMS"
