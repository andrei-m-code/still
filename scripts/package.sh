#!/bin/sh
# What a release carries besides the Mac app (`make release`): the Windows app, then SHA256SUMS over everything
# in build/release. The install scripts (scripts/install.sh, scripts/install.ps1) fetch these by name.
# Needs Go, Node and Zig.
set -eu
cd "$(dirname "$0")/.."
root=$(pwd)
version=$(sed -n '/CFBundleShortVersionString/s/.*<string>\(.*\)<\/string>.*/\1/p' native/Info.plist)
out=$root/build/release
work=$root/build/package
rm -rf "$work"
mkdir -p "$out" "$work/app"

zipup() { # folder, archive
  if command -v zip >/dev/null; then (cd "$1" && zip -q -r "$2" .)
  else (cd "$1" && /c/Windows/System32/tar.exe -a -cf "$(cygpath -w "$2")" *) # Windows' tar writes zip, Git's doesn't
  fi
}

node desktop/build.mjs
cp build/windows/Still.exe build/windows/still-worker.exe "$work/app/"
rm -f "$out/Still-$version-windows-x64.zip"
zipup "$work/app" "$out/Still-$version-windows-x64.zip"

(cd "$out" && ls Still-*.dmg Still-*.zip | xargs shasum -a 256 | sed 's/ \*/  /' > SHA256SUMS)
rm -rf "$work"
cat "$out/SHA256SUMS"
