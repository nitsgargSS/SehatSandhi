// Tests the ABHA creation steps against a FAKE ABDM (no network, no real Aadhaar number).
//   node scripts/abdm-abha-test.mjs
import { isAadhaar, isOtp, isMobile, isAddressName, formatAbhaNumber, requestAadhaarOtp, enrolByAadhaar, suggestAddresses, claimAddress } from '../supabase/functions/_shared/abdm/abha.ts'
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
ok('enrol: no photo and no token inside the profile', !JSON.stringify(e.profile).includes('PHOTO') && !JSON.stringify(e.profile).includes('USERTOKEN'))
const enrolReq = SEEN.at(-1)
ok('enrol: right path, consent code and version', enrolReq.path === '/abha/api/v3/enrollment/enrol/byAadhaar' && enrolReq.init.body.consent.code === 'abha-enrollment' && enrolReq.init.body.consent.version === '1.4')
ok('enrol: the OTP is never sent in the clear', !JSON.stringify(enrolReq).includes(`"${OTP}"`) && enrolReq.init.body.authData.otp.otpValue.startsWith('ENC('))
ok('enrol: a short OTP is refused before any call', (await enrolByAadhaar(d, { txnId: 'T1', otp: '12' })).ok === false)
// existing ABHA
d = mk(() => ({ status: 200, body: { txnId: 'T2', isNew: false, tokens: { token: 'X' }, ABHAProfile: profile } }))
e = await enrolByAadhaar(d, { txnId: 'T1', otp: OTP })
ok('enrol: an Aadhaar that already has an ABHA is reported as not new', e.ok && e.isNew === false)
// wrong OTP
d = mk(() => ({ status: 422, body: { error: { code: 'ABDM-1', message: 'Invalid OTP value' } } }))
e = await enrolByAadhaar(d, { txnId: 'T1', otp: OTP })
ok('enrol: a wrong OTP shows ABDM\'s message', !e.ok && e.status === 422 && e.error === 'Invalid OTP value')
// mobile plain vs encrypted
let calls = 0
d = mk((path, init) => { calls++; return calls === 1 ? { status: 400, body: { message: 'Invalid Mobile Number' } } : { status: 200, body: { txnId: 'T2', isNew: true, tokens: { token: 'X' }, ABHAProfile: profile } } })
e = await enrolByAadhaar(d, { txnId: 'T1', otp: OTP, mobile: '9876543210' })
ok('enrol: if ABDM refuses the plain mobile, it is retried encrypted once', e.ok && calls === 2 && SEEN.at(-1).init.body.authData.otp.mobile.startsWith('ENC('))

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
console.log(bad ? `\n${bad} FAILED` : '\nAll good.')
process.exit(bad ? 1 : 0)
