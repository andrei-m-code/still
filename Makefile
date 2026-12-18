APP      := build/Still.app
CONTENTS := $(APP)/Contents
SWIFT    := $(wildcard native/*.swift)
UI       := $(wildcard ui/src/*.ts) ui/index.html ui/style.css
TARGET   := arm64-apple-macos13.0

.PHONY: all run check clean install

all: $(APP)

build/still-worker: native/worker.c
	@mkdir -p build
	clang -O2 -Wall -Wextra -Wno-unused-parameter -mmacosx-version-min=13.0 -o $@ $<

build/Still: $(SWIFT)
	@mkdir -p build
	swiftc -O -swift-version 5 -target $(TARGET) -o $@ $(SWIFT) -framework AppKit -framework WebKit -framework UserNotifications

build/ui/app.js: $(UI) node_modules/.ok
	@mkdir -p build/ui
	npx esbuild ui/src/main.ts --bundle --minify --format=iife --target=safari16 --legal-comments=none --log-level=warning --outfile=$@
	cp ui/index.html ui/style.css node_modules/@xterm/xterm/css/xterm.css build/ui/

node_modules/.ok: package.json
	npm install --no-audit --no-fund
	@touch $@

build/AppIcon.icns: scripts/icon.swift
	@mkdir -p build/AppIcon.iconset
	swift scripts/icon.swift build/icon-1024.png
	@for s in 16 32 128 256 512; do \
	  sips -z $$s $$s build/icon-1024.png --out build/AppIcon.iconset/icon_$${s}x$${s}.png >/dev/null; \
	  d=$$((s * 2)); sips -z $$d $$d build/icon-1024.png --out build/AppIcon.iconset/icon_$${s}x$${s}@2x.png >/dev/null; \
	done
	iconutil -c icns build/AppIcon.iconset -o $@

$(APP): build/Still build/still-worker build/ui/app.js build/AppIcon.icns native/Info.plist
	rm -rf $(APP)
	mkdir -p $(CONTENTS)/MacOS $(CONTENTS)/Resources
	cp build/Still build/still-worker $(CONTENTS)/MacOS/
	cp native/Info.plist $(CONTENTS)/
	cp -R build/ui $(CONTENTS)/Resources/ui
	cp build/AppIcon.icns $(CONTENTS)/Resources/
	codesign --force --deep --sign - $(APP) 2>/dev/null
	@du -sh $(APP) | awk '{print "built " $$2 " (" $$1 ")"}'

check: node_modules/.ok
	npx tsc --noEmit -p .

# Quits only the interface. Sessions keep running in their workers.
run: $(APP)
	-@osascript -e 'tell application id "app.still.desktop" to quit' 2>/dev/null; sleep 0.5
	open $(APP)

install: $(APP)
	-@osascript -e 'tell application id "app.still.desktop" to quit' 2>/dev/null; sleep 0.5
	rm -rf /Applications/Still.app
	cp -R $(APP) /Applications/Still.app
	@echo "installed /Applications/Still.app"

clean:
	rm -rf build
