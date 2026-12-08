// release-dry-run — try the 2026-12 release migrations on a database INSIDE ONE
// TRANSACTION and ROLL IT BACK. Nothing is kept: it only tells you whether they
// would apply, in order, on that database's real schema and data.
//
//   node scripts/release-dry-run.mjs prod        (or: sandbox)
//
// Safe by design: one BEGIN, a lock timeout so it never waits on a busy table,
// and a ROLLBACK at the end (and on any error).
import pg from 'pg'; import dotenv from 'dotenv'
import { readFileSync } from 'node:fs'
dotenv.config({ path: '.env.supabase', quiet: true })
const env = (process.argv[2] || '').toUpperCase()
if (!['PROD', 'SANDBOX'].includes(env)) { console.error('usage: node scripts/release-dry-run.mjs prod|sandbox'); process.exit(1) }
const VERSIONS = ['0342_lab_order_detail_runs_as_caller', '0345_free_first_month', '0346_free_month_paid_at_once', '0348_packages_pricing',
  '0349_free_month_inside_yearly', '0350_package_saved_at_payment', '0351_package_guard_and_trial_package', '0353_labs_have_no_opd',
  '0354_lab_prescription_and_referrer', '0355_lab_orders_count_as_visits', '0356_lab_patient_segments']
const c = new pg.Client({ connectionString: process.env[`SUPABASE_DB_URL_${env}`], ssl: { rejectUnauthorized: false } })
await c.connect()
const applied = new Set((await c.query('select version from schema_migrations')).rows.map(r => r.version))
let bad = 0
try {
  await c.query('begin')
  await c.query("set local lock_timeout = '5s'; set local statement_timeout = '120s'")
  for (const v of VERSIONS) {
    if (applied.has(v)) { console.log(`skip  ${v} (already applied)`); continue }
    try { await c.query('savepoint s'); await c.query(readFileSync(`supabase/migrations/${v}.sql`, 'utf8')); await c.query('release savepoint s'); console.log(`ok    ${v}`) }
    catch (e) { bad++; console.log(`FAIL  ${v}: ${e.message}`); await c.query('rollback to savepoint s') }
  }
  // What the new price list quotes on this database, inside the same transaction.
  const q = async (...a) => Number((await c.query("select sehat_plan_quote(null,1,$1,$2,$3,0,$4,$5,$6,$7) q", a)).rows[0].q?.monthly)
  const checks = [['Clinic', await q(null, 'clinic', 2, 0, null, null, 'clinic'), 2000], ['Clinic Plus', await q(null, 'clinic', 4, 10, null, null, 'clinic_plus'), 3500],
    ['Hospital', await q(null, 'hospital', 15, 50, null, null, 'hospital'), 10000], ['Pathology Lab', await q(null, 'lab', 1, 0, 'lab_pathology', null, null), 1500],
    ['Diagnostic Centre', await q(null, 'lab', 1, 0, 'lab_both', null, null), 3000], ['Pharmacy store', await q(null, 'pharmacy', 0, 0, null, null, null), 1500]]
  for (const [n, got, want] of checks) { const ok = got === want; if (!ok) bad++; console.log(`${ok ? 'ok   ' : 'FAIL '} quote ${n}: ${got}${ok ? '' : ` (wanted ${want})`}`) }
  const legacy = (await c.query("select count(*)::int n, count(*) filter (where pricing_model = 'legacy')::int l from businesses")).rows[0]
  console.log(`info  businesses: ${legacy.n}, of which on the old price list after the release: ${legacy.l}`)
} finally { await c.query('rollback'); await c.end() }
console.log(bad ? `\n${bad} PROBLEM(S) — nothing was changed.` : '\nAll good. Nothing was changed (rolled back).')
process.exit(bad ? 1 : 0)
