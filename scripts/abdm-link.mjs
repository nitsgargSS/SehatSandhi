// abdm-link — links the SN Eye sandbox clinic's Facility ID to our ABDM client id, then reads back
// what ABDM holds. Signs in as the QA admin (sandbox only). Prints no token and no secret.
//   node scripts/abdm-link.mjs
import dotenv from 'dotenv'
const e1 = dotenv.config({ path: '.env', quiet: true }).parsed ?? {}
dotenv.config({ path: '.env.supabase', quiet: true })
const url = process.env.SANDBOX_SUPABASE_URL, anon = e1.VITE_SANDBOX_SUPABASE_ANON_KEY, pw = process.env.QA_PASSWORD
if (!url?.includes('xmsycnlztqmyvtcyxkmg') || !anon || !pw) throw new Error('needs the sandbox project, its anon key and QA_PASSWORD')
const s = await fetch(`${url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: anon, 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'qa-admin@sehatsandhi.test', password: pw }) }).then(r => r.json())
if (!s.access_token) throw new Error('admin sign-in failed')
const call = async (body) => {
  const r = await fetch(`${url}/functions/v1/abdm-gateway`, { method: 'POST', headers: { apikey: anon, Authorization: `Bearer ${s.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => ({})) }
}
const link = await call({ action: 'link-facility', businessId: '08e4ba8c-cd7e-4a37-aae3-d7defb50c72f' }); console.log('link        ', link.status, JSON.stringify(link.body))
const check = await call({ action: 'bridge-check' }); console.log('bridge      ', check.status, JSON.stringify(check.body?.abdm?.services ?? check.body))
