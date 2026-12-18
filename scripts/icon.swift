// Renders the app icon as an Icon Composer document: a quiet orb over still water.
// Usage: swift scripts/icon.swift <dir>/AppIcon.icon [flat.png]
//
// The document holds full-bleed 1024 pt layers and a manifest. The system masks them to its icon
// shape and adds the edge light, depth and shadow, so none of that is drawn here. With a second
// argument it also writes a flat 1024 px icon on the classic macOS grid, for builds without actool.

import AppKit
import CoreImage
import SwiftUI

let S: CGFloat = 1024
let args = CommandLine.arguments
let doc = URL(fileURLWithPath: args.count > 1 ? args[1] : "AppIcon.icon")
let assets = doc.appendingPathComponent("Assets")
try? FileManager.default.removeItem(at: doc)
try! FileManager.default.createDirectory(at: assets, withIntermediateDirectories: true)

let cs = CGColorSpace(name: CGColorSpace.sRGB)!
let full = CGRect(x: 0, y: 0, width: S, height: S)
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
func blur(_ img: CGImage, _ sigma: CGFloat) -> CGImage {
  let ci = CIImage(cgImage: img).clampedToExtent().applyingGaussianBlur(sigma: sigma).cropped(to: full)
  return CIContext().createCGImage(ci, from: full)!
}
func save(_ img: CGImage, _ url: URL) {
  try! NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:])!.write(to: url)
}
func disc(_ c: CGPoint, _ r: CGFloat) -> CGRect { CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2) }

// Geometry, y up. The orb hangs over the horizon; its reflection sits as far below it.
let horizon: CGFloat = 476
let orbR: CGFloat = 136
let lift: CGFloat = 196
let orb = CGPoint(x: S / 2, y: horizon + lift)
let mirror = CGPoint(x: S / 2, y: horizon - lift)
let orbStops: [(UInt32, CGFloat, CGFloat)] = [(0xfff9ef, 1, 0), (0xffe8c8, 1, 0.5), (0xf9c49c, 1, 1)]  // top to bottom

// MARK: Scene: a dusk sky, the same sky mirrored and dimmed in the water, and the orb's reflection.

let sky: CGImage = {
  let c = canvas()
  c.drawLinearGradient(gradient([(0x0a1230, 1, 0), (0x16245a, 1, 0.36), (0x2e4486, 1, 0.66), (0x6c7cb3, 1, 0.86), (0xc3a6b6, 1, 0.955), (0xf2c4a3, 1, 1)]),
                       start: CGPoint(x: 0, y: S), end: CGPoint(x: 0, y: horizon), options: [])
  c.setBlendMode(.screen)
  c.drawRadialGradient(gradient([(0xffd9b0, 0.30, 0), (0xffd9b0, 0.12, 0.35), (0xffd9b0, 0, 1)]),
                       startCenter: orb, startRadius: orbR, endCenter: orb, endRadius: orbR * 3.2, options: [])
  c.drawRadialGradient(gradient([(0xffe4c4, 0.35, 0), (0xffe4c4, 0, 1)]),
                       startCenter: orb, startRadius: orbR, endCenter: orb, endRadius: orbR * 1.3, options: [])
  return c.makeImage()!
}()

// The orb's reflection: a near-perfect mirror image, warm and dimmer, fading with depth and crossed
// by a couple of faint ripples.
let reflection: CGImage = {
  let c = canvas()
  c.saveGState()
  c.addEllipse(in: disc(mirror, orbR))
  c.clip()
  c.drawLinearGradient(gradient([(0xf9c49d, 1, 0), (0xeda594, 1, 1)]),
                       start: CGPoint(x: 0, y: mirror.y + orbR), end: CGPoint(x: 0, y: mirror.y - orbR), options: [])
  c.restoreGState()
  // Ripples as (depth into the reflection 0…1, horizontal offset, width as a share of the disc, thickness):
  // thin lenses, thicker in the middle, where the light dips.
  c.setBlendMode(.destinationOut)
  c.setFillColor(rgb(0x000000, 0.42))
  for (t, dx, w, h) in [(0.58, -14, 0.78, 3.5), (0.79, 18, 0.9, 5)] as [(CGFloat, CGFloat, CGFloat, CGFloat)] {
    let y = mirror.y + orbR - t * orbR * 2
    let half = orbR * w
    c.fillEllipse(in: CGRect(x: mirror.x + dx - half, y: y - h / 2, width: half * 2, height: h))
  }
  let f = canvas()
  f.draw(blur(c.makeImage()!, 2.4), in: full)
  f.setBlendMode(.destinationIn)
  f.drawLinearGradient(gradient([(0xffffff, 0.88, 0), (0xffffff, 0.62, 0.5), (0xffffff, 0.2, 1)]),
                       start: CGPoint(x: 0, y: mirror.y + orbR), end: CGPoint(x: 0, y: mirror.y - orbR),
                       options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
  return f.makeImage()!
}()

let scene: CGImage = {
  let c = canvas()
  c.saveGState()
  c.clip(to: CGRect(x: 0, y: horizon, width: S, height: S - horizon))
  c.draw(sky, in: full)
  for (x, y, r, a) in [(236.0, 880.0, 4.0, 0.7), (790.0, 912.0, 3.2, 0.55), (860.0, 760.0, 2.6, 0.4)] {
    c.setFillColor(rgb(0xffffff, a))
    c.fillEllipse(in: disc(CGPoint(x: x, y: y), r))
  }
  c.restoreGState()

  // Water: the sky flipped about the horizon, dimmer and cooler, deepening towards the bottom.
  c.saveGState()
  c.clip(to: CGRect(x: 0, y: 0, width: S, height: horizon))
  c.saveGState()
  c.translateBy(x: 0, y: horizon * 2)
  c.scaleBy(x: 1, y: -1)
  c.draw(blur(sky, 3), in: full)
  c.restoreGState()
  c.setBlendMode(.multiply)
  c.drawLinearGradient(gradient([(0x8f97b8, 1, 0), (0x6a74a0, 1, 0.3), (0x3a4270, 1, 1)]),
                       start: CGPoint(x: 0, y: horizon), end: CGPoint(x: 0, y: 0), options: [])
  c.setBlendMode(.normal)
  c.draw(reflection, in: full)
  c.restoreGState()

  // The horizon line, brightest under the orb.
  c.saveGState()
  c.clip(to: CGRect(x: 0, y: horizon - 1.5, width: S, height: 3))
  c.drawLinearGradient(gradient([(0xffe6cc, 0, 0), (0xffe6cc, 0.9, 0.5), (0xffe6cc, 0, 1)]),
                       start: CGPoint(x: 100, y: 0), end: CGPoint(x: S - 100, y: 0), options: [])
  c.restoreGState()
  return c.makeImage()!
}()

// MARK: Orb

let orbImage: CGImage = {
  let c = canvas()
  c.addEllipse(in: disc(orb, orbR))
  c.clip()
  c.drawLinearGradient(gradient(orbStops), start: CGPoint(x: 0, y: orb.y + orbR), end: CGPoint(x: 0, y: orb.y - orbR), options: [])
  return c.makeImage()!
}()

save(scene, assets.appendingPathComponent("scene.png"))
save(orbImage, assets.appendingPathComponent("orb.png"))

// MARK: Manifest. Groups run front to back.

let manifest = """
{
  "fill" : {
    "solid" : "srgb:0.03922,0.07059,0.18824,1.00000"
  },
  "groups" : [
    {
      "layers" : [
        { "glass" : false, "image-name" : "orb.png", "name" : "orb" }
      ],
      "shadow" : { "kind" : "none", "opacity" : 0.5 },
      "translucency" : { "enabled" : false, "value" : 0.5 }
    },
    {
      "layers" : [
        { "glass" : false, "image-name" : "scene.png", "name" : "scene" }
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

// MARK: Flat fallback: the layers masked to the classic 824 pt rounded square, with its shadow.

if args.count > 2 {
  let body = CGRect(x: 100, y: 100, width: 824, height: 824)
  let shape = RoundedRectangle(cornerRadius: 185.4, style: .continuous).path(in: body).cgPath
  let c = canvas()
  c.saveGState()
  c.setShadow(offset: CGSize(width: 0, height: -10), blur: 24, color: rgb(0x000000, 0.3))
  c.addPath(shape)
  c.setFillColor(rgb(0x0a1230))
  c.fillPath()
  c.restoreGState()
  c.addPath(shape)
  c.clip()
  c.draw(scene, in: body)
  c.draw(orbImage, in: body)
  c.addPath(shape)
  c.setLineWidth(3)
  c.setStrokeColor(rgb(0xffffff, 0.14))
  c.strokePath()
  save(c.makeImage()!, URL(fileURLWithPath: args[2]))
}
