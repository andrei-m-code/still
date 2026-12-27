#!/bin/sh
# What a release carries besides the Mac app (`make release`): still-server for each system and the Windows app,
# then SHA256SUMS over everything in build/release. The install scripts in site/ fetch these by name.
# Needs Go, Node and Zig. still-server for macOS is built only on a Mac.
set -eu
cd "$(dirname "$0")/.."
root=$(pwd)
version=$(sed -n '/CFBundleShortVersionString/s/.*<string>\(.*\)<\/string>.*/\1/p' native/Info.plist)
out=$root/build/release
work=$root/build/package
zig=${ZIG:-zig}
warn='-O2 -s -Wall -Wextra -Wno-unused-parameter'
rm -rf "$work"
mkdir -p "$out" "$work"

# The web app goes inside still-server, so it is built first.
node web/build.mjs

zipup() { # folder, archive
  if command -v zip >/dev/null; then (cd "$1" && zip -q -r "$2" .)
  else (cd "$1" && /c/Windows/System32/tar.exe -a -cf "$(cygpath -w "$2")" *) # Windows' tar writes zip, Git's doesn't
  fi
}
server() { # GOOS, GOARCH, output
  (cd server && GOOS=$1 GOARCH=$2 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$version" -o "$3" ./cmd/still-server)
}
tarball() { # name of the system, folder
  COPYFILE_DISABLE=1 tar -czf "$out/still-server-$version-$1.tar.gz" -C "$2" still-server still-worker
}

# Linux: static, so that one build runs on any distribution.
for pair in amd64:x86_64 arm64:aarch64; do
  dir=$work/linux-${pair%:*}
  mkdir -p "$dir"
  server linux "${pair%:*}" "$dir/still-server"
  "$zig" cc -target "${pair#*:}-linux-musl" -static $warn -o "$dir/still-worker" native/worker.c
  tarball "linux-${pair%:*}" "$dir"
done

dir=$work/windows
mkdir -p "$dir"
server windows amd64 "$dir/still-server.exe"
"$zig" cc -target x86_64-windows-gnu $warn -municode -o "$dir/still-worker.exe" native/worker.c -lws2_32 -ladvapi32
rm -f "$dir"/*.pdb
rm -f "$out/still-server-$version-windows-x64.zip"
zipup "$dir" "$out/still-server-$version-windows-x64.zip"

if [ "$(uname -s)" = Darwin ]; then
  dir=$work/darwin
  mkdir -p "$dir"
  server darwin arm64 "$dir/arm64"
  server darwin amd64 "$dir/amd64"
  lipo -create "$dir/arm64" "$dir/amd64" -output "$dir/still-server"
  clang $warn -arch arm64 -arch x86_64 -mmacosx-version-min=13.0 -o "$dir/still-worker" native/worker.c
  tarball darwin-universal "$dir"
else
  echo "note: still-server for macOS was not built. Run this on a Mac for it." >&2
fi

node desktop/build.mjs
mkdir -p "$work/app"
cp build/windows/Still.exe build/windows/still-worker.exe "$work/app/"
rm -f "$out/Still-$version-windows-x64.zip"
zipup "$work/app" "$out/Still-$version-windows-x64.zip"

(cd "$out" && ls Still-* still-server-* | xargs shasum -a 256 | sed 's/ \*/  /' > SHA256SUMS)
rm -rf "$work"
cat "$out/SHA256SUMS"
