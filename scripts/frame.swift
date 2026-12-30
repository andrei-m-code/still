// Draws the README's pictures from raw snapshots: each on the same dark card, with a glow in the icon's colors.
//
//   swift scripts/frame.swift <folder of snapshots> <folder for the pictures>
//
// The snapshots are the page at 2x (scripts/screenshots.sh), transparent where the native sidebar material shows
// through, and the phone's page at 3x (scripts/phone.mjs). A picture whose snapshot isn't there is left out.
import AppKit

let raw = CommandLine.arguments[1], out = CommandLine.arguments[2]

func color(_ s: String, _ alpha: CGFloat = 1) -> NSColor {
  let v = Int(s.dropFirst(), radix: 16)!
  return NSColor(srgbRed: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: alpha)
}
func load(_ name: String) -> NSBitmapImageRep? {
  (try? Data(contentsOf: URL(fileURLWithPath: "\(raw)/\(name).png"))).flatMap { NSBitmapImageRep(data: $0) }
}
func saved(_ body: () -> Void) {
  NSGraphicsContext.saveGraphicsState(); body(); NSGraphicsContext.restoreGraphicsState()
}
func round(_ r: NSRect, _ radius: CGFloat) -> NSBezierPath { NSBezierPath(roundedRect: r, xRadius: radius, yRadius: radius) }

/// A picture of `w` by `h`: the card and its glow, and on it what `draw` puts there. Its origin is at the bottom left.
func picture(_ name: String, _ w: CGFloat, _ h: CGFloat, radius: CGFloat, _ draw: () -> Void) {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(w), pixelsHigh: Int(h), bitsPerSample: 8, samplesPerPixel: 4,
                             hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  saved {
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current!.imageInterpolation = .high
    let card = NSRect(x: 0, y: 0, width: w, height: h)
    round(card, radius).addClip()
    NSGradient(starting: color("#0c0d16"), ending: color("#191527"))!.draw(in: card, angle: 60)
    for (x, y, size, c, a) in [(0.88, 1.0, 0.75, "#ff6a2b", 0.55), (0.62, 1.12, 0.6, "#ff3d6e", 0.30), (0.05, 0.0, 0.7, "#4a57ff", 0.34)] as [(CGFloat, CGFloat, CGFloat, String, CGFloat)] {
      let at = NSPoint(x: w * x, y: h * y)
      NSGradient(colorsAndLocations: (color(c, a), 0), (color(c, a * 0.35), 0.45), (color(c, 0), 1))!
        .draw(fromCenter: at, radius: 0, toCenter: at, radius: w * size, options: [])
    }
    draw()
    color("#ffffff", 0.10).setStroke()
    let edge = round(card.insetBy(dx: 1, dy: 1), radius); edge.lineWidth = 2; edge.stroke()
  }
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(out)/\(name).png"))
}

func shadow(_ path: NSBezierPath, _ fill: NSColor, _ blur: CGFloat) {
  saved {
    let s = NSShadow()
    s.shadowColor = NSColor(white: 0, alpha: 0.6); s.shadowBlurRadius = blur; s.shadowOffset = NSSize(width: 0, height: -blur * 0.35)
    s.set(); fill.setFill(); path.fill()
  }
}

/// A snapshot as a macOS window in `frame`: the sidebar's material under it, traffic lights, a hairline around it.
func window(_ shot: NSBitmapImageRep, _ frame: NSRect, side: String) {
  let k = frame.width / CGFloat(shot.pixelsWide), shape = round(frame, 26 * k)
  shadow(shape, color(side), 90 * k)
  saved {
    shape.addClip()
    color(side).setFill(); frame.fill()
    shot.draw(in: frame, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: false, hints: nil)
  }
  // 12 pt across, 20 pt apart, centered 22 pt from the top.
  for (i, c) in ["#ff5f57", "#febc2e", "#28c840"].enumerated() {
    let at = NSPoint(x: frame.minX + (44 + CGFloat(i) * 40) * k, y: frame.maxY - 44 * k)
    color(c).setFill(); NSBezierPath(ovalIn: NSRect(x: at.x - 12 * k, y: at.y - 12 * k, width: 24 * k, height: 24 * k)).fill()
  }
  color("#ffffff", 0.16).setStroke()
  let line = round(frame.insetBy(dx: 0.5, dy: 0.5), 26 * k); line.lineWidth = 1.5; line.stroke()
}

let midnight = "#141823"

/// Part of a window, close enough to read: the snapshot's pixel `at` (from its top left) comes to the card's top left
/// corner, and `scale` says how large it is drawn. Negative numbers leave room before the window's edge.
func closeUp(_ name: String, _ snapshot: String, at: NSPoint, scale: CGFloat) {
  guard let shot = load(snapshot) else { return }
  let w: CGFloat = 1200, h: CGFloat = 760
  picture(name, w, h, radius: 28) {
    let sw = CGFloat(shot.pixelsWide) * scale, sh = CGFloat(shot.pixelsHigh) * scale
    window(shot, NSRect(x: -at.x * scale, y: h + at.y * scale - sh, width: sw, height: sh), side: midnight)
  }
}

if let shot = load("hero") {
  let w: CGFloat = 2000, pad: CGFloat = 96, sw = w - pad * 2, sh = (sw * CGFloat(shot.pixelsHigh) / CGFloat(shot.pixelsWide)).rounded()
  picture("hero", w, sh + pad * 2, radius: 40) { window(shot, NSRect(x: pad, y: pad, width: sw, height: sh), side: midnight) }
}

/// Parts of a snapshot as panels of their own on one card: the snapshot's pixel `at` (from its top left) comes to the top
/// left corner of `frame`, whose origin is at the card's top left. What reaches past the card is cut off.
func panels(_ name: String, _ snapshot: String, scale: CGFloat, _ parts: [(at: NSPoint, frame: NSRect)]) {
  guard let shot = load(snapshot) else { return }
  let h: CGFloat = 760
  picture(name, 1200, h, radius: 28) {
    for p in parts {
      let frame = NSRect(x: p.frame.minX, y: h - p.frame.maxY, width: p.frame.width, height: p.frame.height), shape = round(frame, 24)
      shadow(shape, color(midnight), 70)
      saved {
        shape.addClip()
        color(midnight).setFill(); frame.fill()
        let sw = CGFloat(shot.pixelsWide) * scale, sh = CGFloat(shot.pixelsHigh) * scale
        shot.draw(in: NSRect(x: frame.minX - p.at.x * scale, y: frame.maxY + p.at.y * scale - sh, width: sw, height: sh),
                  from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: false, hints: nil)
      }
      color("#ffffff", 0.16).setStroke()
      let line = round(frame.insetBy(dx: 1, dy: 1), 24); line.lineWidth = 2; line.stroke()
    }
  }
}

panels("needs-you", "asks", scale: 0.68, [(NSPoint(x: 906, y: 790), NSRect(x: 84, y: 84, width: 1032, height: 800))])
panels("subagents", "agents", scale: 0.68, [(NSPoint(x: 910, y: 258), NSRect(x: 84, y: 84, width: 1032, height: 800))])
panels("conversation", "both", scale: 0.78, [
  (NSPoint(x: 528, y: 962), NSRect(x: 64, y: 150, width: 700, height: 800)),
  (NSPoint(x: 1668, y: 86), NSRect(x: 600, y: 76, width: 700, height: 560)),
])
closeUp("git", "git", at: NSPoint(x: -110, y: -110), scale: 0.74)
closeUp("limits", "usage", at: NSPoint(x: -400, y: 770), scale: 0.84)

/// A phone with `shot` on its screen, `width` wide, its top left corner at `x` and `y` from the card's.
func phone(_ shot: NSBitmapImageRep, x: CGFloat, y: CGFloat, width sw: CGFloat, card h: CGFloat) {
  let sh = sw * CGFloat(shot.pixelsHigh) / CGFloat(shot.pixelsWide), bar: CGFloat = 40, foot: CGFloat = 26, rim: CGFloat = 12
  let body = NSRect(x: x - rim, y: h - y - sh - bar - foot - rim, width: sw + rim * 2, height: sh + bar + foot + rim * 2)
  shadow(round(body, 66), color("#05060a"), 60)
  color("#ffffff", 0.22).setStroke()
  let line = round(body.insetBy(dx: 1, dy: 1), 66); line.lineWidth = 2; line.stroke()
  saved {
    round(body.insetBy(dx: rim, dy: rim), 54).addClip()
    color("#10151f").setFill(); body.fill()
    shot.draw(in: NSRect(x: x, y: body.minY + rim + foot, width: sw, height: sh), from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: false, hints: nil)
  }
  color("#05060a").setFill(); round(NSRect(x: x + sw / 2 - 62, y: h - y - 36, width: 124, height: 26), 13).fill()
  color("#ffffff", 0.5).setFill(); round(NSRect(x: x + sw / 2 - 75, y: body.minY + rim + 10, width: 150, height: 5), 2.5).fill()
}

// The list from its top on the left, a question down to its last answer on the right.
if let list = load("phone-home"), let question = load("phone-dark") {
  picture("anywhere", 1200, 760, radius: 28) {
    phone(list, x: 116, y: 76, width: 450, card: 760)
    phone(question, x: 634, y: -280, width: 450, card: 760)
  }
}

// One window, cut into a slanted strip of each theme.
let themes = [("paper", "#e4e4e2"), ("honey", "#ecdfb8"), ("blossom", "#eed4dd"), ("harbor", "#1e2636"), ("lagoon", "#0a1c22"), ("cobalt", "#0a1636"), ("plum", "#17121d"), ("ember", "#1f0f11")]
let strips = themes.compactMap { t in load("t-" + t.0).map { ($0, t.1) } }
if strips.count == themes.count {
  let w: CGFloat = 2000, pad: CGFloat = 96, sw = w - pad * 2, sh = (sw * CGFloat(strips[0].0.pixelsHigh) / CGFloat(strips[0].0.pixelsWide)).rounded(), h: CGFloat = 900
  picture("themes", w, h, radius: 40) {
    let frame = NSRect(x: pad, y: h - pad - sh, width: sw, height: sh), step = sw / CGFloat(strips.count), lean: CGFloat = 110
    window(strips[0].0, frame, side: strips[0].1)
    for (i, s) in strips.enumerated().dropFirst() {
      let x = frame.minX + step * CGFloat(i)
      saved {
        round(frame, 26 * sw / CGFloat(s.0.pixelsWide)).addClip()
        let cut = NSBezierPath()
        cut.move(to: NSPoint(x: x + lean, y: frame.maxY)); cut.line(to: NSPoint(x: frame.maxX + lean, y: frame.maxY))
        cut.line(to: NSPoint(x: frame.maxX + lean, y: frame.minY)); cut.line(to: NSPoint(x: x - lean, y: frame.minY)); cut.close()
        cut.addClip()
        color(s.1).setFill(); frame.fill()
        s.0.draw(in: frame, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: false, hints: nil)
      }
    }
  }
}
