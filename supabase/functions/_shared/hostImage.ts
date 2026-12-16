// hostImage — copy a picture that lives on someone else's website into our own public storage, so the post
// renderer (which only loads pictures from our storage, Pexels and sehatsandhi.com) can use it.
//
// WHY: a hospital's logo and photos are often on its own website (SN Eye: www.sneyeshospital.com). The
// renderer refuses any other host, on purpose, because it loads pages in a browser on our server. Instead of
// loosening that, the posts function copies the picture here first, then hands the renderer OUR url.
//
// SAFETY: this is a server-side fetch of an address the business typed, so it is narrow:
//   • https only; no IP-address hosts, no localhost, no private or internal names;
//   • an image only (png, jpeg, webp; never svg), at most 5 MB, 12 seconds;
//   • redirects are followed by hand, at most 3, each one checked the same way;
//   • never throws: a failure returns null and the post is drawn without that picture.

type Storage = { from(bucket: string): { upload(path: string, body: Uint8Array, opts: Record<string, unknown>): Promise<{ error: { message: string } | null }>; getPublicUrl(path: string): { data: { publicUrl: string } } } }
export type DbWithStorage = { storage: Storage }

const OWN = [
  /^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\//,
  /^https:\/\/images\.pexels\.com\//,
  /^https:\/\/www\.sehatsandhi\.com\//,
]
const MAX_BYTES = 5 * 1024 * 1024
const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }

/** True for a host we are willing to fetch from: a real public DNS name, not an address or an internal name. */
export function publicHost(host: string): boolean {
  const h = host.toLowerCase()
  if (!h || h.length > 253) return false
  if (/^[0-9.]+$/.test(h) || h.includes(':') || h.startsWith('[')) return false            // IPv4 or IPv6 literal
  if (!h.includes('.')) return false                                                      // single-label name
  if (/(^|\.)(localhost|local|internal|intranet|lan|home|corp|test|invalid|example)$/.test(h)) return false
  if (/^(metadata|169\.254)/.test(h)) return false
  return /^[a-z0-9.-]+$/.test(h)
}

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function fetchImage(url: string, hops = 0): Promise<{ bytes: Uint8Array; ext: string } | null> {
  let u: URL
  try { u = new URL(url) } catch { return null }
  if (u.protocol !== 'https:' || u.username || u.password || !publicHost(u.hostname)) return null
  if (u.port && u.port !== '443') return null
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 12000)
  try {
    const r = await fetch(u.toString(), { redirect: 'manual', signal: ctl.signal, headers: { accept: 'image/png,image/jpeg,image/webp' } })
    if (r.status >= 300 && r.status < 400) {
      const next = r.headers.get('location')
      if (!next || hops >= 3) return null
      return await fetchImage(new URL(next, u).toString(), hops + 1)
    }
    if (!r.ok) return null
    const type = (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const ext = TYPES[type]
    if (!ext) return null
    const len = Number(r.headers.get('content-length') ?? 0)
    if (len > MAX_BYTES) return null
    const bytes = new Uint8Array(await r.arrayBuffer())
    if (bytes.length === 0 || bytes.length > MAX_BYTES) return null
    return { bytes, ext }
  } catch { return null } finally { clearTimeout(timer) }
}

/** A url the renderer accepts: ours as it is, someone else's copied into `bucket` first. Null when it cannot be used. */
export async function hostImage(db: DbWithStorage, bucket: string, url: string | null | undefined): Promise<string | null> {
  if (!url || typeof url !== 'string') return null
  if (OWN.some((re) => re.test(url))) return url
  const got = await fetchImage(url)
  if (!got) return null
  const path = `ext/${(await sha256(url)).slice(0, 40)}.${got.ext}`
  const { error } = await db.storage.from(bucket).upload(path, got.bytes, { contentType: `image/${got.ext === 'jpg' ? 'jpeg' : got.ext}`, upsert: true })
  if (error) return null
  return db.storage.from(bucket).getPublicUrl(path).data.publicUrl
}
