// Renders the app icon: a stone arch on dark slate, held up by a lit keystone.
// Usage: swift scripts/icon.swift <dir>/AppIcon.icon [flat.png]
//
// The Icon Composer document holds full-bleed 1024 pt layers and a manifest; the system masks them to its
// icon shape and adds the edge light, depth and shadow. With a second argument it also writes a flat
// 1024 px icon on the classic macOS grid, for builds without actool.

import AppKit
import SwiftUI

let S: CGFloat = 1024
let args = CommandLine.arguments
let doc = URL(fileURLWithPath: args.count > 1 ? args[1] : "AppIcon.icon")
let assets = doc.appendingPathComponent("Assets")
try? FileManager.default.removeItem(at: doc)
try! FileManager.default.createDirectory(at: assets, withIntermediateDirectories: true)

let cs = CGColorSpace(name: CGColorSpace.sRGB)!
let full = CGRect(x: 0, y: 0, width: S, height: S)
let body = CGRect(x: 100, y: 100, width: 824, height: 824)  // the classic grid's rounded square
let C = CGPoint(x: S / 2, y: S / 2)

func rgb(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
  CGColor(srgbRed: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: a)
}
func gradient(_ stops: [(UInt32, CGFloat, CGFloat)]) -> CGGradient {
  CGGradient(colorsSpace: cs, colors: stops.map { rgb($0.0, $0.1) } as CFArray, locations: stops.map { $0.2 })!
}
func canvas() -> CGContext {
  CGContext(data: nil, width: Int(S), height: Int(S), bitsPerComponent: 8, bytesPerRow: 0, space: cs,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
}
func save(_ img: CGImage, _ url: URL) {
  try! NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:])!.write(to: url)
}
/// Fills `path` with a vertical gradient running from `top` to `bottom`.
func vfill(_ c: CGContext, _ stops: [(UInt32, CGFloat, CGFloat)], top: CGFloat, bottom: CGFloat, path: CGPath? = nil) {
  c.saveGState()
  if let path { c.addPath(path); c.clip() }
  c.drawLinearGradient(gradient(stops), start: CGPoint(x: 0, y: top), end: CGPoint(x: 0, y: bottom),
                       options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
  c.restoreGState()
}

// MARK: Geometry, in the classic grid (y up). Arch and piers sit centered in the tile.

let ri: CGFloat = 138, ro: CGFloat = 278      // the arch's inner and outer radius
let pierH: CGFloat = 168                       // piers below the springline
let gapW: CGFloat = 22                         // mortar joints
let keyAngle: CGFloat = 30 * .pi / 180         // the keystone's angular width
let perSide = 3                                // stones on each side of the keystone
let spring = C.y - (ro + pierH) / 2 + pierH    // the springline
let O = CGPoint(x: C.x, y: spring)

func sector(_ a0: CGFloat, _ a1: CGFloat, _ r0: CGFloat, _ r1: CGFloat) -> CGPath {
  let p = CGMutablePath()
  p.addArc(center: O, radius: r1, startAngle: a0, endAngle: a1, clockwise: false)
  p.addArc(center: O, radius: r0, startAngle: a1, endAngle: a0, clockwise: true)
  p.closeSubpath()
  return p
}

// Stones: two piers and the stones of each side. The keystone stands proud of the arch at both ends.
let side = (CGFloat.pi - keyAngle) / CGFloat(perSide * 2)
let stones = CGMutablePath()
stones.addRect(CGRect(x: C.x - ro, y: spring - pierH, width: ro - ri, height: pierH))
stones.addRect(CGRect(x: C.x + ri, y: spring - pierH, width: ro - ri, height: pierH))
for i in 0..<perSide {
  stones.addPath(sector(CGFloat(i) * side, CGFloat(i + 1) * side, ri, ro))
  stones.addPath(sector(.pi - CGFloat(i + 1) * side, .pi - CGFloat(i) * side, ri, ro))
}
let key = sector(.pi / 2 - keyAngle / 2, .pi / 2 + keyAngle / 2, ri - 18, ro + 40)

// MARK: Layers

let back: CGImage = {
  let c = canvas()
  vfill(c, [(0x2a2f3a, 1, 0), (0x181b22, 1, 0.55), (0x0e1014, 1, 1)], top: body.maxY, bottom: body.minY)
  return c.makeImage()!
}()

// The arch with its joints cut, a soft shadow below, and the keystone glowing at the top.
let arch: CGImage = {
  let a = canvas()
  vfill(a, [(0xf4efe6, 1, 0), (0xd9d1c3, 1, 1)], top: spring + ro, bottom: spring - pierH, path: stones)
  a.saveGState()
  a.setBlendMode(.clear)
  a.setLineWidth(gapW)
  for i in 1...perSide {
    for t in [CGFloat(i) * side, .pi - CGFloat(i) * side] {
      a.move(to: CGPoint(x: O.x + cos(t) * (ri - 60), y: O.y + sin(t) * (ri - 60)))
      a.addLine(to: CGPoint(x: O.x + cos(t) * (ro + 60), y: O.y + sin(t) * (ro + 60)))
    }
  }
  a.move(to: CGPoint(x: C.x - ro - 20, y: spring))
  a.addLine(to: CGPoint(x: C.x + ro + 20, y: spring))
  a.strokePath()
  a.addPath(key.copy(strokingWithWidth: gapW * 2, lineCap: .butt, lineJoin: .miter, miterLimit: 10))
  a.fillPath()
  a.restoreGState()
  a.saveGState()
  a.setShadow(offset: .zero, blur: 60, color: rgb(0xff5b3a, 0.55))
  a.addPath(key)
  a.setFillColor(rgb(0xff5b3a, 0.55))
  a.fillPath()
  a.restoreGState()
  vfill(a, [(0xff9a5a, 1, 0), (0xff5b3a, 1, 1)], top: spring + ro + 40, bottom: spring + ri - 18, path: key)

  let c = canvas()
  c.setShadow(offset: CGSize(width: 0, height: -14), blur: 30, color: rgb(0x000000, 0.45))
  c.draw(a.makeImage()!, in: full)
  return c.makeImage()!
}()

// MARK: Icon Composer document: the classic grid's square stretched to full bleed.

func bleed(_ img: CGImage) -> CGImage {
  let c = canvas()
  let k = S / body.width
  c.translateBy(x: C.x, y: C.y)
  c.scaleBy(x: k, y: k)
  c.translateBy(x: -C.x, y: -C.y)
  c.draw(img, in: full)
  return c.makeImage()!
}
save(bleed(back), assets.appendingPathComponent("back.png"))
save(bleed(arch), assets.appendingPathComponent("arch.png"))

let manifest = """
{
  "fill" : {
    "solid" : "srgb:0.07843,0.09020,0.11765,1.00000"
  },
  "groups" : [
    {
      "layers" : [
        { "glass" : false, "image-name" : "arch.png", "name" : "arch" }
      ],
      "shadow" : { "kind" : "none", "opacity" : 0.5 },
      "translucency" : { "enabled" : false, "value" : 0.5 }
    },
    {
      "layers" : [
        { "glass" : false, "image-name" : "back.png", "name" : "back" }
      ],
      "shadow" : { "kind" : "none", "opacity" : 0.5 },
      "translucency" : { "enabled" : false, "value" : 0.5 }
    }
  ],
  "supported-platforms" : {
    "squares" : [ "macOS" ]
  }
}
"""
try! manifest.write(to: doc.appendingPathComponent("icon.json"), atomically: true, encoding: .utf8)

// MARK: Flat fallback: the tile on the classic grid, with a drop shadow like stock icons and a faint edge.

if args.count > 2 {
  let shape = RoundedRectangle(cornerRadius: 185.4, style: .continuous).path(in: body).cgPath
  let c = canvas()
  c.saveGState()
  c.setShadow(offset: CGSize(width: 0, height: -10), blur: 24, color: rgb(0x000000, 0.3))
  c.addPath(shape)
  c.setFillColor(rgb(0x14171e))
  c.fillPath()
  c.restoreGState()
  c.addPath(shape)
  c.clip()
  c.draw(back, in: full)
  c.draw(arch, in: full)
  c.addPath(shape)
  c.setLineWidth(4)
  c.setStrokeColor(rgb(0xffffff, 0.12))
  c.strokePath()
  save(c.makeImage()!, URL(fileURLWithPath: args[2]))
}
