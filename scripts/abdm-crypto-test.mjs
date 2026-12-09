// Proves the ABDM encryption helper interoperates with a standard RSA-OAEP / SHA-1 / MGF1-SHA-1 decryptor
// (what ABDM's Java side does), for a bare public key AND for an X.509 certificate.
//   node scripts/abdm-crypto-test.mjs
import { generateKeyPairSync, privateDecrypt, constants } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importAbdmPublicKey, encryptForAbdm } from '../supabase/functions/_shared/abdm/crypto.ts'

let bad = 0
const ok = (name, cond) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) bad++ }
const decrypt = (priv, b64) => privateDecrypt({ key: priv, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, Buffer.from(b64, 'base64')).toString()

// 1) a bare SubjectPublicKeyInfo
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const spkiB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const k1 = await importAbdmPublicKey(spkiB64)
ok('bare public key: Aadhaar-length value round-trips', decrypt(privateKey, await encryptForAbdm(k1, '999999990019')) === '999999990019')
ok('bare public key: OTP round-trips', decrypt(privateKey, await encryptForAbdm(k1, '123456')) === '123456')
ok('bare public key: ABHA number keeps its dashes', decrypt(privateKey, await encryptForAbdm(k1, '91-1234-5678-9015')) === '91-1234-5678-9015')
ok('two encryptions of the same value differ (OAEP is randomised)', (await encryptForAbdm(k1, '123456')) !== (await encryptForAbdm(k1, '123456')))

// 2) an X.509 certificate, as base64 DER with no PEM armour
const dir = mkdtempSync(join(tmpdir(), 'abdm-'))
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-subj', '/CN=abdm-test', '-days', '2'], { stdio: 'ignore' })
const certDer = execFileSync('openssl', ['x509', '-in', join(dir, 'c.pem'), '-outform', 'DER'])
const k2 = await importAbdmPublicKey(certDer.toString('base64'))
const certKey = readFileSync(join(dir, 'k.pem'), 'utf8')
ok('X.509 certificate: value round-trips', decrypt(certKey, await encryptForAbdm(k2, '9876543210')) === '9876543210')
ok('the key is RSA-OAEP with SHA-1', k2.algorithm.name === 'RSA-OAEP' && k2.algorithm.hash.name === 'SHA-1')
let refused = false
try { await importAbdmPublicKey('bm90IGEga2V5') } catch { refused = true }
ok('garbage is refused', refused)
console.log(bad ? `\n${bad} FAILED` : '\nAll good.')
process.exit(bad ? 1 : 0)
