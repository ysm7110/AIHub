// [webview] Host matching for allowedHosts patterns ("claude.ai", "*.claude.ai").

export function hostMatches(host: string, pattern: string): boolean {
  const h = host.toLowerCase()
  const p = pattern.toLowerCase()
  if (p.startsWith('*.')) {
    const base = p.slice(2)
    return h === base || h.endsWith('.' + base)
  }
  return h === p
}

export function hostAllowed(host: string, patterns: string[] | undefined): boolean {
  return !!patterns?.some((p) => hostMatches(host, p))
}

/** True if url is http(s) and its host is in the allowed list. */
export function urlAllowed(url: string, patterns: string[] | undefined): boolean {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    return hostAllowed(u.hostname, patterns)
  } catch {
    return false
  }
}
