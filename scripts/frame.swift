// Frames a page snapshot as a macOS window for the README: the sidebar material under the page,
// rounded corners, traffic lights, a hairline border and a soft shadow on a rounded gradient card.
//
//   swift scripts/frame.swift <snapshot.png> <out.png> <sidebar #hex> <dark 0|1> <top #hex> <bottom #hex>
//
// The snapshot is the page at 2x, transparent where the native sidebar material shows through.
import AppKit

let a = CommandLine.arguments
func color(_ s: String) -> NSColor {
  let v = Int(s.dropFirst(), radix: 16)!
  return NSColor(srgbRed: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
}
func canvas(_ w: Int, _ h: Int) -> NSBitmapImageRep {
  NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                   isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
}

let shot = NSBitmapImageRep(data: try! Data(contentsOf: URL(fileURLWithPath: a[1])))!
let material = color(a[3]), dark = a[4] == "1"
let sw = CGFloat(shot.pixelsWide), sh = CGFloat(shot.pixelsHigh)
let pad: CGFloat = 150, cardRadius: CGFloat = 44, winRadius: CGFloat = 26
let W = sw + pad * 2, H = sh + pad * 2
let rep = canvas(Int(W), Int(H))

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSGradient(starting: color(a[6]), ending: color(a[5]))!
  .draw(in: NSBezierPath(roundedRect: NSRect(x: 0, y: 0, width: W, height: H), xRadius: cardRadius, yRadius: cardRadius), angle: 90)

let win = NSRect(x: pad, y: pad, width: sw, height: sh)
let outline = NSBezierPath(roundedRect: win, xRadius: winRadius, yRadius: winRadius)
NSGraphicsContext.saveGraphicsState()
let shadow = NSShadow()
shadow.shadowColor = NSColor(white: 0, alpha: dark ? 0.55 : 0.28)
shadow.shadowBlurRadius = 90
shadow.shadowOffset = NSSize(width: 0, height: -36)
shadow.set()
material.setFill(); outline.fill()
NSGraphicsContext.restoreGraphicsState()

NSGraphicsContext.saveGraphicsState()
outline.addClip()
material.setFill(); win.fill()
shot.draw(in: win, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: false, hints: nil)
NSGraphicsContext.restoreGraphicsState()

// Traffic lights: 12 pt across, 20 pt apart, centred 20 pt from the top-left corner.
for (i, c) in ["#ff5f57", "#febc2e", "#28c840"].enumerated() {
  let cx = pad + 40 + CGFloat(i) * 40, cy = pad + sh - 40
  let dot = NSBezierPath(ovalIn: NSRect(x: cx - 12, y: cy - 12, width: 24, height: 24))
  color(c).setFill(); dot.fill()
  NSColor(white: 0, alpha: 0.18).setStroke(); dot.lineWidth = 1; dot.stroke()
}
(dark ? NSColor(white: 1, alpha: 0.14) : NSColor(white: 0, alpha: 0.16)).setStroke()
let border = NSBezierPath(roundedRect: win.insetBy(dx: 0.5, dy: 0.5), xRadius: winRadius, yRadius: winRadius)
border.lineWidth = 1.5
border.stroke()
NSGraphicsContext.restoreGraphicsState()

// 1800 px wide: sharp on Retina at README width, about 1 MB.
let outW = 1800, outH = Int((CGFloat(outW) * H / W).rounded())
let small = canvas(outW, outH)
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: small)
NSGraphicsContext.current!.imageInterpolation = .high
rep.draw(in: NSRect(x: 0, y: 0, width: outW, height: outH), from: .zero, operation: .copy, fraction: 1, respectFlipped: false, hints: nil)
NSGraphicsContext.restoreGraphicsState()
try! small.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: a[2]))
