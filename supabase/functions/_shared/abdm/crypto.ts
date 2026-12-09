// ABDM's encryption for M1 (docs.abdm.gov.in → concepts/encryption).
//
// The Aadhaar number, the mobile number and every OTP go to ABDM encrypted with
// ABDM's own public key: RSA with OAEP padding, SHA-1 as BOTH the digest and the
// MGF1 hash ("RSA/ECB/OAEPWithSHA-1AndMGF1Padding"), sent as standard base64.
// Not SHA-256, not PKCS#1 v1.5. The key comes from the ABHA service's
// GET /abha/api/v3/profile/public/certificate as base64 DER with no PEM armour;
// it may be an X.509 certificate or a bare public key, so both are handled.
//
// Plain WebCrypto only — runs in Deno (the gateway) and in Node (the tests).
// Nothing here logs or returns the plaintext.

const b64ToBytes = (b64: string): Uint8Array => {
  const clean = b64.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '')
  const bin = atob(clean)
  return Uint8Array.from(bin, c => c.charCodeAt(0))
}
const bytesToB64 = (b: Uint8Array): string => {
  let s = ''
  for (const x of b) s += String.fromCharCode(x)
  return btoa(s)
}

/** One DER element: its tag, where its content starts and ends, and where it ends in total. */
function readTlv(buf: Uint8Array, at: number): { tag: number; start: number; end: number } {
  const tag = buf[at]
  let len = buf[at + 1]
  let p = at + 2
  if (len & 0x80) {
    const n = len & 0x7f
    if (n < 1 || n > 4) throw new Error('unsupported DER length')
    len = 0
    for (let i = 0; i < n; i++) len = (len << 8) | buf[p + i]
    p += n
  }
  if (p + len > buf.length) throw new Error('DER element runs past the end')
  return { tag, start: p, end: p + len }
}

/**
 * The SubjectPublicKeyInfo inside an X.509 certificate (DER), as its own DER bytes.
 * Certificate ::= SEQUENCE { tbsCertificate SEQUENCE { [0] version?, serial, sigAlg,
 * issuer, validity, subject, subjectPublicKeyInfo, ... }, ... }
 */
export function spkiFromCertificate(der: Uint8Array): Uint8Array {
  const cert = readTlv(der, 0)
  if (cert.tag !== 0x30) throw new Error('not a certificate')
  const tbs = readTlv(der, cert.start)
  if (tbs.tag !== 0x30) throw new Error('not a certificate')
  const kids: { tag: number; at: number; end: number }[] = []
  for (let p = tbs.start; p < tbs.end;) {
    const t = readTlv(der, p)
    kids.push({ tag: t.tag, at: p, end: t.end })
    p = t.end
  }
  const idx = kids[0]?.tag === 0xa0 ? 6 : 5         // after the optional [0] version: serial, sigAlg, issuer, validity, subject
  const spki = kids[idx]
  if (!spki || spki.tag !== 0x30) throw new Error('public key not found in the certificate')
  return der.slice(spki.at, spki.end)
}

/** Load ABDM's public key from what the certificate endpoint returns. */
export async function importAbdmPublicKey(publicKeyOrCertB64: string): Promise<CryptoKey> {
  const der = b64ToBytes(publicKeyOrCertB64)
  const algo = { name: 'RSA-OAEP', hash: 'SHA-1' }
  try {
    return await crypto.subtle.importKey('spki', der, algo, false, ['encrypt'])
  } catch {
    return await crypto.subtle.importKey('spki', spkiFromCertificate(der), algo, false, ['encrypt'])
  }
}

/** Encrypt one value (Aadhaar, mobile, OTP, ABHA number) for ABDM: base64 of the ciphertext. */
export async function encryptForAbdm(key: CryptoKey, plain: string): Promise<string> {
  const ct = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, new TextEncoder().encode(plain))
  return bytesToB64(new Uint8Array(ct))
}
