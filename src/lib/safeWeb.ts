// Small guards for text that clinics and doctors type and the public site then renders.

/** JSON for a <script type="application/ld+json"> block. JSON.stringify leaves "<" alone, so a bio
 *  containing "</script><script>…" would break out of the block (stored XSS). Escape it. */
export const jsonLd = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

/** A link a clinic typed (Instagram, Google page…). Only http(s) is allowed: React does not block
 *  javascript: URLs, so a hostile value would run in a visitor's browser. Anything else becomes undefined. */
export const safeUrl = (u: string | null | undefined): string | undefined => {
  if (!u) return undefined
  try {
    const p = new URL(u.trim())
    return p.protocol === 'https:' || p.protocol === 'http:' ? p.toString() : undefined
  } catch { return undefined }
}
