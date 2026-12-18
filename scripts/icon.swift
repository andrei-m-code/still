// Renders the app icon: a graphite squircle, a prompt chevron and a resting cursor with its reflection.
// Usage: swift scripts/icon.swift <out.png>

import AppKit

let size: CGFloat = 1024
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png"
let cs = CGColorSpace(name: CGColorSpace.sRGB)!
let ctx = CGContext(data: nil, width: Int(size), height: Int(size), bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!

func rgb(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
  CGColor(srgbRed: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: a)
}

// Apple's grid: 824 px body centred in 1024, continuous-corner radius about 185 px.
let body = CGRect(x: 100, y: 100, width: 824, height: 824)
let shape = CGPath(roundedRect: body, cornerWidth: 186, cornerHeight: 186, transform: nil)

ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 28, color: rgb(0x000000, 0.35))
ctx.addPath(shape)
ctx.setFillColor(rgb(0x1b1e21))
ctx.fillPath()
ctx.restoreGState()

ctx.saveGState()
ctx.addPath(shape)
ctx.clip()
let grad = CGGradient(colorsSpace: cs, colors: [rgb(0x2c3136), rgb(0x16181b)] as CFArray, locations: [0, 1])!
ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: body.maxY), end: CGPoint(x: 0, y: body.minY), options: [])
// a soft light from above
let glow = CGGradient(colorsSpace: cs, colors: [rgb(0xa6bdff, 0.10), rgb(0xa6bdff, 0)] as CFArray, locations: [0, 1])!
ctx.drawRadialGradient(glow, startCenter: CGPoint(x: 512, y: 760), startRadius: 0, endCenter: CGPoint(x: 512, y: 760), endRadius: 520, options: [])
// still-water horizon
ctx.setFillColor(rgb(0x000000, 0.16))
ctx.fill(CGRect(x: body.minX, y: body.minY, width: body.width, height: 336))
ctx.restoreGState()

// inner hairline
ctx.saveGState()
ctx.addPath(CGPath(roundedRect: body.insetBy(dx: 1.5, dy: 1.5), cornerWidth: 184, cornerHeight: 184, transform: nil))
ctx.setStrokeColor(rgb(0xffffff, 0.09))
ctx.setLineWidth(3)
ctx.strokePath()
ctx.restoreGState()

// prompt chevron
ctx.setLineCap(.round)
ctx.setLineJoin(.round)
ctx.setLineWidth(52)
ctx.setStrokeColor(rgb(0xe9ebe8))
ctx.move(to: CGPoint(x: 300, y: 662))
ctx.addLine(to: CGPoint(x: 418, y: 562))
ctx.addLine(to: CGPoint(x: 300, y: 462))
ctx.strokePath()

// resting cursor
let bar = CGRect(x: 486, y: 452, width: 238, height: 52)
ctx.addPath(CGPath(roundedRect: bar, cornerWidth: 26, cornerHeight: 26, transform: nil))
ctx.setFillColor(rgb(0xa6bdff))
ctx.fillPath()

// its reflection on the water
let refl = CGGradient(colorsSpace: cs, colors: [rgb(0xa6bdff, 0.26), rgb(0xa6bdff, 0)] as CFArray, locations: [0, 1])!
ctx.saveGState()
ctx.addPath(CGPath(roundedRect: CGRect(x: 486, y: 380, width: 238, height: 40), cornerWidth: 20, cornerHeight: 20, transform: nil))
ctx.clip()
ctx.drawLinearGradient(refl, start: CGPoint(x: 0, y: 420), end: CGPoint(x: 0, y: 384), options: [])
ctx.restoreGState()

let img = ctx.makeImage()!
let rep = NSBitmapImageRep(cgImage: img)
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
