APP      := build/Still.app
CONTENTS := $(APP)/Contents
SWIFT    := $(wildcard native/*.swift)
UI       := $(wildcard ui/src/*.ts) ui/index.html ui/style.css
TARGET   := arm64-apple-macos13.0
# macOS ties permissions to an app's signature. Signed ad hoc, every build is a new app to it and asks for them again,
# so a build is signed with your Apple Development certificate when there is one.
SIGN     ?= $(or $(shell security find-identity -v -p codesigning | awk '/Apple Development/ { print $$2; exit }'),-)

.PHONY: all run check clean install screenshots release go-test

all: $(APP)

build/still-session: native/worker.c
	@mkdir -p build
	clang -O2 -Wall -Wextra -Wno-unused-parameter -mmacosx-version-min=13.0 -o $@ $<

build/Still: $(SWIFT)
	@mkdir -p build
	swiftc -O -swift-version 5 -target $(TARGET) -o $@ $(SWIFT) -framework AppKit -framework WebKit -framework UserNotifications -framework IOKit

build/ui/app.js: $(UI) node_modules/.ok
	@mkdir -p build/ui
	npx esbuild ui/src/main.ts --bundle --minify --format=iife --target=safari16 --charset=utf8 --legal-comments=none --log-level=warning --outfile=$@
	cp ui/index.html ui/style.css node_modules/@xterm/xterm/css/xterm.css build/ui/

node_modules/.ok: package.json
	npm install --no-audit --no-fund
	@touch $@

# The icon is drawn by scripts/icon.swift and ships as a flat AppIcon.icns on the classic grid, which
# current macOS masks natively. `make ACTOOL=$(xcrun --find actool)` (full Xcode) instead compiles the
# Icon Composer document into Assets.car, with Dark, Clear and Tinted variants, for about 1.5 MB more.
ACTOOL ?=

ifneq ($(ACTOOL),)
ICON := build/icon/car/Assets.car build/icon/car/AppIcon.icns

build/icon/car/Assets.car: scripts/icon.swift
	@mkdir -p build/icon/car
	swift scripts/icon.swift build/icon/AppIcon.icon
	@out=$$($(ACTOOL) $(CURDIR)/build/icon/AppIcon.icon --compile $(CURDIR)/build/icon/car --app-icon AppIcon \
	  --platform macosx --minimum-deployment-target 13.0 --output-partial-info-plist $(CURDIR)/build/icon/partial.plist \
	  --output-format human-readable-text 2>&1) || { echo "$$out"; exit 1; }

build/icon/car/AppIcon.icns: build/icon/car/Assets.car
else
ICON := build/icon/AppIcon.icns

build/icon/AppIcon.icns: scripts/icon.swift
	@mkdir -p build/icon/AppIcon.iconset
	swift scripts/icon.swift build/icon/AppIcon.icon build/icon/flat.png
	@for s in 16 32 128 256 512; do \
	  sips -z $$s $$s build/icon/flat.png --out build/icon/AppIcon.iconset/icon_$${s}x$${s}.png >/dev/null; \
	  d=$$((s * 2)); sips -z $$d $$d build/icon/flat.png --out build/icon/AppIcon.iconset/icon_$${s}x$${s}@2x.png >/dev/null; \
	done
	iconutil -c icns build/icon/AppIcon.iconset -o $@
endif

$(APP): build/Still build/still-session build/ui/app.js $(ICON) native/Info.plist $(wildcard native/lproj/*/*)
	rm -rf $(APP)
	mkdir -p $(CONTENTS)/MacOS $(CONTENTS)/Resources
	cp build/Still build/still-session $(CONTENTS)/MacOS/
	cp build/still-session $(CONTENTS)/MacOS/still-worker # TODO: the old names. Sessions that run call it by the one it had
	cp native/Info.plist $(CONTENTS)/
	cp -R build/ui $(CONTENTS)/Resources/ui
	cp -R native/lproj/ $(CONTENTS)/Resources
	cp $(ICON) $(CONTENTS)/Resources/
	sips -s format png -Z 176 $(filter %.icns,$(ICON)) --out $(CONTENTS)/Resources/ui/icon.png >/dev/null
	codesign --force --deep --timestamp=none --sign $(SIGN) $(APP) 2>/dev/null
	@du -sh $(APP) | awk '{print "built " $$2 " (" $$1 ")"}'

check: node_modules/.ok
	npx tsc --noEmit -p .
	npx tsc --noEmit -p mobile/tsconfig.json
	npx tsc --noEmit -p web
	node scripts/check-words.mjs
	node scripts/check-menus.mjs
	node scripts/check-below.mjs
	node scripts/check-ask.mjs
	node scripts/check-connectors.mjs
	node scripts/check-auto.mjs

# Talks to a copy started with STILL_DEBUG=1: `build/still-dbg eval <js>` and `build/still-dbg snap <png>`.
build/still-dbg: scripts/dbg.swift
	@mkdir -p build
	swiftc -O -o $@ $<

# The README screenshots, from demo projects in a hidden copy. See docs/screenshots.md.
screenshots: $(APP) build/still-dbg
	sh scripts/screenshots.sh

# Quits Still, which ends its sessions: they come back when it opens.
run: $(APP)
	-@osascript -e 'tell application id "app.still.desktop" to quit' 2>/dev/null; sleep 0.5
	open $(APP)

install: $(APP)
	-@osascript -e 'tell application id "app.still.desktop" to quit' 2>/dev/null; sleep 0.5
	rm -rf /Applications/Still.app
	cp -R $(APP) /Applications/Still.app
	@echo "installed /Applications/Still.app"

# A universal (Apple silicon and Intel) app for a GitHub release: zipped, in a disk image, with checksums.
# Signed with Still's own certificate (scripts/sign.sh), not with a personal one: not notarized. What it leaves in
# build/release is what is uploaded.
VERSION = $(shell plutil -extract CFBundleShortVersionString raw native/Info.plist)
REL := build/release

release: $(APP)
	rm -rf $(REL)
	mkdir -p $(REL)/dmg
	swiftc -O -swift-version 5 -target x86_64-apple-macos13.0 -o $(REL)/Still-x86_64 $(SWIFT) -framework AppKit -framework WebKit -framework UserNotifications -framework IOKit
	clang -O2 -Wall -Wextra -Wno-unused-parameter -arch arm64 -arch x86_64 -mmacosx-version-min=13.0 -o $(REL)/still-session native/worker.c
	cp -R $(APP) $(REL)/Still.app
	lipo -create build/Still $(REL)/Still-x86_64 -output $(REL)/Still.app/Contents/MacOS/Still
	for f in still-session still-worker; do cp $(REL)/still-session $(REL)/Still.app/Contents/MacOS/$$f; done # TODO: the old names
	sh scripts/sign.sh $(REL)/Still.app
	cd $(REL) && ditto -c -k --keepParent Still.app Still-$(VERSION).zip
	cp -R $(REL)/Still.app $(REL)/dmg/ && ln -s /Applications $(REL)/dmg/Applications
	hdiutil create -quiet -volname Still -srcfolder $(REL)/dmg -format UDZO -ov $(REL)/Still-$(VERSION).dmg
	cd $(REL) && shasum -a 256 Still-$(VERSION).dmg Still-$(VERSION).zip > SHA256SUMS
	rm -rf $(REL)/Still-x86_64 $(REL)/still-session $(REL)/Still.app $(REL)/dmg
	@cd $(REL) && ls -lh Still-$(VERSION).* | awk '{print "release " $$NF " (" $$5 ")"}'

# The Go the Windows app is built from (shared/, desktop/). Needs Go. The tests start real sessions, so they
# need the worker; the app's own run where it is built, on Windows (see desktop/README.md).
go-test: build/still-session
	@test -z "$$(gofmt -l shared desktop)" || (gofmt -l shared desktop && echo "run gofmt -w on these" && exit 1)
	cd shared && go vet ./... && STILL_WORKER=$(CURDIR)/build/still-session go test ./...
	cd desktop && mkdir -p dist && touch dist/.keep && GOOS=windows GOARCH=amd64 go vet ./...

clean:
	rm -rf build
