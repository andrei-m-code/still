#!/bin/sh
# Writes the demo projects the README screenshots are taken in: a small web shop, a Go API and a Swift
# notes app, each a Git repository committed as "Demo". Usage: sh scripts/demo-projects.sh <dir>
set -eu
D=$1
mkdir -p "$D"
cd "$D"
git_demo() { git -c user.name=Demo -c user.email=demo@example.com "$@"; }

# ---- acme-web
mkdir -p acme-web && cd acme-web
cat > README.md <<'EOF'
# acme-web

The acme storefront.
EOF
cat > index.html <<'EOF'
<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>acme</title></head>
  <body><h1>acme</h1><p>Good things, made slowly.</p></body>
</html>
EOF
cat > package.json <<'EOF'
{
  "name": "acme-web",
  "private": true,
  "type": "module",
  "scripts": { "dev": "vite", "build": "tsc && vite build", "test": "vitest" },
  "dependencies": { "react": "^19.0.0", "react-dom": "^19.0.0" },
  "devDependencies": { "typescript": "^5.6.0", "vite": "^6.0.0", "vitest": "^2.1.0" }
}
EOF
mkdir -p src/components
cat > src/components/Header.tsx <<'EOF'
import { useCart } from '../lib/useCart'

export function Header() {
  const { count } = useCart()
  return (
    <header className="header">
      <a href="/" className="logo">acme</a>
      <nav>
        <a href="/shop">Shop</a>
        <a href="/journal">Journal</a>
        <a href="/about">About</a>
      </nav>
      <button className="cart" onClick={() => window.location.assign('/checkout')}>
        Cart ({count})
      </button>
    </header>
  )
}
EOF
mkdir -p src/lib
cat > src/lib/cart.ts <<'EOF'
export interface CartItem { id: string; name: string; cents: number; qty: number }

export function subtotal(items: CartItem[]): number {
  return items.reduce((sum, i) => sum + i.cents * i.qty, 0)
}

export function shipping(items: CartItem[]): number {
  return subtotal(items) >= 5000 ? 0 : 599
}
EOF
mkdir -p src/lib
cat > src/lib/format.ts <<'EOF'
// Prices are stored in cents. Format them for the shopper's locale.
export function formatPrice(cents: number, currency = 'USD', locale = navigator.language): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(cents / 100)
}

export function formatDiscount(original: number, sale: number): string {
  const pct = Math.round((1 - sale / original) * 100)
  return pct > 0 ? `−${pct}%` : ''
}
EOF
mkdir -p src/pages
cat > src/pages/Checkout.tsx <<'EOF'
import { useState } from 'react'
import { formatPrice } from '../lib/format'
import { shipping, subtotal, type CartItem } from '../lib/cart'

export function Checkout({ items }: { items: CartItem[] }) {
  const [paying, setPaying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const total = subtotal(items) + shipping(items)

  async function pay() {
    setPaying(true)
    const res = await fetch('/api/orders', { method: 'POST', body: JSON.stringify({ items }) })
    if (!res.ok) setError('Payment failed')
    setPaying(false)
  }

  return (
    <main className="checkout">
      <h1>Checkout</h1>
      <ul>
        {items.map(i => <li key={i.id}>{i.qty} × {i.name} <span>{formatPrice(i.cents * i.qty)}</span></li>)}
      </ul>
      <p className="total">Total {formatPrice(total)}</p>
      {error && <p className="error">{error}</p>}
      <button disabled={paying} onClick={pay}>{paying ? 'Paying…' : 'Pay now'}</button>
    </main>
  )
}
EOF
git init -q -b main && git_demo add -A && GIT_AUTHOR_DATE=2026-12-15T10:00:00 GIT_COMMITTER_DATE=2026-12-15T10:00:00 git_demo commit -q -m "Initial commit"
echo 'export const FREE_SHIPPING_CENTS = 5000' > src/lib/constants.ts
git_demo add -A && git_demo commit -q -m "Add free shipping threshold"
printf '\n// TODO: retry once on network errors\n' >> src/pages/Checkout.tsx
cd ..

# ---- orbit-api
mkdir -p orbit-api && cd orbit-api
cat > go.mod <<'EOF'
module example.com/orbit-api

go 1.23
EOF
mkdir -p internal/limit
cat > internal/limit/limit.go <<'EOF'
package limit

import (
	"net/http"
	"sync"
	"time"
)

// PerClient allows n requests per minute for each remote address.
func PerClient(next http.Handler, n int) http.Handler {
	var mu sync.Mutex
	seen := map[string][]time.Time{}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		now := time.Now()
		recent := seen[r.RemoteAddr][:0]
		for _, t := range seen[r.RemoteAddr] {
			if now.Sub(t) < time.Minute {
				recent = append(recent, t)
			}
		}
		seen[r.RemoteAddr] = append(recent, now)
		over := len(recent) >= n
		mu.Unlock()
		if over {
			http.Error(w, "slow down", http.StatusTooManyRequests)
			return
		}
		next.ServeHTTP(w, r)
	})
}
EOF
cat > main.go <<'EOF'
package main

import (
	"log"
	"net/http"

	"example.com/orbit-api/internal/limit"
)

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/launches", listLaunches)
	mux.HandleFunc("POST /v1/launches", createLaunch)
	log.Println("orbit-api listening on :8080")
	log.Fatal(http.ListenAndServe(":8080", limit.PerClient(mux, 60)))
}
EOF
git init -q -b main && git_demo add -A && GIT_AUTHOR_DATE=2026-12-15T10:00:00 GIT_COMMITTER_DATE=2026-12-15T10:00:00 git_demo commit -q -m "Initial commit"
cd ..

# ---- pixel-notes
mkdir -p pixel-notes && cd pixel-notes
cat > Package.swift <<'EOF'
// swift-tools-version: 6.0
import PackageDescription

let package = Package(name: "PixelNotes", platforms: [.macOS(.v14)], targets: [.executableTarget(name: "PixelNotes")])
EOF
mkdir -p Sources/PixelNotes
cat > Sources/PixelNotes/Sync.swift <<'EOF'
import Foundation

struct Note: Codable, Identifiable { let id: UUID; var text: String; var edited: Date }

/// Merges notes from two devices. The newer edit wins.
func merge(_ local: [Note], _ remote: [Note]) -> [Note] {
  var byID = Dictionary(uniqueKeysWithValues: local.map { ($0.id, $0) })
  for note in remote where (byID[note.id]?.edited ?? .distantPast) < note.edited { byID[note.id] = note }
  return byID.values.sorted { $0.edited > $1.edited }
}
EOF
git init -q -b main && git_demo add -A && GIT_AUTHOR_DATE=2026-12-15T10:00:00 GIT_COMMITTER_DATE=2026-12-15T10:00:00 git_demo commit -q -m "Initial commit"
cd ..
