// node scripts/abdm-otp-limit-test.mjs — the per-patient OTP limit, no network.
import assert from 'node:assert/strict'
import { otpWaitMinutes } from '../supabase/functions/_shared/abdm/otpLimit.ts'
const now = Date.parse('2026-01-01T12:00:00Z')
const ev = (minsAgo, kind = 'otp_requested', detail = null) => ({ kind, detail, created_at: new Date(now - minsAgo * 60_000).toISOString() })
const cases = [
  ['two sent: a third is allowed', [ev(1), ev(2)], 'main', 0],
  ['three sent: locked from the last one', [ev(1), ev(2), ev(3)], 'main', 29],
  ['free again 30 minutes after the third', [ev(30), ev(31), ev(32)], 'main', 0],
  ['three spread over more than 30 minutes', [ev(1), ev(20), ev(45)], 'main', 0],
  ['a verification starts the count again', [ev(1), ev(2, 'abha_existing'), ev(3), ev(4)], 'main', 0],
  ['switching the way of verifying does not', [ev(1, 'otp_requested', 'verify:aadhaar'), ev(2, 'otp_requested', 'verify:abha-number-mobile'), ev(3)], 'main', 29],
  ['mobile OTPs are counted apart', [ev(1, 'otp_requested', 'communication mobile'), ev(2), ev(3)], 'main', 0],
  ['three mobile OTPs lock the mobile series', [1, 2, 3].map(m => ev(m, 'otp_requested', 'update mobile')), 'mobile', 29],
]
for (const [name, events, series, want] of cases) { assert.equal(otpWaitMinutes(events, series, now), want, name); console.log('ok ', name) }
console.log(`${cases.length}/${cases.length}`)
