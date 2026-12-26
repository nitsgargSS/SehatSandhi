// Tests the ABHA creation steps against a FAKE ABDM (no network, no real Aadhaar number).
//   node scripts/abdm-abha-test.mjs
import { isAadhaar, isOtp, isMobile, isAddressName, formatAbhaNumber, requestAadhaarOtp, enrolByAadhaar, suggestAddresses, claimAddress, getCard, searchAddress, updateMobileSendOtp, updateMobileVerify, createMobileSendOtp, createMobileVerify, normaliseAddress, verifyPath, isAddressMode, loginRequestOtp, loginVerify, verifyScope, findAbhaByMobile, findAbhaSendOtp, getProfile, isAbhaNumber, usesAadhaar } from '../supabase/functions/_shared/abdm/abha.ts'
let bad = 0
const ok = (name, cond) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) bad++ }
const SEEN = []   // every outgoing request, to prove nothing sensitive goes out in the clear
const mk = (handler) => ({ encrypt: async (p) => `ENC(${p.length}:${Buffer.from(p).toString('base64')})`, call: async (path, init = {}) => { SEEN.push({ path, init }); return handler(path, init) } })
const AADHAAR = '999999990019', OTP = '123456'

// validation
ok('Aadhaar: 12 digits only', isAadhaar(AADHAAR) && !isAadhaar('99999999001') && !isAadhaar('9999999900190') && !isAadhaar('99999999001A') && !isAadhaar('9999 9999 0019'))
ok('OTP: 6 digits only', isOtp(OTP) && !isOtp('12345') && !isOtp('1234567') && !isOtp('12345a'))
ok('mobile: 10 digits, first digit 1-9', isMobile('9876543210') && !isMobile('0876543210') && !isMobile('987654321'))
ok('ABHA address rules (8-18, one dot, one underscore, not at the ends)', isAddressName('ravi.kumar7') && isAddressName('ravi_kumar7') && !isAddressName('ravi') && !isAddressName('.ravikumar7') && !isAddressName('ravikumar7_') && !isAddressName('ra.vi.kumar7') && !isAddressName('ravi kumar77') && !isAddressName('a'.repeat(19)))
ok('ABHA number is shown with dashes', formatAbhaNumber('91123456789015') === '91-1234-5678-9015')

// step 1
let d = mk(() => ({ status: 200, body: { txnId: 'T1', message: 'OTP sent to Aadhaar registered mobile number ending with ******3210' } }))
let r = await requestAadhaarOtp(d, AADHAAR)
ok('OTP request: returns the transaction id', r.ok && r.txnId === 'T1')
const sent = SEEN.at(-1)
ok('OTP request: right path and scope', sent.path === '/abha/api/v3/enrollment/request/otp' && sent.init.body.scope[0] === 'abha-enrol' && sent.init.body.loginHint === 'aadhaar' && sent.init.body.otpSystem === 'aadhaar')
ok('OTP request: the Aadhaar number is never sent in the clear', !JSON.stringify(sent).includes(AADHAAR) && sent.init.body.loginId.startsWith('ENC('))
ok('OTP request: a bad Aadhaar number is refused before any call', (await requestAadhaarOtp(d, '123')).ok === false && SEEN.at(-1) === sent)
d = mk(() => ({ status: 400, body: { error: { code: 'ABDM-1', message: 'Invalid Aadhaar' } } }))
r = await requestAadhaarOtp(d, AADHAAR)
ok('OTP request: ABDM\'s own message comes back, without the number', !r.ok && r.error === 'Invalid Aadhaar' && !JSON.stringify(r).includes(AADHAAR))

// step 2
const profile = { firstName: 'Test', middleName: '', lastName: 'Patient', dob: '01-01-1990', gender: 'M', mobile: '9876543210', ABHANumber: '91-1234-5678-9015', phrAddress: ['test.patient@sbx'], stateName: 'HARYANA', districtName: 'YAMUNANAGAR', photo: 'BASE64PHOTO' }
d = mk(() => ({ status: 200, body: { txnId: 'T2', isNew: true, tokens: { token: 'USERTOKEN', expiresIn: 1800 }, ABHAProfile: profile } }))
let e = await enrolByAadhaar(d, { txnId: 'T1', otp: OTP, mobile: '9876543210' })
ok('enrol: profile summarised', e.ok && e.profile.name === 'Test Patient' && e.profile.abhaNumber === '91-1234-5678-9015' && e.isNew === true)
ok('enrol: the user token is returned for the gateway only', e.xToken === 'USERTOKEN')
ok('enrol: photo kept for the screen (VRFY), no token inside the profile', e.profile.photo === 'BASE64PHOTO' && !JSON.stringify(e.profile).includes('USERTOKEN'))
const enrolReq = SEEN.at(-1)
ok('enrol: right path, consent code and version', enrolReq.path === '/abha/api/v3/enrollment/enrol/byAadhaar' && enrolReq.init.body.consent.code === 'abha-enrollment' && enrolReq.init.body.consent.version === '1.4')
ok('enrol: the OTP is never sent in the clear', !JSON.stringify(enrolReq).includes(`"${OTP}"`) && enrolReq.init.body.authData.otp.otpValue.startsWith('ENC('))
ok('enrol: a missing mobile is refused before any call', (await enrolByAadhaar(d, { txnId: 'T1', otp: OTP })).ok === false)
ok('enrol: a short OTP is refused before any call', (await enrolByAadhaar(d, { txnId: 'T1', otp: '12' })).ok === false)
// existing ABHA
d = mk(() => ({ status: 200, body: { txnId: 'T2', isNew: false, tokens: { token: 'X' }, ABHAProfile: profile } }))
e = await enrolByAadhaar(d, { txnId: 'T1', otp: OTP, mobile: '9876543210' })
ok('enrol: an Aadhaar that already has an ABHA is reported as not new', e.ok && e.isNew === false)
// wrong OTP
d = mk(() => ({ status: 422, body: { error: { code: 'ABDM-1', message: 'Invalid OTP value' } } }))
e = await enrolByAadhaar(d, { txnId: 'T1', otp: OTP, mobile: '9876543210' })
ok('enrol: a wrong OTP shows ABDM\'s message', !e.ok && e.status === 422 && e.error === 'Invalid OTP value')
// mobile encrypted first, plain if refused
let calls = 0
d = mk((path, init) => { calls++; return calls === 1 ? { status: 400, body: { message: 'Invalid Mobile Number' } } : { status: 200, body: { txnId: 'T2', isNew: true, tokens: { token: 'X' }, ABHAProfile: profile } } })
e = await enrolByAadhaar(d, { txnId: 'T1', otp: OTP, mobile: '9876543210' })
ok('enrol: the mobile goes encrypted; if ABDM refuses it, once more plain', e.ok && calls === 2 && SEEN.at(-2).init.body.authData.otp.mobile.startsWith('ENC(') && SEEN.at(-1).init.body.authData.otp.mobile === '9876543210')

// step 3 and 4
d = mk(() => ({ status: 200, body: { txnId: 'T2', abhaAddressList: ['test.patient90', 'testpatient.90', 'test_patient90'] } }))
const s = await suggestAddresses(d, 'T2')
ok('suggestions: a list, with the transaction id as a header', s.ok && s.addresses.length === 3 && SEEN.at(-1).init.headers.TRANSACTION_ID === 'T2' && SEEN.at(-1).init.method === 'GET')
d = mk(() => ({ status: 200, body: { txnId: 'T2', healthIdNumber: '91123456789015', preferredAbhaAddress: 'test.patient90@sbx' } }))
const c = await claimAddress(d, { txnId: 'T2', name: 'Test.Patient90@sbx' })
ok('claim: the address goes without its ending, lower-case, as the default', c.ok && SEEN.at(-1).init.body.abhaAddress === 'test.patient90' && SEEN.at(-1).init.body.preferred === 1 && c.address === 'test.patient90@sbx' && c.abhaNumber === '91-1234-5678-9015')
ok('claim: an invalid address is refused before any call', (await claimAddress(d, { txnId: 'T2', name: 'ab' })).ok === false)
d = mk(() => ({ status: 409, body: { message: 'ABHA address already exists.' } }))
ok('claim: "already exists" comes back as ABDM\'s message', (await claimAddress(d, { txnId: 'T2', name: 'test.patient90' })).error === 'ABHA address already exists.')

// ── verifying an existing ABHA ──
d = mk(() => ({ status: 200, body: { txnId: 'L1', message: 'OTP sent to ABHA-linked mobile ending with ******3210' } }))
let l = await loginRequestOtp(d, { mode: 'abha-number-mobile', value: '91123456789015' })
let q = SEEN.at(-1)
ok('login: ABHA number + ABHA-mobile OTP uses mobile-verify / abha-number / abdm, number sent with dashes, encrypted', l.ok && q.init.body.scope.join() === 'abha-login,mobile-verify' && q.init.body.loginHint === 'abha-number' && q.init.body.otpSystem === 'abdm' && q.init.body.loginId.includes(Buffer.from('91-1234-5678-9015').toString('base64')) && !JSON.stringify(q).includes('91123456789015'))
l = await loginRequestOtp(d, { mode: 'abha-number-aadhaar', value: '91-1234-5678-9015' })
q = SEEN.at(-1)
ok('login: ABHA number + Aadhaar OTP uses aadhaar-verify / aadhaar', l.ok && q.init.body.scope.join() === 'abha-login,aadhaar-verify' && q.init.body.otpSystem === 'aadhaar')
l = await loginRequestOtp(d, { mode: 'aadhaar', value: AADHAAR })
q = SEEN.at(-1)
ok('login: Aadhaar number uses loginHint aadhaar, encrypted', l.ok && q.init.body.loginHint === 'aadhaar' && !JSON.stringify(q).includes(AADHAAR))
ok('login: a bad ABHA number or Aadhaar is refused before any call', (await loginRequestOtp(d, { mode: 'abha-number-mobile', value: '1234' })).ok === false && (await loginRequestOtp(d, { mode: 'aadhaar', value: '12' })).ok === false)
ok('which modes need the Aadhaar terms', usesAadhaar('aadhaar') && usesAadhaar('abha-number-aadhaar') && !usesAadhaar('abha-number-mobile') && isAbhaNumber('91-1234-5678-9015'))
d = mk(() => ({ status: 200, body: { authResult: 'success', token: 'XTOK', accounts: [{ ABHANumber: '91-1234-5678-9015', name: 'Test Patient' }] } }))
let v = await loginVerify(d, { scope: verifyScope('abha-number-aadhaar'), txnId: 'L1', otp: OTP })
q = SEEN.at(-1)
ok('verify: the token comes back as the X-token, with the accounts', v.ok && v.xToken === 'XTOK' && v.accounts[0].abhaNumber === '91-1234-5678-9015')
ok('verify: right path and scope, OTP encrypted', q.path === '/abha/api/v3/profile/login/verify' && q.init.body.scope.join() === 'abha-login,aadhaar-verify' && !JSON.stringify(q).includes(`"${OTP}"`))
d = mk(() => ({ status: 200, body: { authResult: 'failed', message: 'Invalid OTP. Please enter a valid OTP.' } }))
v = await loginVerify(d, { scope: verifyScope('aadhaar'), txnId: 'L1', otp: OTP })
ok('verify: a 200 with a failed authResult is a failure with ABDM\'s message', !v.ok && v.error === 'Invalid OTP. Please enter a valid OTP.')
// find by mobile
d = mk(() => ({ status: 200, body: { txnId: 'S1', ABHA: [{ index: 1, ABHANumber: 'xx-xxxx-xxxx-XX31', name: 'Test Patient', gender: 'M', kycVerified: 'true' }, { index: 2, ABHANumber: 'xx-xxxx-xxxx-XX77', name: 'Second Person', gender: 'F', kycVerified: 'false' }] } }))
let f = await findAbhaByMobile(d, '9876543210')
q = SEEN.at(-1)
ok('find: masked list returned, mobile sent encrypted, no OTP involved', f.ok && f.found.length === 2 && f.found[0].kycVerified === true && f.found[1].kycVerified === false && q.path.endsWith('/profile/account/abha/search') && !JSON.stringify(q).includes('9876543210'))
ok('find: an invalid mobile is refused with NHA\'s wording', (await findAbhaByMobile(d, '12345')).error === 'Please enter a valid mobile number.')
d = mk(() => ({ status: 404, body: { error: { code: 'ABDM-1114', message: 'x' } } }))
ok('find: no ABHA for the mobile gives NHA\'s wording', (await findAbhaByMobile(d, '9876543210')).error.startsWith('ABHA details not found.'))
d = mk(() => ({ status: 200, body: { txnId: 'S2', message: 'OTP sent' } }))
const fo = await findAbhaSendOtp(d, { txnId: 'S1', index: 2 })
q = SEEN.at(-1)
ok('find: the OTP goes for the CHOSEN profile (loginHint index, txnId of the search)', fo.ok && q.init.body.loginHint === 'index' && q.init.body.txnId === 'S1' && q.init.body.scope.join() === 'abha-login,search-abha,mobile-verify')
ok('find: no profile chosen, no OTP', (await findAbhaSendOtp(d, { txnId: 'S1', index: -1 })).ok === false)
// profile
d = mk(() => ({ status: 200, body: { ABHANumber: '91-1234-5678-9015', preferredAbhaAddress: 'test.patient90@sbx', firstName: 'Test', middleName: '', lastName: 'Patient', dayOfBirth: '1', monthOfBirth: '1', yearOfBirth: '1990', gender: 'M', mobile: 'xxxxxx3210', kycVerified: true, profilePhoto: 'BIGPHOTO' } }))
const pr = await getProfile(d, 'XTOK')
q = SEEN.at(-1)
ok('profile: summarised with date of birth and preferred address; token sent as X-token Bearer', pr.ok && pr.profile.dob === '01-01-1990' && pr.profile.addresses[0] === 'test.patient90@sbx' && pr.profile.kycVerified === true && q.init.headers['X-token'] === 'Bearer XTOK' && pr.profile.photo === 'BIGPHOTO' && !JSON.stringify(pr).includes('XTOK'))

// ── the ABHA card ──
const raw = (res) => ({ raw: async (path, init) => { SEEN.push({ path, init }); return res } })
let cd = await getCard(raw({ status: 200, contentType: 'image/png', base64: 'iVBORw0KGgo=', size: 8 }), { xToken: 'XTOK', download: false })
ok('card: an image is passed on with its type, token sent as X-token', cd.ok && cd.contentType === 'image/png' && SEEN.at(-1).path.endsWith('/profile/account/abha-card') && SEEN.at(-1).init.headers['X-token'] === 'Bearer XTOK')
cd = await getCard(raw({ status: 200, contentType: 'application/pdf; charset=binary', base64: 'JVBERi0=', size: 5 }), { xToken: 'XTOK', download: true })
ok('card: the download uses its own endpoint and may be a PDF', cd.ok && cd.contentType === 'application/pdf' && SEEN.at(-1).path.endsWith('/profile/account/download-abha-card'))
cd = await getCard(raw({ status: 400, contentType: 'application/json', base64: Buffer.from(JSON.stringify({ error: { code: 'X', message: 'Invalid X-token' } })).toString('base64'), size: 40 }), { xToken: 'BAD', download: false })
ok('card: ABDM\'s error message is shown, not a broken image', !cd.ok && cd.error === 'Invalid X-token' && cd.status === 400)
cd = await getCard(raw({ status: 200, contentType: 'text/html', base64: Buffer.from('<html>').toString('base64'), size: 6 }), { xToken: 'XTOK', download: false })
ok('card: an HTML answer is not treated as a card', !cd.ok)

// ── ABHA-address login ──
ok('address: a bare name gets the domain; bad ones refused', normaliseAddress('Ravi.K7', 'sbx') === 'ravi.k7@sbx' && normaliseAddress('ravi@abdm', 'sbx') === 'ravi@abdm' && normaliseAddress('a b', 'sbx') === null && normaliseAddress('ravi@gmail.com', 'abdm') === null)
let sa = await searchAddress(mk(() => ({ status: 200, body: { authMethods: ['MOBILE_OTP', 'AADHAAR_OTP', 'DEMOGRAPHIC'] } })), 'ravi.k7', 'sbx')
ok('address search: offers exactly the OTP ways listed, counts the rest', sa.ok && sa.ways.includes('mobile') && sa.ways.includes('aadhaar') && sa.ways.length === 2 && sa.others === 1 && sa.address === 'ravi.k7@sbx')
sa = await searchAddress(mk(() => ({ status: 200, body: { authMethods: ['MOBILE_OTP'] } })), 'ravi.k7@sbx', 'sbx')
ok('address search: a method not listed is not offered', sa.ok && sa.ways.length === 1 && sa.ways[0] === 'mobile')
sa = await searchAddress(mk(() => ({ status: 200, body: { authMethods: ['FINGERPRINT'] } })), 'ravi.k7', 'sbx')
ok('address search: only unsupported ways -> refused with a reason', !sa.ok)
ok('address search: unknown address says not found', !(await searchAddress(mk(() => ({ status: 404, body: {} })), 'nobody123', 'sbx')).ok)
SEEN.length = 0
let ar = await loginRequestOtp(mk((path) => ({ status: 200, body: { txnId: 'T-ADDR', message: 'OTP sent' } })), { mode: 'address-mobile', value: 'ravi.k7', domain: 'sbx' })
const call0 = SEEN[0]
ok('address OTP: PHR endpoint, address scope, encrypted address, abdm system', ar.ok && call0.path === '/abha/api/v3/phr/web/login/abha/request/otp' && call0.init.body.scope.join() === 'abha-address-login,mobile-verify' && call0.init.body.loginHint === 'abha-address' && call0.init.body.otpSystem === 'abdm' && String(call0.init.body.loginId).startsWith('ENC(') && !JSON.stringify(call0.init.body).includes('ravi.k7'))
SEEN.length = 0
ar = await loginRequestOtp(mk(() => ({ status: 200, body: { txnId: 'T2' } })), { mode: 'address-aadhaar', value: 'ravi.k7@sbx' })
ok('address OTP via Aadhaar uses aadhaar-verify / aadhaar system', ar.ok && SEEN[0].init.body.scope.join() === 'abha-address-login,aadhaar-verify' && SEEN[0].init.body.otpSystem === 'aadhaar')
ok('address modes: verify goes to the PHR verify path and Aadhaar-based one needs the terms', verifyPath('address-mobile') === '/abha/api/v3/phr/web/login/abha/verify' && verifyPath('abha-number-mobile') === '/abha/api/v3/profile/login/verify' && isAddressMode('address-aadhaar'))
SEEN.length = 0
await loginVerify(mk(() => ({ status: 200, body: { token: 'TK', authResult: 'success' } })), { scope: ['abha-address-login', 'mobile-verify'], txnId: 'T', otp: '123456', path: verifyPath('address-mobile') })
ok('address verify: posted to the PHR verify path', SEEN[0].path === '/abha/api/v3/phr/web/login/abha/verify')
SEEN.length = 0
const gp = await getProfile(mk(() => ({ status: 200, body: { abhaNumber: '91-1111-2222-3333', name: 'Ravi K', gender: 'M', yearOfBirth: '1990', monthOfBirth: '7', dayOfBirth: '4' } })), 'TK', true)
ok('address profile: read from the PHR profile path, X-token sent', gp.ok && SEEN[0].path === '/abha/api/v3/phr/web/login/profile/abha-profile' && SEEN[0].init.headers['X-token'] === 'Bearer TK' && gp.profile.abhaNumber === '91-1111-2222-3333')

// ── update the mobile on the ABHA ──
SEEN.length = 0
let um = await updateMobileSendOtp(mk(() => ({ status: 200, body: { txnId: 'TM', message: 'OTP sent to mobile ending ******3210' } })), { xToken: 'XT', mobile: '9876543210' })
ok('update mobile: OTP request carries the X-token and an encrypted mobile', um.ok && SEEN[0].path === '/abha/api/v3/profile/account/request/otp' && SEEN[0].init.headers['X-token'] === 'Bearer XT' && SEEN[0].init.body.loginHint === 'mobile' && String(SEEN[0].init.body.loginId).startsWith('ENC(') && !JSON.stringify(SEEN[0].init.body).includes('9876543210'))
ok('update mobile: a bad mobile makes no call', !(await updateMobileSendOtp(mk(() => { throw new Error('called') }), { xToken: 'XT', mobile: '12345' })).ok)
SEEN.length = 0
um = await updateMobileVerify(mk(() => ({ status: 200, body: { message: 'ok' } })), { xToken: 'XT', txnId: 'TM', otp: '123456' })
ok('update mobile: verify posts to its own endpoint', um.ok && SEEN[0].path === '/abha/api/v3/profile/account/verify' && SEEN[0].init.body.authData.otp.txnId === 'TM')
um = await updateMobileVerify(mk(() => ({ status: 400, body: { error: { code: 'ABDM-1039', message: 'Invalid OTP' } } })), { xToken: 'XT', txnId: 'TM', otp: '000000' })
ok('update mobile: a refused OTP is never shown as done, with ABDM\'s message', !um.ok && um.error === 'Invalid OTP')

// ── communication mobile of a new ABHA (CRT_ABHA_109) ──
SEEN.length = 0
let cm = await createMobileSendOtp(mk(() => ({ status: 200, body: { txnId: 'TC', message: 'OTP sent to ******3210' } })), { txnId: 'T0', mobile: '9876543210' })
ok('communication mobile: OTP via enrollment/request/otp with mobile-verify scope, mobile encrypted', cm.ok && SEEN[0].path === '/abha/api/v3/enrollment/request/otp' && SEEN[0].init.body.scope.join() === 'abha-enrol,mobile-verify' && SEEN[0].init.body.loginHint === 'mobile' && String(SEEN[0].init.body.loginId).startsWith('ENC(') && !JSON.stringify(SEEN[0].init.body).includes('9876543210'))
ok('communication mobile: a bad number makes no call', !(await createMobileSendOtp(mk(() => { throw new Error('called') }), { txnId: 'T0', mobile: '123' })).ok)
SEEN.length = 0
cm = await createMobileVerify(mk(() => ({ status: 200, body: { authResult: 'success' } })), { txnId: 'TC', otp: '123456' })
ok('communication mobile: verify goes to enrollment/auth/byAbdm', cm.ok && SEEN[0].path === '/abha/api/v3/enrollment/auth/byAbdm' && SEEN[0].init.body.authData.otp.txnId === 'TC')
cm = await createMobileVerify(mk(() => ({ status: 400, body: { error: { code: 'ABDM-1039', message: 'Invalid OTP' } } })), { txnId: 'TC', otp: '000000' })
ok('communication mobile: a wrong OTP shows ABDM\'s message and does not pass', !cm.ok && cm.error === 'Invalid OTP')
cd = await getCard(raw({ status: 202, contentType: 'image/png', base64: 'iVBORw0KGgo=', size: 8 }), { xToken: 'XTOK', download: false })
ok('card: ABDM answering 202 with an image is accepted (CARE requires 202)', cd.ok && cd.contentType === 'image/png')
// The reply shapes on ABDM's ABHA-address login pages: tokens.token, fullName, abhaAddress.
const av = await loginVerify(mk(() => ({ status: 200, body: { message: 'OTP verified successfully', authResult: 'success', users: [{ abhaAddress: 'ravi.k7@sbx' }], tokens: { token: 'NESTED', expiresIn: 1800 } } })), { scope: ['abha-address-login', 'aadhaar-verify'], txnId: 'T', otp: '123456', path: verifyPath('address-aadhaar') })
ok('address verify: the token under tokens.token is read', av.ok && av.xToken === 'NESTED')
const ap = await getProfile(mk(() => ({ status: 200, body: { abhaNumber: '91111122223333', abhaAddress: 'ravi.k7@sbx', fullName: 'Ravi Kumar', pinCode: '135003' } })), 'NESTED', true)
ok('address profile: fullName and abhaAddress are read', ap.ok && ap.profile.name === 'Ravi Kumar' && ap.profile.addresses[0] === 'ravi.k7@sbx' && ap.profile.pinCode === '135003')

console.log(bad ? `\n${bad} FAILED` : '\nAll good.')
process.exit(bad ? 1 : 0)
