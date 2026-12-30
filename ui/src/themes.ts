// Color themes beyond Auto, Light and Dark. Each is a handful of colors; the rest of Still's palette, the
// terminal colors and Claude's theme follow from them. Claude runs in its ANSI theme under these, so it
// draws with the terminal palette below and matches.

import type { ITheme } from '@xterm/xterm'
import { boot, mobile, pc } from './bridge'

export interface Theme {
  id: string; label: string; dark: boolean
  bg: string; raised: string; side: string; text: string; text2: string; text3: string; accent: string
  /** Terminal colors: black, red, green, yellow, blue, magenta, cyan, white, then the bright eight. */
  ansi: string[]
  /** A dark sidebar beside the light work area. */
  sb?: { bg: string; text: string; text2: string; text3: string; accent: string }
}

export const THEMES: Theme[] = [
  { id: 'paper', label: 'Paper', dark: false, bg: '#f6f6f4', raised: '#fcfcfb', side: '#ebebe8', text: '#2e3135', text2: '#676b71', text3: '#8d9197', accent: '#5470b8',
    ansi: ['#2e3135', '#c0504d', '#3f845a', '#9a6a1c', '#4a6fb5', '#8d5bb0', '#2f8086', '#e6e6e3', '#7c8086', '#cf645f', '#529b6e', '#b0812e', '#6488c9', '#a473c3', '#43989e', '#fcfcfb'] },
  { id: 'mist', label: 'Mist', dark: false, bg: '#eef2f6', raised: '#f8fafc', side: '#e0e6ee', text: '#1f2933', text2: '#55606d', text3: '#7d8896', accent: '#2e7891',
    ansi: ['#1f2933', '#bf4540', '#2f8050', '#91650f', '#2f62b3', '#8a4fb0', '#217b8a', '#dce3eb', '#687483', '#d05a54', '#3e9763', '#a97b22', '#4a7bc8', '#a067c3', '#2f93a3', '#fbfcfd'] },
  { id: 'sage', label: 'Sage', dark: false, bg: '#f2f4ef', raised: '#fafbf8', side: '#e3e8de', text: '#28302a', text2: '#5b685e', text3: '#828d84', accent: '#457657',
    ansi: ['#28302a', '#b24e3e', '#3e7a51', '#8f6d1e', '#4a67a5', '#855996', '#317777', '#e2e7dd', '#717d75', '#c66558', '#529266', '#a88534', '#6381bd', '#9d72ae', '#468f8f', '#fbfcfa'] },
  { id: 'harbor', label: 'Harbor', dark: false, bg: '#f7f8fa', raised: '#ffffff', side: '#1e2636', text: '#1f2430', text2: '#5a6170', text3: '#8a909b', accent: '#3b6bd0',
    sb: { bg: '#1e2636', text: '#e4e9f2', text2: '#a6b0c3', text3: '#78839a', accent: '#8fb0ff' },
    ansi: ['#1f2430', '#c0453f', '#2f7f4f', '#93650f', '#3363b8', '#8a4fb0', '#217b8a', '#e3e6ec', '#6a7180', '#d05a54', '#3e9763', '#a97b22', '#4b7cc9', '#a067c3', '#2f93a3', '#ffffff'] },
  { id: 'ink', label: 'Ink', dark: false, bg: '#fafafa', raised: '#ffffff', side: '#25262a', text: '#222326', text2: '#5f6066', text3: '#8e8f95', accent: '#b8502b',
    sb: { bg: '#25262a', text: '#ececee', text2: '#a9aab0', text3: '#7b7c83', accent: '#f0a07a' },
    ansi: ['#222326', '#c0443d', '#3a7f4e', '#94670f', '#3f68b5', '#8b4fae', '#257b86', '#e6e6e8', '#6e6f75', '#d25b53', '#4c9862', '#ab7d22', '#5a82cb', '#a268c2', '#38939e', '#ffffff'] },
  { id: 'blossom', label: 'Blossom', dark: false, bg: '#fbeef2', raised: '#fff8fa', side: '#f3dbe3', text: '#3a2630', text2: '#75596a', text3: '#a08593', accent: '#c2457f',
    ansi: ['#3a2630', '#c23b4b', '#35805a', '#94640f', '#3f68b5', '#a8448f', '#217b8a', '#f0dde4', '#84697a', '#d6525f', '#44986b', '#ab7a20', '#5781cb', '#bf5ca6', '#2f93a3', '#fff8fa'] },
  { id: 'honey', label: 'Honey', dark: false, bg: '#fbf3dc', raised: '#fffaea', side: '#f1e4bf', text: '#33291a', text2: '#6f6046', text3: '#9a8a6c', accent: '#b0680a',
    ansi: ['#33291a', '#bd4636', '#4a7a35', '#8f6200', '#3c66ad', '#8c4fa6', '#23787c', '#efe4c4', '#7d6e53', '#d15c4b', '#5f9347', '#a87a10', '#547fc4', '#a366bb', '#32908f', '#fffaea'] },
  { id: 'midnight', label: 'Midnight', dark: true, bg: '#10151f', raised: '#171d29', side: '#0b0f17', text: '#dfe5f0', text2: '#98a3b8', text3: '#68738a', accent: '#7aa2ff',
    ansi: ['#1f2838', '#f07f86', '#7fcf9b', '#e8c477', '#7aa2ff', '#c39bff', '#6fd0d8', '#c9d1df', '#6f7b93', '#ff9aa0', '#9be3b3', '#f5d595', '#9bbcff', '#d6b6ff', '#8fe3ea', '#f3f6fb'] },
  { id: 'graphite', label: 'Graphite', dark: true, bg: '#1b1b1c', raised: '#232324', side: '#141415', text: '#e6e3de', text2: '#a5a19a', text3: '#75716b', accent: '#f0a85a',
    ansi: ['#2c2c2d', '#ef7b6e', '#a3cf7f', '#f2c25a', '#84a9e8', '#d499d8', '#7cc9c0', '#cfcac2', '#7a766f', '#ff958a', '#bde39c', '#ffd27a', '#a2c0f5', '#e6b3e9', '#9bded6', '#f7f4ef'] },
  { id: 'forest', label: 'Forest', dark: true, bg: '#111a16', raised: '#17221d', side: '#0c1410', text: '#dbe7df', text2: '#98ab9f', text3: '#677a6e', accent: '#7fd1a1',
    ansi: ['#1f2d26', '#ea8a7a', '#8fd49a', '#e3c36f', '#7fb3d8', '#c7a0d8', '#6fcfc0', '#c8d6cd', '#6b7e72', '#f7a496', '#abe6b5', '#f0d590', '#9ccaea', '#dab9e8', '#8fe2d4', '#f1f7f3'] },
  { id: 'plum', label: 'Plum', dark: true, bg: '#1a1520', raised: '#221b29', side: '#130f18', text: '#ece3ef', text2: '#ab9fb2', text3: '#796d81', accent: '#e79bc4',
    ansi: ['#2c2433', '#f28a8a', '#9fd4a6', '#f0c07a', '#9fb3f5', '#e79bc4', '#8fd3dc', '#d8cddd', '#7f7388', '#ffa3a3', '#b9e6bf', '#fbd398', '#b9c8fb', '#f3b6d6', '#abe4eb', '#faf5fb'] },
  { id: 'ember', label: 'Ember', dark: true, bg: '#241214', raised: '#2e191b', side: '#190b0d', text: '#f3e2e0', text2: '#bfa19e', text3: '#8b6f6c', accent: '#ff8a6b',
    ansi: ['#3a2224', '#ff7b72', '#a5d48a', '#f5c46a', '#8fb4f0', '#e39ad6', '#7fd0c8', '#dccac8', '#8d7370', '#ff9d95', '#bfe6a6', '#ffd68a', '#abc8f8', '#efb5e6', '#9fe3dc', '#fdf5f4'] },
  { id: 'lagoon', label: 'Lagoon', dark: true, bg: '#0b2026', raised: '#122a31', side: '#06161b', text: '#dcecef', text2: '#93b1b8', text3: '#628089', accent: '#4fd6d0',
    ansi: ['#173640', '#f48a85', '#86dba0', '#ecc872', '#74b4f2', '#c8a2f0', '#4fd6d0', '#c6d9dd', '#638690', '#ffa39e', '#a3ecb8', '#f8d992', '#98c9fa', '#dbbdf8', '#7de8e2', '#f1f9fa'] },
  { id: 'mocha', label: 'Mocha', dark: true, bg: '#231b14', raised: '#2d241c', side: '#18120d', text: '#efe4d6', text2: '#b6a590', text3: '#847562', accent: '#e3b26a',
    ansi: ['#392e24', '#ee8572', '#a9cc82', '#e3b26a', '#8cb0de', '#d39ecf', '#7fc8b8', '#d9ccba', '#8a7a66', '#fb9f8e', '#c1e09e', '#f1c888', '#a8c6ee', '#e4b8e1', '#9cdccf', '#fbf5ec'] },
  { id: 'cobalt', label: 'Cobalt', dark: true, bg: '#0c1a3d', raised: '#14244d', side: '#07122e', text: '#e2e9fb', text2: '#9fb0db', text3: '#6c7eae', accent: '#ffc857',
    ansi: ['#1b2c5c', '#ff8389', '#84e0a0', '#ffc857', '#7fb2ff', '#d3a4ff', '#6fdcec', '#cdd7f1', '#6f82b5', '#ff9fa4', '#a2eeb9', '#ffd884', '#a3c8ff', '#e2c0ff', '#93e9f5', '#f5f8ff'] },
]

export const themeById = (id: string): Theme | undefined => THEMES.find(t => t.id === id)

const DARK = '(prefers-color-scheme: dark)'
let darkRules: CSSMediaRule[] | undefined

/** Turns the page light or dark for a chosen look. The Mac's app does that for its whole window; elsewhere the
 *  page goes on following the system, so the choice is made in the page's own rules. */
function pickScheme(look: string): void {
  if (!pc && !mobile && !boot.web) return
  const dark = look === 'dark' ? true : look === 'light' ? false : undefined
  darkRules ??= [...document.styleSheets].flatMap(s => [...s.cssRules])
    .filter((r): r is CSSMediaRule => r instanceof CSSMediaRule && r.media.mediaText === DARK)
  for (const r of darkRules) r.media.mediaText = dark === undefined ? DARK : dark ? 'all' : 'not all'
  document.documentElement.style.colorScheme = dark === undefined ? '' : dark ? 'dark' : 'light'
}

/** Colors the page for a theme: a named one by its variables, else light, dark or the system's. Returns
 *  what it turned out to be, for the native window. */
export function paint(id: string): string {
  const t = themeById(id), root = document.documentElement
  const look = t ? (t.dark ? 'dark' : 'light') : id
  pickScheme(look)
  if (t) {
    root.dataset.theme = t.id
    for (const [k, v] of Object.entries(cssVars(t))) root.style.setProperty(k, v)
  } else {
    delete root.dataset.theme
    for (const k of Object.keys(cssVars(THEMES[0]))) root.style.removeProperty(k)
  }
  return look
}

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
const rgba = (hex: string, a: number) => `rgba(${rgb(hex).join(', ')}, ${a})`
const mix = (a: string, b: string, t: number) => '#' + rgb(a).map((x, i) => Math.round(x * (1 - t) + rgb(b)[i] * t).toString(16).padStart(2, '0')).join('')

/** The page's CSS variables for a theme. */
export function cssVars(t: Theme): Record<string, string> {
  const d = t.dark
  return {
    '--bg': t.bg, '--bg-raised': t.raised, '--text': t.text, '--text2': t.text2, '--text3': t.text3,
    '--accent': t.accent, '--accent-soft': rgba(t.accent, d ? .16 : .13),
    '--sep': rgba(t.text, d ? .08 : .085), '--sep-strong': rgba(t.text, d ? .13 : .14),
    '--hover': rgba(t.text, d ? .055 : .045), '--press': rgba(t.text, d ? .085 : .075),
    '--sel': rgba(t.accent, d ? .15 : .11), '--sel-text': d ? mix(t.text, '#ffffff', .5) : t.text, '--sel-key': d ? mix(t.accent, t.bg, .5) : t.accent, '--sel-key-text': '#fff',
    '--warn': t.ansi[3], '--danger': t.ansi[1], '--ok': t.ansi[2],
    '--shadow': d
      ? '0 0 0 .5px rgba(255, 255, 255, .1), 0 12px 36px rgba(0, 0, 0, .5), 0 2px 6px rgba(0, 0, 0, .3)'
      : `0 0 0 .5px ${rgba(t.text, .12)}, 0 10px 32px ${rgba(t.text, .12)}, 0 2px 6px ${rgba(t.text, .05)}`,
    '--card': d ? 'rgba(255, 255, 255, .036)' : 'rgba(255, 255, 255, .62)',
    '--glass': rgba(t.raised, d ? .84 : .86), '--seg-bg': rgba(t.text, .06), '--seg-on': d ? 'rgba(255, 255, 255, .12)' : t.raised,
    '--side': rgba(t.side, d ? .95 : .74),
    '--tk-s': t.ansi[2], '--tk-k': t.ansi[5], '--tk-n': t.ansi[3], '--tk-t': t.ansi[6],
  }
}

const NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']

export function termColors(t: Theme): ITheme {
  const o: Record<string, string> = {
    background: t.bg, foreground: t.text, cursor: t.accent, cursorAccent: t.bg,
    selectionBackground: rgba(t.accent, t.dark ? .3 : .2), selectionInactiveBackground: rgba(t.accent, t.dark ? .15 : .1),
    scrollbarSliderBackground: rgba(t.text, .28), scrollbarSliderHoverBackground: rgba(t.text, .42), scrollbarSliderActiveBackground: rgba(t.text, .52),
  }
  NAMES.forEach((n, i) => { o[n] = t.ansi[i]; o['bright' + n[0].toUpperCase() + n.slice(1)] = t.ansi[i + 8] })
  return o
}

/** The sidebar's own variables, for themes with a dark sidebar: the dark rules applied to its colors. */
export function sidebarVars(t: Theme): Record<string, string> | null {
  if (!t.sb) return null
  const v = cssVars({ ...t, ...t.sb, raised: mix(t.sb.bg, t.sb.text, .07), side: t.sb.bg, dark: true })
  const keep = ['--bg', '--bg-raised', '--text', '--text2', '--text3', '--accent', '--accent-soft', '--sep', '--sep-strong', '--hover', '--press',
    '--sel', '--sel-text', '--sel-key', '--glass', '--seg-bg', '--seg-on', '--shadow']
  return { ...Object.fromEntries(keep.map(k => [k, v[k]])), '--card': 'rgba(255, 255, 255, .045)', '--side': rgba(t.sb.bg, .97), color: t.sb.text }
}

/** The settings preview: sidebar, toolbar and two lines of text. */
export const swatch = (t: Theme) => ({ bg: t.bg, side: t.side, bar: mix(t.bg, t.text, .04), l1: t.accent, l2: mix(t.bg, t.text, .25) })
