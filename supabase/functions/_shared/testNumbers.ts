// testNumbers — SANDBOX QA ONLY: login codes for made-up test numbers are shown
// on screen instead of being sent on WhatsApp.
//
// The QA test plan (docs/qa/) gives the tester numbers like 90000 1xxxx that no
// real person owns, so WhatsApp can never deliver to them — and a send that
// Meta "accepts" for a number that is not on WhatsApp would leave the tester
// waiting for a code that never arrives. For these numbers clinic-otp,
// patient-otp and partner-otp skip sending and return the code (devCode), which
// the login screens already display.
//
// Env: OTP_TEST_PREFIXES — comma-separated digit prefixes including the country
// code, e.g. "919000". Set on the sandbox project only. Ignored on the
// production project even if it were set by mistake.

const PRODUCTION_REF = 'tbmlhawtnrvvnemcljma'

export function isTestNumber(phone: string): boolean {
  const raw = Deno.env.get('OTP_TEST_PREFIXES')
  if (!raw) return false
  if ((Deno.env.get('SUPABASE_URL') ?? '').includes(PRODUCTION_REF)) return false
  const digits = (phone ?? '').replace(/\D/g, '')
  return raw.split(',').map(s => s.trim()).filter(Boolean).some(p => /^\d{4,}$/.test(p) && digits.startsWith(p))
}
