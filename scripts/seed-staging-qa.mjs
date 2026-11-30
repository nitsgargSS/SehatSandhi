#!/usr/bin/env node
// seed-staging-qa — the logins and the bare-minimum data for a full QA pass on
// STAGING (sandbox database). Companion to docs/qa/ (the engineer's test plan).
//
//   node scripts/seed-staging-qa.mjs
//
// Safe to run again: everything is looked up before it is created. Refuses to
// run against anything but the sandbox project.
//
// What it sets up
//   • Admin login.
//   • Sehatsandhi Training Hospital (made by seed-demo-hospital.mjs): staff logins
//     for every role — doctor, pathologist, nurse, reception, pharmacist,
//     manager, lab technician. The owner signs in by phone 90000 00077.
//   • One QA business of every other kind, each with an owner login:
//     pathology lab, diagnostic centre (with OPD), medical store (stocked),
//     ambulance service, and a clinic whose plan has EXPIRED.
//   • Care Partners on test numbers in every state: new, ready for the exam,
//     exam passed (to pay), fee paid (to accept the agreement), active,
//     renewal due, expired, paused for inactivity.
//
// Passwords: one shared QA password, QA_PASSWORD in .env.supabase (created on
// the first run, reusing TRAINING_DEMO_PASSWORD if present). Phone logins use
// test numbers 9000xxxxxx: with OTP_TEST_PREFIXES=919000 set on the sandbox
// project, their codes are shown on screen (supabase/functions/_shared/testNumbers.ts).

import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appendFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import dotenv from 'dotenv'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ENV = join(ROOT, '.env.supabase')
dotenv.config({ path: ENV, quiet: true })
const SANDBOX_REF = 'xmsycnlztqmyvtcyxkmg'
const url = process.env.SANDBOX_SUPABASE_URL, key = process.env.SANDBOX_SERVICE_ROLE_KEY, dbUrl = process.env.SUPABASE_DB_URL_SANDBOX
if (!url?.includes(SANDBOX_REF) || !dbUrl?.includes(SANDBOX_REF) || !key) throw new Error('Refusing: sandbox URL, DB URL and service key are needed, and must be the sandbox project.')

let PASSWORD = process.env.QA_PASSWORD
if (!PASSWORD) {
  PASSWORD = process.env.TRAINING_DEMO_PASSWORD ?? ('Qa-' + randomBytes(9).toString('base64url'))
  appendFileSync(ENV, `\n# Sandbox-only shared password for the QA logins (scripts/seed-staging-qa.mjs)\nQA_PASSWORD=${PASSWORD}\n`)
}

const db = new pg.Client({ connectionString: dbUrl, keepAlive: true }); await db.connect()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
const q1 = async (sql, p = []) => (await q(sql, p))[0]
const log = (...m) => console.log('  ', ...m)

const api = async (path, init = {}) => {
  const r = await fetch(`${url}${path}`, { ...init, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) } })
  const t = await r.text(); if (!r.ok) throw new Error(`${path}: ${r.status} ${t.slice(0, 200)}`)
  return t ? JSON.parse(t) : null
}
let USERS = null
async function user(email, password = PASSWORD) {
  USERS ??= (await api('/auth/v1/admin/users?page=1&per_page=1000')).users ?? []
  let u = USERS.find(x => x.email === email)
  if (!u) { u = await api('/auth/v1/admin/users', { method: 'POST', body: JSON.stringify({ email, ...(password ? { password } : {}), email_confirm: true }) }); USERS.push(u) }
  else if (password) await api(`/auth/v1/admin/users/${u.id}`, { method: 'PUT', body: JSON.stringify({ password }) })
  return { id: u.id, email }
}
/** Run SQL as a signed-in user, committed. */
async function as(u, sql, p = []) {
  await db.query('begin')
  try {
    await db.query('set local role authenticated')
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: u.id, role: 'authenticated', email: u.email })])
    const r = await db.query(sql, p); await db.query('commit'); return r.rows
  } catch (e) { await db.query('rollback'); throw new Error(`${e.message} — while: ${sql.slice(0, 90)}`) }
}

console.log('\nQA data for staging (sandbox)')

// ── Admin ───────────────────────────────────────────────────────────────────
const admin = await user('qa-admin@sehatsandhi.test')
if (!(await q1('select 1 from admin_users where auth_uid = $1', [admin.id]))) await q(`insert into admin_users (auth_uid, role, is_active) values ($1, 'owner', true)`, [admin.id])
log('admin: qa-admin@sehatsandhi.test')

// ── Training Hospital: owner and staff logins ───────────────────────────────
const HOSP = await q1(`select id, auth_uid from businesses where name = 'Sehatsandhi Training Hospital'`)
if (!HOSP) throw new Error('Run first: node scripts/seed-demo-hospital.mjs --create "Sehatsandhi Training Hospital" --phone 9000000077 --range 3')
await user('919000000077@wa.sehatsandhi.in')          // the owner: same password, or phone 90000 00077
await q(`update businesses set term_end = greatest(term_end, current_date + 60), status = 'active', locked_at = null where id = $1`, [HOSP.id])

async function staffLogin(biz, email, fullName, role, extra = {}) {
  const u = await user(email)
  let p = await q1(`select p.id from practitioners p join business_practitioners bp on bp.practitioner_id = p.id where bp.business_id = $1 and p.full_name = $2`, [biz, fullName])
  if (!p) {
    p = await q1(`insert into practitioners (full_name, speciality, qualification, reg_number, status) values ($1, $2, $3, $4, 'active') returning id`,
      [fullName, extra.speciality ?? null, extra.qualification ?? null, extra.reg ?? null])
    await q(`insert into business_practitioners (business_id, practitioner_id, role, consultation_fee, status, can_login_web) values ($1, $2, $3, 0, 'active', true)`, [biz, p.id, role])
  }
  // Free the login from any other practitioner, then link it (route 3 of sehat_caller_business_ids).
  await q(`update practitioners set auth_uid = null where auth_uid = $1 and id <> $2`, [u.id, p.id])
  await q(`update practitioners set auth_uid = $2 where id = $1`, [p.id, u.id])
  await q(`update business_practitioners set can_login_web = true, status = 'active' where business_id = $1 and practitioner_id = $2`, [biz, p.id])
  return u
}
for (const [email, name, role, extra] of [
  ['qa-doctor@sehatsandhi.test', 'Dr. Rajesh Malhotra', 'doctor'],
  ['qa-pathologist@sehatsandhi.test', 'Dr. Kavita Sehgal', 'doctor'],
  ['qa-nurse@sehatsandhi.test', 'Sister Manpreet Kaur', 'nurse'],
  ['qa-reception@sehatsandhi.test', 'Anjali Verma', 'receptionist'],
  ['qa-pharmacist@sehatsandhi.test', 'Rohit Sharma', 'pharmacist'],
  ['qa-manager@sehatsandhi.test', 'Meena Kapoor (QA manager)', 'manager'],
  ['qa-labtech@sehatsandhi.test', 'Suresh Kumar (QA lab technician)', 'lab_technician'],
]) { await staffLogin(HOSP.id, email, name, role, extra); log(`hospital ${role}: ${email}`) }

// ── QA businesses of every other kind ───────────────────────────────────────
async function business({ name, email, phone, vertical, mods = {}, termEnd = 'current_date + 60', extra = {} }) {
  const u = await user(email)
  let b = await q1(`select id from businesses where name = $1`, [name])
  if (!b) {
    b = await q1(`insert into businesses (name, phone, email, vertical, status, auth_uid, address, own_city, own_district, own_state, own_pin_code, pin_codes,
        months_paid, renewal_term_months, pricing_plan_code, term_start)
      values ($1, $2, $3, $4, 'active', $5, 'Model Town, Yamuna Nagar', 'Yamuna Nagar', 'Ambala Division', 'Haryana', '135001', '{135001,135002}', 1, 1, 'launch', current_date - 30)
      returning id`, [name, phone, email, vertical, u.id])
  }
  await q(`update businesses set auth_uid = $2, status = 'active', term_end = ${termEnd}, locked_at = null,
      opd_module = $3, ipd_module = false, lab_module = $4, pharmacy_module = $5, lab_categories = $6
    where id = $1`, [b.id, u.id, !!mods.opd, !!mods.lab, !!mods.pharmacy, mods.labCategories ?? null])
  for (const [col, v] of Object.entries(extra)) await q(`update businesses set ${col} = $2 where id = $1`, [b.id, v])
  return { id: b.id, owner: u }
}

const PATH = await business({ name: 'QA City Path Lab', email: 'qa-pathlab@sehatsandhi.test', phone: '9000100001', vertical: 'lab',
  mods: { lab: true, labCategories: '{pathology}' }, extra: { lab_home_fee: 100 } })
if (!(await q1('select 1 from lab_tests where business_id = $1 limit 1', [PATH.id]))) await as(PATH.owner, 'select sehat_lab_import_catalogue($1, null)', [PATH.id])
log('pathology lab: qa-pathlab@sehatsandhi.test (QA City Path Lab)')

const DIAG = await business({ name: 'QA Scan & Diagnostic Centre', email: 'qa-diagnostic@sehatsandhi.test', phone: '9000100002', vertical: 'lab',
  mods: { lab: true, opd: true, labCategories: '{radiology,cardiology}' } })
if (!(await q1('select 1 from lab_tests where business_id = $1 limit 1', [DIAG.id]))) await as(DIAG.owner, 'select sehat_lab_import_catalogue($1, null)', [DIAG.id])
log('diagnostic centre: qa-diagnostic@sehatsandhi.test (QA Scan & Diagnostic Centre)')

const STORE = await business({ name: 'QA Medical Store', email: 'qa-pharmacy@sehatsandhi.test', phone: '9000100003', vertical: 'pharmacy', mods: { pharmacy: true } })
const MEDS = [['Dolo 650', 'Paracetamol', '650 mg', 'tablet', 'tablet', 15, 40, 33.6, '2028-03-31'], ['Pan 40', 'Pantoprazole', '40 mg', 'tablet', 'tablet', 15, 30, 155, '2028-01-31'],
  ['Azithral 500', 'Azithromycin', '500 mg', 'tablet', 'tablet', 5, 20, 119.5, '2027-08-31'], ['Telma 40', 'Telmisartan', '40 mg', 'tablet', 'tablet', 15, 25, 128.5, '2028-04-30'],
  ['Calpol 250 Syrup', 'Paracetamol', '60 ml', 'syrup', 'bottle', 1, 20, 46, '2027-03-31'], ['Electral ORS', 'Oral rehydration salts', '21.8 g', 'sachet', 'sachet', 1, 60, 21, '2027-12-31'],
  ['Cyclopam', 'Dicyclomine + Paracetamol', '20/500 mg', 'tablet', 'tablet', 10, 6, 41, '2026-12-15']]
if (!(await q1('select 1 from pharmacy_items where business_id = $1 limit 1', [STORE.id]))) {
  const lines = []
  for (const [name, generic, strength, form, unit, pack, packs, mrp, expiry] of MEDS) {
    const id = Object.values((await as(STORE.owner, 'select sehat_pharmacy_save_item($1, $2::jsonb)', [STORE.id, JSON.stringify({
      name, generic_name: generic, strength, form, unit, pack_size: pack, hsn_code: '3004', gst_rate: 12, reorder_level: pack * 2, is_active: true })]))[0])[0]
    lines.push({ item_id: id, batch_no: `QA${name.replace(/[^A-Z0-9]/gi, '').slice(0, 4)}1`, expiry_date: expiry, packs, free_packs: 0, pack_cost: Math.round(mrp * 0.72 * 100) / 100, pack_mrp: mrp })
  }
  await as(STORE.owner, `select sehat_pharmacy_record_purchase($1, 'QA Pharma Distributors', 'QA-INV-1', current_date - 10, $2::jsonb, 'Opening stock')`, [STORE.id, JSON.stringify(lines)])
}
log('medical store: qa-pharmacy@sehatsandhi.test (QA Medical Store, 7 medicines stocked)')

await business({ name: 'QA Ambulance Service', email: 'qa-ambulance@sehatsandhi.test', phone: '9000100004', vertical: 'ambulance' })
log('ambulance: qa-ambulance@sehatsandhi.test (QA Ambulance Service)')

await business({ name: 'QA Expired Clinic', email: 'qa-expired@sehatsandhi.test', phone: '9000100005', vertical: 'clinic', mods: { opd: true }, termEnd: 'current_date - 10' })
log('expired clinic: qa-expired@sehatsandhi.test (plan ended 10 days ago)')

// ── Care Partners in every state (test numbers 90004000NN) ──────────────────
await q(`update site_settings set value = 'on' where key = 'partner_program_enabled'`)
const contracts = await q(`select id from care_partner_contracts where is_current`)
async function partner(n, name, state) {
  const phone = `90004000${String(n).padStart(2, '0')}`
  const u = await user(`91${phone}@partner.sehatsandhi.in`, null)
  if (state === 'new') return log(`partner ${phone}: not registered yet`)
  let p = await q1('select * from care_partners where user_id = $1', [u.id])
  if (!p) {
    await as(u, 'select sehat_care_register($1::jsonb)', [JSON.stringify({ full_name: name, email: `qa-partner${n}@sehatsandhi.test`, city: 'Yamuna Nagar',
      state: 'Haryana', date_of_birth: '1990-05-15', is_doctor: false, employer_ok: true, consent: true, language: 'hi' })])
    p = await q1('select * from care_partners where user_id = $1', [u.id])
  }
  if (state === 'learning') return log(`partner ${phone}: registered, nothing read yet`)
  await q(`insert into care_partner_progress (partner_id, module_id, doc_opened_at, doc_read_at, video_completed_at)
    select $1, id, now() - interval '10 min', now(), now() from care_partner_modules where is_published
    on conflict (partner_id, module_id) do update set doc_read_at = coalesce(care_partner_progress.doc_read_at, now())`, [p.id])
  if (state === 'ready') { await q(`update care_partners set status = 'learning' where id = $1 and status = 'registered'`, [p.id]); return log(`partner ${phone}: all modules read — final exam open`) }
  if (!p.partner_code) {
    await q(`update care_partners set status = 'quiz_passed' where id = $1`, [p.id])
    if (state === 'passed') return log(`partner ${phone}: exam passed — pays the fee next`)
    const fee = Object.values((await as(u, 'select sehat_care_fee_prepare()'))[0])[0]
    await q(`update payments set status = 'paid' where id = $1`, [fee.payment_id])
    await q('select sehat_care_fee_paid($1)', [fee.payment_id])
  }
  if (state === 'fee_paid') return log(`partner ${phone}: fee paid — accepts the agreement next`)
  for (const c of contracts) await q(`insert into care_partner_acceptances (partner_id, contract_id, code_verified) values ($1, $2, true) on conflict do nothing`, [p.id, c.id])
  const until = { renewal: 'current_date + 10', expired: 'current_date - 5' }[state] ?? 'current_date + 300'
  await q(`update care_partners set status = $2, agreement_signed_at = coalesce(agreement_signed_at, now()), valid_until = ${until},
      status_reason = $3, status_changed_at = now() where id = $1`,
    [p.id, state === 'paused' ? 'paused' : 'active', state === 'paused' ? 'Inactive: no paying business within 90 days. Pass the refresher quiz to reactivate.' : null])
  const code = (await q1('select partner_code from care_partners where id = $1', [p.id])).partner_code
  log(`partner ${phone}: ${state} (${code})`)
}
await partner(1, 'QA Partner New', 'new')
await partner(2, 'QA Partner Learning', 'learning')
await partner(3, 'QA Partner Ready', 'ready')
await partner(4, 'QA Partner Passed', 'passed')
await partner(5, 'QA Partner Fee Paid', 'fee_paid')
await partner(6, 'QA Partner Active', 'active')
await partner(7, 'QA Partner Renewal Due', 'renewal')
await partner(8, 'QA Partner Expired', 'expired')
await partner(9, 'QA Partner Paused', 'paused')

await db.end()
console.log(`\n✓ QA data ready. Shared QA password is QA_PASSWORD in .env.supabase.`)
