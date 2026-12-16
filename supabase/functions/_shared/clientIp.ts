// The caller's address for rate limits. x-forwarded-for's FIRST entry is whatever the client wrote,
// so a limit keyed on it is bypassed by sending a fresh fake value each time (audit F-10). The
// platform's own header is trusted first; failing that, the LAST entry (appended by the nearest proxy).
export function clientIp(req: Request): string {
  const h = (k: string) => (req.headers.get(k) ?? '').trim()
  const cf = h('cf-connecting-ip'); if (cf) return cf.slice(0, 100)
  const real = h('x-real-ip'); if (real) return real.slice(0, 100)
  const parts = h('x-forwarded-for').split(',').map(x => x.trim()).filter(Boolean)
  return (parts[parts.length - 1] ?? '').slice(0, 100)
}
