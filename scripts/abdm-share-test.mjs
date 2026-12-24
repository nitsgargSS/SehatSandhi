// Scan & Share: parsing, reply shape and the callback's signature check, all offline.
//   node scripts/abdm-share-test.mjs
import { parseShare, buildOnShare, verifyJwt, shareAddress } from '../supabase/functions/_shared/abdm/share.ts'
import { webcrypto as crypto } from 'node:crypto'
let bad = 0
const ok = (n, c) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${n}`); if (!c) bad++ }
const good = { intent: 'PROFILE_SHARE', metaData: { hipId: 'in2710000123', context: 'OPD1', hprId: null, latitude: '29.1', longitude: '77.3' },
  profile: { patient: { abhaNumber: '91-1234-5678-9012', abhaAddress: 'Ravi.K@sbx', name: 'Ravi Kumar', gender: 'M', dayOfBirth: '4', monthOfBirth: '7', yearOfBirth: '1990', address: { line: 'x', district: 'y', state: 'z', pincode: '135003' }, phoneNumber: '9876543210' } } }
let s = parseShare(good)
ok('share: read and normalised (HIP id upper, address lower, number as 14 digits)', s && s.hipId === 'IN2710000123' && s.abhaAddress === 'ravi.k@sbx' && s.abhaNumber === '91123456789012' && s.counter === 'OPD1' && s.year === '1990')
ok('share: ABHA number optional', parseShare({ ...good, profile: { patient: { ...good.profile.patient, abhaNumber: null } } })?.abhaNumber === null)
ok('share: wrong intent rejected', parseShare({ ...good, intent: 'OTHER' }) === null)
ok('share: missing ABHA address rejected', parseShare({ ...good, profile: { patient: { name: 'x' } } }) === null)
ok('share: a counter id of the facility-id kind of length >20 rejected', parseShare({ ...good, metaData: { ...good.metaData, context: 'A'.repeat(21) } }) === null)
const okR = buildOnShare('rid-1', s, 7)
ok('on-share expiry is 60 minutes, in seconds (NHA 701)', buildOnShare('r', s, 1).acknowledgement.profile.expiry === '3600')
ok('on-share success: acknowledgement only, with token and context', okR.acknowledgement.status === 'SUCCESS' && okR.acknowledgement.profile.tokenNumber === '7' && okR.acknowledgement.profile.context === 'OPD1' && !okR.error && okR.response.requestId === 'rid-1')
const errR = buildOnShare('rid-2', null, null, { code: 'X', message: 'no' })
ok('on-share failure: error only', errR.error.code === 'X' && !errR.acknowledgement && errR.response.requestId === 'rid-2')

// signature check with a throwaway key
const b64u = (b) => Buffer.from(b).toString('base64url')
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' }
const sign = async (claims, head = { alg: 'RS256', kid: 'k1' }, key = pair.privateKey) => {
  const a = `${b64u(JSON.stringify(head))}.${b64u(JSON.stringify(claims))}`
  return `${a}.${b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(a)))}`
}
const now = Date.now()
ok('jwt: a valid token passes', (await verifyJwt(await sign({ exp: now / 1000 + 600 }), [jwk], now)).ok)
ok('jwt: expired fails', !(await verifyJwt(await sign({ exp: now / 1000 - 3600 }), [jwk], now)).ok)
const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
ok('jwt: signed by another key fails', !(await verifyJwt(await sign({ exp: now / 1000 + 600 }, undefined, other.privateKey), [jwk], now)).ok)
ok('jwt: alg none / HS256 fails', !(await verifyJwt(await sign({ exp: now / 1000 + 600 }, { alg: 'none', kid: 'k1' }), [jwk], now)).ok)
ok('jwt: tampered payload fails', !(await verifyJwt((await sign({ exp: now / 1000 + 600 })).replace(/^([^.]+)\.[^.]+/, (m, h) => `${h}.${b64u(JSON.stringify({ exp: now / 1000 + 99999 }))}`), [jwk], now)).ok)
ok('jwt: garbage fails', !(await verifyJwt('abc', [jwk], now)).ok && !(await verifyJwt('', [jwk], now)).ok)
ok('jwt: audience "account" accepted', (await verifyJwt(await sign({ exp: now / 1000 + 600, aud: 'account' }), [jwk], now, 'account')).ok)
ok('jwt: a token for another audience is refused', !(await verifyJwt(await sign({ exp: now / 1000 + 600, aud: 'someone-else' }), [jwk], now, 'account')).ok)
ok('jwt: audience may be a list', (await verifyJwt(await sign({ exp: now / 1000 + 600, aud: ['x', 'account'] }), [jwk], now, 'account')).ok)
ok('share: the address is kept from an object or a plain line, and nothing from nothing', shareAddress({ line: '2 Lane', district: 'YNR', state: 'HR', pincode: '135001' }).pinCode === '135001' && shareAddress('2 Lane').address === '2 Lane' && shareAddress(undefined) === null)
console.log(bad ? `\n${bad} FAILED` : '\nAll good.'); process.exit(bad ? 1 : 0)
