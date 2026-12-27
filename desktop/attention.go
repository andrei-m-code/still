// The picture of the badge: the number in white on red, as large as a taskbar overlay is.
package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"strconv"
)

// glyphs are 3 by 5, row by row, the left pixel the high bit.
var glyphs = map[rune][5]byte{
	'0': {7, 5, 5, 5, 7}, '1': {2, 6, 2, 2, 7}, '2': {7, 1, 7, 4, 7}, '3': {7, 1, 7, 1, 7}, '4': {5, 5, 7, 1, 1},
	'5': {7, 4, 7, 1, 7}, '6': {7, 4, 7, 5, 7}, '7': {7, 1, 1, 1, 1}, '8': {7, 5, 7, 5, 7}, '9': {7, 5, 7, 1, 7},
	'+': {0, 2, 7, 2, 0},
}

// badgeImage draws a disc with one digit, or a rounded square with "9+" once there are more.
func badgeImage(n, size int) *image.NRGBA {
	size = max(size, 16)
	label, round := strconv.Itoa(n), float64(size)/2
	if n > 9 {
		label, round = "9+", float64(size)/4
	}
	img := image.NewNRGBA(image.Rect(0, 0, size, size))
	// Each pixel is covered as much as its 4 by 4 samples are inside, which smooths the edge.
	clamp := func(v float64) float64 { return min(max(v, round), float64(size)-round) }
	for y := range size {
		for x := range size {
			inside := 0
			for s := range 16 {
				px, py := float64(x)+(float64(s%4)+0.5)/4, float64(y)+(float64(s/4)+0.5)/4
				dx, dy := px-clamp(px), py-clamp(py)
				if dx*dx+dy*dy <= round*round {
					inside++
				}
			}
			if inside > 0 {
				img.SetNRGBA(x, y, color.NRGBA{255, 59, 48, uint8(inside * 255 / 16)})
			}
		}
	}
	scale := max(size*2/16, 1)
	gap := max(scale/2, 1)
	width := len(label)*3*scale + (len(label)-1)*gap
	x0, y0 := (size-width)/2, (size-5*scale)/2
	for _, r := range label {
		for row, bits := range glyphs[r] {
			for col := range 3 {
				if bits&(4>>col) == 0 {
					continue
				}
				for dy := range scale {
					for dx := range scale {
						img.SetNRGBA(x0+col*scale+dx, y0+row*scale+dy, color.NRGBA{255, 255, 255, 255})
					}
				}
			}
		}
		x0 += 3*scale + gap
	}
	return img
}

func badgePNG(n, size int) []byte {
	var b bytes.Buffer
	png.Encode(&b, badgeImage(n, size))
	return b.Bytes()
}
