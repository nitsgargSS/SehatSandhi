#!/usr/bin/env node
// seed-staging-pricing — test businesses on the NEW price list (0348+) for the
// pricing-release QA pass, on STAGING (sandbox database) only. Safe to re-run.
//
//   node scripts/seed-staging-pricing.mjs
//
// Adds (all with email + the shared QA password, QA_PASSWORD in .env.supabase):
//   QA Package Clinic        Clinic package, OPD only
//   QA Package Clinic Plus   Clinic Plus: IPD + pharmacy + pathology on
//   QA Package Hospital      Hospital package
//   QA Patient Connect Only  Patient Connect with no clinic software
//   QA Free Month Clinic     PENDING, with a free-month request waiting for the admin
//   QA Medical Store         a second Dolo 650 batch at a LOWER price and earlier expiry,
//                            so the counter's estimate and the real bill differ (the 0352 case)
import pg from 'pg'
import dotenv from 'dotenv'
dotenv.config({ path: '.env.supabase', quiet: true })
const REF = 'xmsycnlztqmyvtcyxkmg'
const url = process.env.SANDBOX_SUPABASE_URL, key = process.env.SANDBOX_SERVICE_ROLE_KEY, dbUrl = process.env.SUPABASE_DB_URL_SANDBOX, PASSWORD = process.env.QA_PASSWORD
if (!url?.includes(REF) || !dbUrl?.includes(REF) || !key || !PASSWORD) throw new Error('Refusing: needs the sandbox project and QA_PASSWORD (run seed-staging-qa.mjs first).')
const db = new pg.Client({ connectionString: dbUrl, keepAlive: true }); await db.connect()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
const q1 = async (sql, p = []) => (await q(sql, p))[0]
const api = async (path, init = {}) => {
  const r = await fetch(`${url}${path}`, { ...init, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) } })
  const t = await r.text(); if (!r.ok) throw new Error(`${path}: ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null
}
let USERS = null
async function user(email) {
  USERS ??= (await api('/auth/v1/admin/users?page=1&per_page=1000')).users ?? []
  let u = USERS.find(x => x.email === email)
  if (!u) { u = await api('/auth/v1/admin/users', { method: 'POST', body: JSON.stringify({ email, password: PASSWORD, email_confirm: true }) }); USERS.push(u) }
  else await api(`/auth/v1/admin/users/${u.id}`, { method: 'PUT', body: JSON.stringify({ password: PASSWORD }) })
  return { id: u.id, email }
}
const log = (...m) => console.log('  ', ...m)
console.log('\nPricing QA data for staging (sandbox)')

async function biz({ name, email, phone, vertical, pkg, mods = {}, status = 'active', kind = 'software' }) {
  const u = await user(email)
  let b = await q1('select id from businesses where name = $1', [name])
  if (!b) {
    b = await q1(`insert into businesses (name, phone, email, vertical, status, auth_uid, address, own_city, own_district, own_state, own_pin_code, pin_codes,
        months_paid, renewal_term_months, pricing_plan_code, term_start, pricing_model, plan_kind)
      values ($1, $2, $3, $4, $5, $6, 'Model Town, Yamuna Nagar', 'Yamuna Nagar', 'Yamunanagar', 'Haryana', '135001', '{135001,135002}', 1, 1, 'launch', current_date - 30, 'packages', $7)
      returning id`, [name, phone, email, vertical, status, u.id, kind])
  }
  await q(`update businesses set auth_uid = $2, status = $3, pricing_model = 'packages', plan_package = $4, plan_kind = $5, locked_at = null,
      term_end = case when $3 = 'active' then current_date + 60 else null end,
      opd_module = $6, ipd_module = $7, pharmacy_module = $8, lab_module = $9, lab_categories = $10
    where id = $1`, [b.id, u.id, status, pkg, kind, !!mods.opd, !!mods.ipd, !!mods.pharmacy, !!mods.lab, mods.labCategories ?? null])
  return b
}

await biz({ name: 'QA Package Clinic', email: 'qa-pkg-clinic@sehatsandhi.test', phone: '9000200001', vertical: 'clinic', pkg: 'clinic', mods: { opd: true } })
log('Clinic package: qa-pkg-clinic@sehatsandhi.test · QA Package Clinic · phone 9000200001')
await biz({ name: 'QA Package Clinic Plus', email: 'qa-pkg-plus@sehatsandhi.test', phone: '9000200002', vertical: 'clinic', pkg: 'clinic_plus',
  mods: { opd: true, ipd: true, pharmacy: true, lab: true, labCategories: '{pathology}' } })
log('Clinic Plus package: qa-pkg-plus@sehatsandhi.test · QA Package Clinic Plus · phone 9000200002')
await biz({ name: 'QA Package Hospital', email: 'qa-pkg-hospital@sehatsandhi.test', phone: '9000200003', vertical: 'hospital', pkg: 'hospital',
  mods: { opd: true, ipd: true, pharmacy: true, lab: true, labCategories: '{pathology}' } })
log('Hospital package: qa-pkg-hospital@sehatsandhi.test · QA Package Hospital · phone 9000200003')
await biz({ name: 'QA Patient Connect Only', email: 'qa-pkg-connect@sehatsandhi.test', phone: '9000200004', vertical: 'clinic', pkg: null, kind: 'marketing' })
log('Patient Connect only: qa-pkg-connect@sehatsandhi.test · QA Patient Connect Only · phone 9000200004')

// A free-month request waiting for the admin (status pending, as the signup leaves it).
const fm = await biz({ name: 'QA Free Month Clinic', email: 'qa-freemonth@sehatsandhi.test', phone: '9000200005', vertical: 'clinic', pkg: 'clinic', status: 'pending', mods: {} })
await q(`update plan_settings set free_trial_days = 30 where id and coalesce(free_trial_days, 0) = 0`)
await q(`delete from free_trials where business_id = $1`, [fm.id])
await q(`insert into free_trials (business_id, phone, addons, status) values ($1, '9000200005', '{}', 'requested')`, [fm.id])
log('Free month: qa-freemonth@sehatsandhi.test · QA Free Month Clinic · phone 9000200005 · request WAITING for the admin to approve')

// QA Medical Store: a second Dolo 650 batch, cheaper and expiring first, so the estimate and the bill differ.
const store = await q1(`select id from businesses where name = 'QA Medical Store'`)
if (store) {
  const item = await q1(`select id from pharmacy_items where business_id = $1 and name = 'Dolo 650'`, [store.id])
  if (item && !(await q1(`select 1 from pharmacy_batches where item_id = $1 and batch_no = 'QADOLO-OLD'`, [item.id]))) {
    await q(`insert into pharmacy_batches (business_id, item_id, batch_no, expiry_date, qty_received, qty_in_hand, unit_cost, unit_mrp)
             values ($1, $2, 'QADOLO-OLD', '2027-02-28', 75, 75, 1.2, 2.00)`, [store.id, item.id])
    log('QA Medical Store: added Dolo 650 batch QADOLO-OLD, 75 tablets at ₹2.00 each, expiring 28 Feb 2027 (the main batch is ₹2.24 each, expiring 2028)')
  } else log('QA Medical Store: second Dolo 650 batch already there')
} else log('QA Medical Store not found — run seed-staging-qa.mjs first')

await db.end()
console.log('\n✓ Pricing QA data ready. Shared QA password is QA_PASSWORD in .env.supabase.')
