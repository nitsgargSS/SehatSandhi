#!/usr/bin/env node
// qa-test-plan — fill docs/qa/staging-test-plan.template.html with the live
// QA values (shared password, Partner IDs) and write the printable page to the
// path given (default: the scratch output below). The filled page carries the
// QA password, so it is written OUTSIDE the repo.
//   node scripts/qa-test-plan.mjs <out.html>
import { readFileSync, writeFileSync } from 'node:fs'
import pg from 'pg'
import dotenv from 'dotenv'
dotenv.config({ path: '.env.supabase', quiet: true })
const out = process.argv[2]; if (!out) throw new Error('usage: node scripts/qa-test-plan.mjs <out.html>')
if (!process.env.SUPABASE_DB_URL_SANDBOX?.includes('xmsycnlztqmyvtcyxkmg') || !process.env.QA_PASSWORD) throw new Error('sandbox DB and QA_PASSWORD needed — run seed-staging-qa.mjs first')
const c = new pg.Client({ connectionString: process.env.SUPABASE_DB_URL_SANDBOX }); await c.connect()
const code = async (n) => (await c.query(`select p.partner_code from care_partners p join auth.users u on u.id = p.user_id where u.email = $1`, [`9190004000${String(n).padStart(2, '0')}@partner.sehatsandhi.in`])).rows[0]?.partner_code ?? '—'
const vals = { SITE: 'https://sehat-sandhi-staging.vercel.app', PASSWORD: process.env.QA_PASSWORD,
  DATE: new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
  P5: await code(5), P6: await code(6), P7: await code(7), P8: await code(8), P9: await code(9) }
await c.end()
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
const html = readFileSync('docs/qa/staging-test-plan.template.html', 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => esc(vals[k] ?? `{{${k}}}`))
writeFileSync(out, html)
console.log('written', out, '· partner IDs', vals.P5, vals.P6, vals.P7, vals.P8, vals.P9)
