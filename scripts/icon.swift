// Renders the app icon: a block cursor cut into an S, lit amber on dark ink.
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

// MARK: Geometry, in the classic grid (y up): a block cursor with two slits cut into it, so it is also an S.

let W: CGFloat = 336, H: CGFloat = 504
let g: CGFloat = 60                       // slit height
let b = (H - 2 * g) / 3                   // bar height
let s: CGFloat = 116                      // stem width: where the slits stop
let box = CGRect(x: C.x - W / 2, y: C.y - H / 2, width: W, height: H)

/// A rectangle with its own radius per corner: top-left, top-right, bottom-right, bottom-left.
func corners(_ r: CGRect, _ tl: CGFloat, _ tr: CGFloat, _ br: CGFloat, _ bl: CGFloat) -> CGPath {
  let p = CGMutablePath()
  p.move(to: CGPoint(x: r.minX + tl, y: r.maxY))
  p.addArc(tangent1End: CGPoint(x: r.maxX, y: r.maxY), tangent2End: CGPoint(x: r.maxX, y: r.minY), radius: tr)
  p.addArc(tangent1End: CGPoint(x: r.maxX, y: r.minY), tangent2End: CGPoint(x: r.minX, y: r.minY), radius: br)
  p.addArc(tangent1End: CGPoint(x: r.minX, y: r.minY), tangent2End: CGPoint(x: r.minX, y: r.maxY), radius: bl)
  p.addArc(tangent1End: CGPoint(x: r.minX, y: r.maxY), tangent2End: CGPoint(x: r.maxX, y: r.maxY), radius: tl)
  p.closeSubpath()
  return p
}
func rounded(_ r: CGRect, _ radius: CGFloat) -> CGPath {
  RoundedRectangle(cornerRadius: radius, style: .continuous).path(in: r).cgPath
}

let upper = CGRect(x: box.minX + s, y: box.maxY - b - g, width: W, height: g)       // open to the right
let lower = CGRect(x: box.minX - g, y: box.minY + b, width: W - s + g, height: g)    // open to the left
let slits = CGMutablePath()
slits.addPath(rounded(upper, g / 2))
slits.addPath(rounded(lower, g / 2))
let letter = corners(box, 150, 34, 150, 34).subtracting(slits)

// MARK: Layers

// Dark ink with a faint violet glow from the top.
let back: CGImage = {
  let c = canvas()
  vfill(c, [(0x262038, 1, 0), (0x15121f, 1, 0.55), (0x0b0a10, 1, 1)], top: body.maxY, bottom: body.minY)
  c.drawRadialGradient(gradient([(0x4a3a6e, 0.5, 0), (0x4a3a6e, 0, 1)]),
                       startCenter: CGPoint(x: C.x, y: 1000), startRadius: 0,
                       endCenter: CGPoint(x: C.x, y: 1000), endRadius: 640, options: [])
  return c.makeImage()!
}()

// The cursor S, lit amber to coral, with a warm halo.
let cursor: CGImage = {
  let c = canvas()
  c.saveGState()
  c.setShadow(offset: .zero, blur: 80, color: rgb(0xff8a3d, 0.5))
  c.addPath(letter)
  c.setFillColor(rgb(0xff8a3d, 0.5))
  c.fillPath()
  c.restoreGState()
  vfill(c, [(0xffc46b, 1, 0), (0xff8a3d, 1, 0.55), (0xff5f45, 1, 1)], top: box.maxY, bottom: box.minY, path: letter)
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
save(bleed(cursor), assets.appendingPathComponent("cursor.png"))

let manifest = """
{
  "fill" : {
    "solid" : "srgb:0.05490,0.05098,0.08627,1.00000"
  },
  "groups" : [
    {
      "layers" : [
        { "glass" : false, "image-name" : "cursor.png", "name" : "cursor" }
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
  c.setFillColor(rgb(0x0e0d16))
  c.fillPath()
  c.restoreGState()
  c.addPath(shape)
  c.clip()
  c.draw(back, in: full)
  c.draw(cursor, in: full)
  c.addPath(shape)
  c.setLineWidth(4)
  c.setStrokeColor(rgb(0xffffff, 0.12))
  c.strokePath()
  save(c.makeImage()!, URL(fileURLWithPath: args[2]))
}
