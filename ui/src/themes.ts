// Color themes beyond Auto, Light and Dark. Each is a handful of colors; the rest of Still's palette, the
// terminal colors and Claude's theme follow from them. Claude runs in its ANSI theme under these, so it
// draws with the terminal palette below and matches.

import type { ITheme } from '@xterm/xterm'

export interface Theme {
  id: string; label: string; dark: boolean
  bg: string; raised: string; side: string; text: string; text2: string; text3: string; accent: string
  /** Terminal colors: black, red, green, yellow, blue, magenta, cyan, white, then the bright eight. */
  ansi: string[]
}

export const THEMES: Theme[] = [
  { id: 'paper', label: 'Paper', dark: false, bg: '#f6f6f4', raised: '#fcfcfb', side: '#ebebe8', text: '#2e3135', text2: '#676b71', text3: '#8d9197', accent: '#5470b8',
    ansi: ['#2e3135', '#c0504d', '#3f845a', '#9a6a1c', '#4a6fb5', '#8d5bb0', '#2f8086', '#e6e6e3', '#7c8086', '#cf645f', '#529b6e', '#b0812e', '#6488c9', '#a473c3', '#43989e', '#fcfcfb'] },
  { id: 'mist', label: 'Mist', dark: false, bg: '#eef2f6', raised: '#f8fafc', side: '#e0e6ee', text: '#1f2933', text2: '#55606d', text3: '#7d8896', accent: '#2e7891',
    ansi: ['#1f2933', '#bf4540', '#2f8050', '#91650f', '#2f62b3', '#8a4fb0', '#217b8a', '#dce3eb', '#687483', '#d05a54', '#3e9763', '#a97b22', '#4a7bc8', '#a067c3', '#2f93a3', '#fbfcfd'] },
  { id: 'rose', label: 'Rose', dark: false, bg: '#faf4f4', raised: '#fffbfb', side: '#f1e4e5', text: '#3a2c30', text2: '#725f68', text3: '#98868d', accent: '#b0527a',
    ansi: ['#3a2c30', '#bd4545', '#4a8259', '#99651f', '#4f6cb0', '#a84e88', '#357d7c', '#efe3e4', '#86737a', '#cf5d5d', '#5c996b', '#b17c32', '#6884c6', '#bf68a0', '#4a9594', '#fffbfb'] },
  { id: 'sage', label: 'Sage', dark: false, bg: '#f2f4ef', raised: '#fafbf8', side: '#e3e8de', text: '#28302a', text2: '#5b685e', text3: '#828d84', accent: '#457657',
    ansi: ['#28302a', '#b24e3e', '#3e7a51', '#8f6d1e', '#4a67a5', '#855996', '#317777', '#e2e7dd', '#717d75', '#c66558', '#529266', '#a88534', '#6381bd', '#9d72ae', '#468f8f', '#fbfcfa'] },
  { id: 'lilac', label: 'Lilac', dark: false, bg: '#f5f3f9', raised: '#fcfbfe', side: '#e8e4f1', text: '#2d2a3a', text2: '#615c76', text3: '#8a85a0', accent: '#6857b6',
    ansi: ['#2d2a3a', '#be4958', '#3e835f', '#97681e', '#4f65bf', '#8a4fb7', '#2f7b8a', '#e7e3f0', '#7b7690', '#d2616d', '#539d76', '#b08232', '#697fd3', '#a36bcc', '#4595a4', '#fdfcff'] },
  { id: 'midnight', label: 'Midnight', dark: true, bg: '#10151f', raised: '#171d29', side: '#0b0f17', text: '#dfe5f0', text2: '#98a3b8', text3: '#68738a', accent: '#7aa2ff',
    ansi: ['#1f2838', '#f07f86', '#7fcf9b', '#e8c477', '#7aa2ff', '#c39bff', '#6fd0d8', '#c9d1df', '#6f7b93', '#ff9aa0', '#9be3b3', '#f5d595', '#9bbcff', '#d6b6ff', '#8fe3ea', '#f3f6fb'] },
  { id: 'graphite', label: 'Graphite', dark: true, bg: '#1b1b1c', raised: '#232324', side: '#141415', text: '#e6e3de', text2: '#a5a19a', text3: '#75716b', accent: '#f0a85a',
    ansi: ['#2c2c2d', '#ef7b6e', '#a3cf7f', '#f2c25a', '#84a9e8', '#d499d8', '#7cc9c0', '#cfcac2', '#7a766f', '#ff958a', '#bde39c', '#ffd27a', '#a2c0f5', '#e6b3e9', '#9bded6', '#f7f4ef'] },
  { id: 'forest', label: 'Forest', dark: true, bg: '#111a16', raised: '#17221d', side: '#0c1410', text: '#dbe7df', text2: '#98ab9f', text3: '#677a6e', accent: '#7fd1a1',
    ansi: ['#1f2d26', '#ea8a7a', '#8fd49a', '#e3c36f', '#7fb3d8', '#c7a0d8', '#6fcfc0', '#c8d6cd', '#6b7e72', '#f7a496', '#abe6b5', '#f0d590', '#9ccaea', '#dab9e8', '#8fe2d4', '#f1f7f3'] },
  { id: 'plum', label: 'Plum', dark: true, bg: '#1a1520', raised: '#221b29', side: '#130f18', text: '#ece3ef', text2: '#ab9fb2', text3: '#796d81', accent: '#e79bc4',
    ansi: ['#2c2433', '#f28a8a', '#9fd4a6', '#f0c07a', '#9fb3f5', '#e79bc4', '#8fd3dc', '#d8cddd', '#7f7388', '#ffa3a3', '#b9e6bf', '#fbd398', '#b9c8fb', '#f3b6d6', '#abe4eb', '#faf5fb'] },
]

export const themeById = (id: string): Theme | undefined => THEMES.find(t => t.id === id)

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
    '--sel': rgba(t.accent, d ? .14 : .1), '--sel-key': d ? mix(t.accent, t.bg, .5) : t.accent, '--sel-key-text': '#fff',
    '--warn': t.ansi[3], '--danger': t.ansi[1], '--ok': t.ansi[2],
    '--shadow': d
      ? '0 0 0 .5px rgba(255, 255, 255, .1), 0 12px 36px rgba(0, 0, 0, .5), 0 2px 6px rgba(0, 0, 0, .3)'
      : `0 0 0 .5px ${rgba(t.text, .12)}, 0 10px 32px ${rgba(t.text, .12)}, 0 2px 6px ${rgba(t.text, .05)}`,
    '--glass': rgba(t.raised, d ? .84 : .86), '--seg-bg': rgba(t.text, .06), '--seg-on': d ? 'rgba(255, 255, 255, .12)' : t.raised,
    '--side': rgba(t.side, d ? .82 : .74),
    '--tk-s': t.ansi[2], '--tk-k': t.ansi[5], '--tk-n': t.ansi[3], '--tk-t': t.ansi[6], '--tk-r': t.ansi[1],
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

/** The settings preview: sidebar, toolbar and two lines of text. */
export const swatch = (t: Theme) => ({ bg: t.bg, side: t.side, bar: mix(t.bg, t.text, .04), l1: t.accent, l2: mix(t.bg, t.text, .25) })
