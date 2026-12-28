// [custom] Theme application: sets CSS variables on <html>. Dark = values from styles.css (no overrides).
import type { SettingsSnapshot } from '../../shared/ipc'

export type ThemeSetting = SettingsSnapshot['theme']

export const THEME_FIELDS: { key: string; label: string }[] = [
  { key: '--bg', label: '배경' },
  { key: '--bg-elev', label: '상단·패널 배경' },
  { key: '--bg-hover', label: '마우스 올림' },
  { key: '--border', label: '테두리' },
  { key: '--text', label: '글자' },
  { key: '--text-dim', label: '흐린 글자' },
  { key: '--accent', label: '강조색' },
  { key: '--danger', label: '경고색' }
]

export const DARK_VARS: Record<string, string> = {
  '--bg': '#111218',
  '--bg-elev': '#1a1c26',
  '--bg-hover': '#272a39',
  '--border': '#2b2d3a',
  '--text': '#eeeef4',
  '--text-dim': '#9a9db3',
  '--accent': '#7c6cf2',
  '--accent-weak': 'rgba(124, 108, 242, 0.18)',
  '--danger': '#f87171'
}

export const LIGHT_VARS: Record<string, string> = {
  '--bg': '#ffffff',
  '--bg-elev': '#f5f6fa',
  '--bg-hover': '#eaecf4',
  '--border': '#dfe1ea',
  '--text': '#171923',
  '--text-dim': '#5e6378',
  '--accent': '#6353e8',
  '--accent-weak': 'rgba(99, 83, 232, 0.12)',
  '--danger': '#cf2a35'
}

/** accent-weak is derived from the accent color so users edit only one value. */
export function withDerived(vars: Record<string, string>): Record<string, string> {
  const m = /^#([0-9a-f]{6})$/i.exec(vars['--accent'] ?? '')
  if (!m) return vars
  const n = parseInt(m[1], 16)
  return { ...vars, '--accent-weak': `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, 0.18)` }
}

function isDarkColor(hex: string): boolean {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return true
  const n = parseInt(m[1], 16)
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 140
}

export function applyTheme(theme: ThemeSetting): void {
  const root = document.documentElement
  let vars: Record<string, string> = {}
  let dark = true
  if (theme.mode === 'light') {
    vars = LIGHT_VARS
    dark = false
  } else if (theme.mode === 'custom') {
    vars = withDerived({ ...DARK_VARS, ...theme.vars })
    dark = isDarkColor(vars['--bg'])
  }
  for (const k of Object.keys(DARK_VARS)) {
    if (vars[k]) root.style.setProperty(k, vars[k])
    else root.style.removeProperty(k)
  }
  root.style.setProperty('color-scheme', dark ? 'dark' : 'light')
  root.dataset.theme = dark ? 'dark' : 'light'
}
