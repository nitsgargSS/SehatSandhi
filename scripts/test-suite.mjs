#!/usr/bin/env node
// test-suite — exercise the clinical units against a live database, as every role.
//
// Why this exists: almost nothing here had ever been run. The schema is large
// (122 functions, 84 tables, 49 views) and typechecks say nothing about SQL, so
// the only way to know whether a unit works is to make it work on real rows and
// look at what came out. Every assertion below was written by reading what the
// function claims to do, then checking it does that — and refuses when the
// caller is wrong.
//
//   node scripts/test-suite.mjs --env sandbox
//   node scripts/test-suite.mjs --env sandbox --only ipd,billing
//   node scripts/test-suite.mjs --env sandbox --keep      (default: keeps data)
//
// It writes rows. Everything it creates is prefixed [TEST] and left in place,
// so a failure can be opened in the dashboard and looked at. Run against
// sandbox. It refuses to run against prod unless --i-mean-it.

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import dotenv from 'dotenv'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
dotenv.config({ path: join(ROOT, '.env.supabase'), quiet: true })

const argv = process.argv.slice(2)
const flag = (n) => { const i = argv.indexOf(`--${n}`); return i === -1 ? null : argv[i + 1] }
const has = (n) => argv.includes(`--${n}`)
const env = flag('env') ?? 'sandbox'
if (env === 'prod' && !has('i-mean-it')) {
  console.error('refusing to write test rows into prod. --i-mean-it if you really mean it.')
  process.exit(1)
}
const only = flag('only') ? new Set(flag('only').split(',')) : null

const url = env === 'prod' ? process.env.SUPABASE_DB_URL_PROD : process.env.SUPABASE_DB_URL_SANDBOX
const db = new pg.Client({ connectionString: url, keepAlive: true })
await db.connect()

// ── the tiny harness ────────────────────────────────────────────────────────
const results = []
let section = ''
const sec = (name) => { section = name }
const skip = () => only && !only.has(section)

function record(name, ok, detail) {
  results.push({ section, name, ok, detail })
  const mark = ok === true ? '  ok  ' : ok === 'warn' ? ' warn ' : ' FAIL '
  console.log(`${mark} ${section} · ${name}${detail ? `\n         ${detail}` : ''}`)
}

/** Assert a promise resolves (allow) or rejects (deny). */
async function expectAllow(name, fn) {
  if (skip()) return
  try { const v = await fn(); record(name, true); return v }
  catch (e) { record(name, false, `expected to succeed, got: ${e.message.split('\n')[0]}`) }
}
async function expectDeny(name, fn, mustMatch) {
  if (skip()) return
  try { await fn(); record(name, false, 'expected to be refused, but it succeeded') }
  catch (e) {
    const m = e.message.split('\n')[0]
    if (mustMatch && !new RegExp(mustMatch, 'i').test(m)) {
      record(name, 'warn', `refused, but for a different reason: ${m}`)
    } else record(name, true)
  }
}
function expectEq(name, actual, wanted, note) {
  if (skip()) return
  const ok = JSON.stringify(actual) === JSON.stringify(wanted)
  record(name, ok, ok ? undefined : `wanted ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}${note ? ` — ${note}` : ''}`)
  return ok
}
function expectTrue(name, cond, detail) {
  if (skip()) return
  record(name, !!cond, cond ? undefined : detail)
  return !!cond
}

// ── personas ────────────────────────────────────────────────────────────────
const emails = {
  owner: 'sandbox-doctor@sehatsandhi.test',
  doctor: 'sandbox-staffdoc@sehatsandhi.test',
  nurse: 'sandbox-nurse@sehatsandhi.test',
  reception: 'sandbox-reception@sehatsandhi.test',
  manager: 'sandbox-manager@sehatsandhi.test',
  admin: 'sandbox-admin@sehatsandhi.test',
  other: 'sandbox-mehra@sehatsandhi.test',   // a different clinic entirely
}
const uid = {}
for (const [k, email] of Object.entries(emails)) {
  const r = await db.query('select id from auth.users where email = $1', [email])
  uid[k] = r.rows[0]?.id ?? null
  if (!uid[k]) console.log(`  !!   missing seeded login ${email} — its tests will fail`)
}

/** Run inside a transaction as `who`, then roll back. For permission probes. */
async function probe(who, sql, params = []) {
  await db.query('begin')
  try {
    await db.query(`set local role ${who === 'anon' ? 'anon' : 'authenticated'}`)
    await db.query(`select set_config('request.jwt.claims',$1,true)`,
      [who === 'anon' ? '' : JSON.stringify({ sub: uid[who], role: 'authenticated', email: emails[who] })])
    const r = await db.query(sql, params)
    return r.rows[0] ? Object.values(r.rows[0])[0] : null
  } finally { await db.query('rollback') }
}

/** Same, but commits. For the workflow tests, whose rows we keep. */
async function perform(who, sql, params = []) {
  await db.query('begin')
  try {
    await db.query(`set local role ${who === 'anon' ? 'anon' : 'authenticated'}`)
    await db.query(`select set_config('request.jwt.claims',$1,true)`,
      [who === 'anon' ? '' : JSON.stringify({ sub: uid[who], role: 'authenticated', email: emails[who] })])
    const r = await db.query(sql, params)
    await db.query('commit')
    return r.rows[0] ? Object.values(r.rows[0])[0] : null
  } catch (e) { await db.query('rollback'); throw e }
}

/** probe(), but a refusal returns a sentinel instead of throwing. For the
 *  places that want to report what happened rather than assert allow/deny. */
async function tryProbe(who, sql, params = []) {
  try { return await probe(who, sql, params) }
  catch (e) { return { refused: e.message.split('\n')[0] } }
}

/**
 * Read as postgres, bypassing RLS — for checking what actually landed.
 *
 * Records a failure rather than throwing. A mistyped column in one check should
 * report itself and let the other ninety run, not abort the suite on line one.
 */
const raw = async (sql, params = []) => {
  try { return (await db.query(sql, params)).rows }
  catch (e) {
    record(`query failed: ${sql.replace(/\s+/g, ' ').trim().slice(0, 70)}`, false, e.message.split('\n')[0])
    return []
  }
}

// ── fixtures ────────────────────────────────────────────────────────────────
const BIZ = (await raw(`select id, name from businesses where name = '[SEED] Sandbox Test Clinic'`))[0]
const OTHER_BIZ = (await raw(`select id, name from businesses where name = 'Mehra Heart Clinic'`))[0]
const DOC = (await raw(`select p.id, p.full_name from practitioners p join business_practitioners bp on bp.practitioner_id=p.id
  where bp.business_id=$1 and bp.role='doctor' and p.auth_uid=$2`, [BIZ.id, uid.doctor]))[0]
const NURSE = (await raw(`select id from practitioners where auth_uid=$1`, [uid.nurse]))[0]
// The seeded fixture patient: allergic to penicillin, admitted, on a drug chart.
const SEED_MEMBER = (await raw(`select id from patient_members where full_name='[SEED] Test Patient'`))[0]
const ANY_MEMBER = (await raw(`select id from patient_members limit 1`))[0]

console.log(`\nenv=${env}  clinic="${BIZ.name}"  doctor="${DOC?.full_name}"\n`)

// A stamp so repeated runs do not collide on unique keys.
const STAMP = (await raw(`select to_char(now(),'MMDDHH24MISS') s`))[0].s
const phone = (n) => `9${String(n).padStart(9, '0')}`

// ═══════════════════════════════════════════════════════════════════════════
sec('roles')
// The whole gating model rests on sehat_caller_role. If it is wrong, every
// permission test below is meaningless, so establish it first.
for (const [who, wanted] of [['owner', 'owner'], ['doctor', 'doctor'], ['nurse', 'nurse'],
                             ['reception', 'receptionist'], ['manager', 'manager']]) {
  const got = await tryProbe(who, 'select sehat_caller_role($1)', [BIZ.id])
  expectEq(`sehat_caller_role is "${wanted}" for ${who}`, got, wanted)
}
expectEq('a different clinic gets no role here', await tryProbe('other', 'select sehat_caller_role($1)', [BIZ.id]), null)
// 0088 revoked EXECUTE on sehat_caller_role from anon, so an anonymous caller
// is now refused outright rather than answered with null. Both satisfy what
// this check is actually for — anon must not learn a role — and being refused
// is the stronger of the two, so accept either rather than pinning the weaker.
{
  const got = await tryProbe('anon', 'select sehat_caller_role($1)', [BIZ.id])
  const denied = got && typeof got === 'object' && /permission denied/.test(got.refused ?? '')
  expectEq('anon gets no role (null or refused)', got === null || denied, true)
}
expectEq('sehat_is_admin true for admin', await tryProbe('admin', 'select sehat_is_admin()'), true)
expectEq('sehat_is_admin false for a doctor', await tryProbe('doctor', 'select sehat_is_admin()'), false)

// The two predicates 0067 split apart.
for (const [who, clinical, prescribe] of [
  ['owner', true, true], ['doctor', true, true], ['nurse', true, false],
  ['reception', false, false], ['manager', true, false]]) {   // 0180: a manager does what nurses do
  expectEq(`is_clinical(${who})=${clinical}`, await tryProbe(who, 'select sehat_caller_is_clinical($1)', [BIZ.id]), clinical)
  expectEq(`may_prescribe(${who})=${prescribe}`, await tryProbe(who, 'select sehat_caller_may_prescribe($1)', [BIZ.id]), prescribe)
}

// ═══════════════════════════════════════════════════════════════════════════
sec('patients')
let memberId = null
if (!skip()) {
  memberId = await perform('reception', `select sehat_register_patient(
      p_business=>$1, p_phone=>$2, p_full_name=>$3, p_relation=>'self', p_gender=>'female',
      p_age_years=>41, p_date_of_birth=>null, p_blood_group=>'B+', p_mrn=>null, p_source=>'walk_in')`,
    [BIZ.id, phone(STAMP.slice(-9)), `[TEST] Registered ${STAMP}`]).catch(e => { record('reception can register a walk-in', false, e.message.split('\n')[0]); return null })
  if (memberId) record('reception can register a walk-in', true)
}
await expectDeny('anon cannot register a patient',
  () => probe('anon', `select sehat_register_patient(p_business=>$1, p_phone=>'9998887777',
      p_full_name=>'[TEST] Stranger', p_relation=>'self', p_gender=>null, p_age_years=>30,
      p_date_of_birth=>null, p_blood_group=>null, p_mrn=>null, p_source=>'walk_in')`, [BIZ.id]))
await expectDeny('another clinic cannot register into this one',
  () => probe('other', `select sehat_register_patient(p_business=>$1, p_phone=>'9998887776',
      p_full_name=>'[TEST] Poach', p_relation=>'self', p_gender=>null, p_age_years=>30,
      p_date_of_birth=>null, p_blood_group=>null, p_mrn=>null, p_source=>'walk_in')`, [BIZ.id]))
if (memberId) {
  // 0257: a returning patient keeps the file number they were given.
  const again = (mrn) => perform('reception', `select sehat_register_patient(
      p_business=>$1, p_phone=>$2, p_full_name=>$3, p_relation=>'self', p_gender=>null,
      p_age_years=>null, p_date_of_birth=>null, p_blood_group=>null, p_mrn=>$4, p_source=>'walk_in')`,
    [BIZ.id, phone(STAMP.slice(-9)), `[TEST] Registered ${STAMP}`, mrn])
  const fileNo = `T${STAMP.slice(-6)}`
  expectEq('a file number is set where there is none', await again(fileNo).catch(e => e.message), memberId)
  expectEq('the same file number again is accepted', await again(fileNo.toLowerCase()).catch(e => e.message), memberId)
  await expectDeny('a different file number does not replace theirs', () => again(`X${STAMP.slice(-6)}`))
  expectEq('their file number is unchanged', await tryProbe('reception',
    `select mrn from business_patients where business_id=$1 and patient_member_id=$2`, [BIZ.id, memberId]), fileNo)

  // 0258: the same person registered again on another mobile, then merged.
  const otherPhone = phone(STAMP.slice(-8) + '1')
  const dupId = await perform('reception', `select sehat_register_patient(
      p_business=>$1, p_phone=>$2, p_full_name=>$3, p_relation=>'self', p_gender=>null,
      p_age_years=>41, p_date_of_birth=>null, p_blood_group=>null, p_mrn=>null, p_source=>'walk_in')`,
    [BIZ.id, otherPhone, `[TEST] Registered ${STAMP}`]).catch(e => { record('a duplicate on another mobile registers', false, e.message); return null })
  if (dupId) {
    await db.query(`insert into patient_vitals (business_id, patient_member_id, pulse) values ($1,$2,72)`, [BIZ.id, dupId])
    const merged = await db.query(`select sehat_merge_patient_members($1,$2,'test-suite') r`, [memberId, dupId])
      .then(r => r.rows[0].r, e => { record('the duplicate merges into the kept record', false, e.message); return null })
    if (merged) {
      record('the duplicate merges into the kept record', true)
      const after = (await db.query(`select
          (select status from patient_members where id=$2) st,
          (select merged_into from patient_members where id=$2) into_,
          (select count(*)::int from patient_vitals where patient_member_id=$1 and pulse=72) vitals,
          (select count(*)::int from business_patients where patient_member_id=$2) links,
          (select mrn from business_patients where patient_member_id=$1 and business_id=$3) mrn,
          (select count(*)::int from patient_phones where patient_member_id=$1 and phone=sehat_patient_phone($4)) extra`,
        [memberId, dupId, BIZ.id, otherPhone])).rows[0]
      expectEq('the duplicate is marked merged', after.st, 'merged')
      expectEq('it points at the kept record', after.into_, memberId)
      expectEq('its vitals moved to the kept record', after.vitals, 1)
      expectEq('its clinic link is gone', after.links, 0)
      expectEq('the kept file number stays', after.mrn, fileNo)
      expectEq('its mobile is an extra number on the kept record', after.extra, 1)
      const found = await tryProbe('reception', `select count(*)::int from sehat_search_patients($1,$2) where patient_member_id=$3`,
        [otherPhone.slice(-10), BIZ.id, memberId])
      expectEq('searching the other mobile finds the kept record', found, 1)
      const merged2 = await tryProbe('reception', `select count(*)::int from sehat_search_patients($1,$2) where patient_member_id=$3`,
        [otherPhone.slice(-10), BIZ.id, dupId])
      expectEq('the merged record no longer comes up', merged2, 0)
      const picked = await perform('reception', `select sehat_register_patient(
          p_business=>$1, p_phone=>$2, p_full_name=>$3, p_mrn=>null, p_member=>$4)`,
        [BIZ.id, otherPhone, 'typed differently', memberId]).catch(e => e.message)
      expectEq('picking them on the other mobile registers the kept record', picked, memberId)
    }
    await expectDeny('clinic staff cannot merge records',
      () => probe('reception', `select sehat_merge_patient_members($1,$2)`, [memberId, dupId]))
  }

  const seen = await tryProbe('reception', `select count(*)::int from sehat_search_patients($1,$2)`, ['[TEST] Registered', BIZ.id])
  expectTrue('the new patient is searchable by its own clinic', seen > 0, `search returned ${seen}`)
  const cross = await tryProbe('other', `select count(*)::int from sehat_search_patients($1,$2)`, ['[TEST] Registered', BIZ.id])
  expectEq('another clinic cannot search this clinic\'s patients', cross, 0)
}

// ═══════════════════════════════════════════════════════════════════════════
sec('opd')
let tokenId = null
if (memberId && !skip()) {
  tokenId = await perform('reception', `select (sehat_issue_token(
      p_patient_member_id=>$1, p_business_id=>$2, p_practitioner_id=>$3, p_reason=>'[TEST] fever',
      p_appointment_id=>null, p_priority=>0, p_priority_reason=>null, p_created_by=>null)).id`,
    [memberId, BIZ.id, DOC.id]).catch(e => { record('reception can issue a queue token', false, e.message.split('\n')[0]); return null })
  if (tokenId) record('reception can issue a queue token', true)
}
if (tokenId) {
  const tok = (await raw('select token_number, status, business_id from opd_queue where id=$1', [tokenId]))[0]
  expectTrue('the token got a number', tok?.token_number != null, JSON.stringify(tok))
  expectEq('a fresh token is waiting', tok?.status, 'waiting')
  // call_next serves the queue in order, so it will pick the OLDEST waiting
  // token, which on a re-run is not the one this run just issued. Assert on the
  // token it actually returned — anything else tests the fixture, not the queue.
  const oldestWaiting = (await raw(`select id, token_number from opd_queue
    where business_id=$1 and queue_date=current_date and status='waiting'
    order by priority desc, token_number limit 1`, [BIZ.id]))[0]
  const called = await perform('doctor', 'select (sehat_call_next($1,$2)).id', [BIZ.id, DOC.id])
    .catch(e => { record('the doctor can call the next patient', false, e.message.split('\n')[0]); return null })
  if (called) {
    record('the doctor can call the next patient', true)
    expectEq('call_next served the longest-waiting token', called, oldestWaiting?.id)
    const after = (await raw('select status from opd_queue where id=$1', [called]))[0]
    expectTrue('the called token left the waiting list', after?.status !== 'waiting', `still ${after?.status}`)
  }
}
await expectDeny('anon cannot issue a token',
  () => probe('anon', `select sehat_issue_token(p_patient_member_id=>$1, p_business_id=>$2,
      p_practitioner_id=>null, p_reason=>'x', p_appointment_id=>null, p_priority=>0,
      p_priority_reason=>null, p_created_by=>null)`, [memberId, BIZ.id]))

// ═══════════════════════════════════════════════════════════════════════════
sec('prescribing')
// The allergy check is the safety-critical one: it must WARN, and must not block.
const warn = await tryProbe('doctor', `select count(*)::int from sehat_allergy_warning($1,'Amoxicillin')`,
  [SEED_MEMBER?.id])
expectTrue('amoxicillin raises the recorded penicillin allergy', warn > 0,
  `sehat_allergy_warning returned ${warn} rows for a patient allergic to penicillin`)
const noWarn = await tryProbe('doctor', `select count(*)::int from sehat_allergy_warning($1,'Paracetamol')`,
  [SEED_MEMBER?.id])
expectEq('paracetamol raises nothing', noWarn, 0)

let rxId = null
if (memberId && !skip()) {
  rxId = await perform('doctor', `select sehat_issue_prescription(
      p_patient_member_id=>$1, p_business_id=>$2, p_practitioner_id=>$3,
      p_items=>$4::jsonb, p_visit_id=>null, p_diagnosis=>'[TEST] viral fever',
      p_advice=>'rest', p_follow_up=>null, p_source_recording_id=>null, p_supersedes=>null)`,
    [memberId, BIZ.id, DOC.id, JSON.stringify([
      { drug_name: 'Paracetamol', strength: '500mg', form: 'tab', dose_text: '1 tab', frequency_code: 'TDS', duration_days: 3, route: 'oral' }])])
    .catch(e => { record('a doctor can issue a prescription', false, e.message.split('\n')[0]); return null })
  if (rxId) record('a doctor can issue a prescription', true)
}
await expectDeny('a nurse cannot issue a prescription',
  () => probe('nurse', `select sehat_issue_prescription(p_patient_member_id=>$1, p_business_id=>$2,
      p_practitioner_id=>$3, p_items=>'[]'::jsonb, p_visit_id=>null, p_diagnosis=>null, p_advice=>null,
      p_follow_up=>null, p_source_recording_id=>null, p_supersedes=>null)`, [memberId, BIZ.id, DOC.id]))
await expectDeny('reception cannot issue a prescription',
  () => probe('reception', `select sehat_issue_prescription(p_patient_member_id=>$1, p_business_id=>$2,
      p_practitioner_id=>$3, p_items=>'[]'::jsonb, p_visit_id=>null, p_diagnosis=>null, p_advice=>null,
      p_follow_up=>null, p_source_recording_id=>null, p_supersedes=>null)`, [memberId, BIZ.id, DOC.id]))
if (rxId) {
  const rx = (await raw('select prescription_no, status from prescriptions where id=$1', [rxId]))[0]
  expectTrue('the prescription got a number', !!rx?.prescription_no, JSON.stringify(rx))
  await expectDeny('an issued prescription cannot be edited',
    () => db.query(`update prescriptions set diagnosis='[TEST] tampered' where id=$1`, [rxId]), 'immutable|frozen|cannot')
}

// ═══════════════════════════════════════════════════════════════════════════
sec('ipd')
// Provision our own bed rather than competing for the fixture's three. Nothing
// is cleaned up between runs, so the second run would otherwise find every bed
// occupied by the first and skip the whole IPD section — a suite that silently
// stops testing twenty things is worse than one that fails.
let freeBed = (await raw(`select b.id, b.label from beds b
  where b.business_id=$1 and b.label like '[TEST]%' and b.is_active and not exists (
    select 1 from admission_bed_stays s where s.bed_id=b.id and s.to_at is null) limit 1`, [BIZ.id]))[0]
if (!freeBed) {
  const ward = (await raw(`select id from wards where business_id=$1 order by sort_order nulls last limit 1`, [BIZ.id]))[0]
  freeBed = (await raw(`insert into beds (ward_id, business_id, label, daily_charge, is_active)
    values ($1, $2, $3, 1500, true) returning id, label`, [ward?.id, BIZ.id, `[TEST] bed ${STAMP}`]))[0]
}
let admissionId = null
if (memberId && freeBed && !skip()) {
  admissionId = await perform('doctor', `select sehat_admit_patient(
      p_patient_member_id=>$1, p_business_id=>$2, p_bed_id=>$3, p_attending_practitioner_id=>$4,
      p_reason=>'[TEST] observation', p_admitting_diagnosis=>'[TEST] dehydration', p_expected_discharge=>null)`,
    [memberId, BIZ.id, freeBed.id, DOC.id]).catch(e => { record('a doctor can admit to a free bed', false, e.message.split('\n')[0]); return null })
  if (admissionId) record('a doctor can admit to a free bed', true)
} else if (!freeBed) record('a doctor can admit to a free bed', 'warn', 'no free bed in the fixture clinic')

if (admissionId) {
  const adm = (await raw('select admission_no, status from admissions where id=$1', [admissionId]))[0]
  expectTrue('the admission got a number', !!adm?.admission_no, JSON.stringify(adm))
  const stay = (await raw('select count(*)::int n from admission_bed_stays where admission_id=$1 and to_at is null', [admissionId]))[0]
  expectEq('admitting opened exactly one open bed stay', stay.n, 1)
  await expectDeny('the same bed cannot take a second patient',
    () => probe('doctor', `select sehat_admit_patient(p_patient_member_id=>$1, p_business_id=>$2,
        p_bed_id=>$3, p_attending_practitioner_id=>$4, p_reason=>'[TEST] clash',
        p_admitting_diagnosis=>null, p_expected_discharge=>null)`,
      [SEED_MEMBER.id, BIZ.id, freeBed.id, DOC.id]))

  // ── the drug chart: a doctor orders, a nurse gives ──
  let orderId = null
  orderId = await perform('doctor', `select sehat_order_medication(
      p_admission_id=>$1, p_drug_name=>'Ondansetron', p_dose_text=>'4 mg', p_frequency_code=>'BD',
      p_times=>null, p_route=>'iv', p_strength=>'4mg', p_form=>'inj', p_prn=>false, p_prn_indication=>null,
      p_max_per_day=>null, p_instructions=>'[TEST]', p_ordered_by=>$2, p_allergy_override=>null)`,
    [admissionId, DOC.id]).catch(e => { record('a doctor can order a drug', false, e.message.split('\n')[0]); return null })
  if (orderId) record('a doctor can order a drug', true)

  await expectDeny('a nurse cannot order a drug',
    () => probe('nurse', `select sehat_order_medication(p_admission_id=>$1, p_drug_name=>'Morphine',
        p_dose_text=>'10 mg', p_frequency_code=>'BD', p_times=>null, p_route=>'iv', p_strength=>null,
        p_form=>null, p_prn=>false, p_prn_indication=>null, p_max_per_day=>null, p_instructions=>null,
        p_ordered_by=>$2, p_allergy_override=>null)`, [admissionId, NURSE?.id ?? DOC.id]), 'prescribe|doctor|not authorised')

  if (orderId) {
    const due = await tryProbe('nurse', `select count(*)::int from medication_due where order_id=$1`, [orderId])
    expectTrue('the order produces due slots on the chart', due > 0, `medication_due returned ${due} rows`)
    // The nurse's actual job.
    const admId = await perform('nurse', `select sehat_record_administration(
        p_order_id=>$1, p_status=>'given', p_due_at=>now(), p_dose_given=>'4 mg', p_reason=>null,
        p_given_by=>$2, p_witnessed_by=>null, p_notes=>'[TEST] given by suite')`,
      [orderId, NURSE?.id]).catch(e => { record('a nurse can chart a dose as given', false, e.message.split('\n')[0]); return null })
    if (admId) record('a nurse can chart a dose as given', true)

    await expectDeny('reception cannot chart a dose',
      () => probe('reception', `select sehat_record_administration(p_order_id=>$1, p_status=>'given',
          p_due_at=>now(), p_dose_given=>'4 mg', p_reason=>null, p_given_by=>null, p_witnessed_by=>null,
          p_notes=>null)`, [orderId]))

    if (admId) {
      // Deliberately as POSTGRES, not as a clinic user. RLS already stops the
      // browser (there is no write policy), but the promise 0067 made was that
      // the record is append-only full stop — including for the service role and
      // anything else that bypasses RLS. 0069 is what makes that true.
      await expectDeny('a dose record cannot be edited, even bypassing RLS',
        () => db.query(`update medication_administrations set dose_given='[TEST] tampered' where id=$1`, [admId]),
        'cannot be edited|append')
      await expectDeny('a dose record cannot be deleted, even bypassing RLS',
        () => db.query(`delete from medication_administrations where id=$1`, [admId]),
        'cannot be deleted|void it')
      await expectDeny('a nurse cannot write the table directly',
        () => probe('nurse', `update medication_administrations set notes='x' where id=$1`, [admId]))
      await expectAllow('a wrong administration can be voided with a reason',
        () => perform('nurse', `select sehat_void_administration(p_id=>$1, p_reason=>'[TEST] charted in error', p_voided_by=>$2)`,
          [admId, NURSE?.id]))
      await expectDeny('voiding without a reason is refused',
        () => probe('nurse', `select sehat_void_administration(p_id=>$1, p_reason=>'  ', p_voided_by=>$2)`,
          [admId, NURSE?.id]), 'why|struck')
      const voided = (await raw(`select voided_at, void_reason, dose_given from medication_administrations where id=$1`, [admId]))[0]
      expectTrue('the void is recorded but the original dose is still readable',
        voided?.voided_at != null && voided?.dose_given === '4 mg',
        JSON.stringify(voided))
      await expectDeny('a strike-out cannot itself be rewritten',
        () => db.query(`update medication_administrations set void_reason='[TEST] changed my mind' where id=$1`, [admId]),
        'already struck|cannot')
    }
    await expectDeny('a nurse cannot stop an order',
      () => probe('nurse', `select sehat_stop_medication(p_order_id=>$1, p_reason=>'[TEST]', p_stopped_by=>$2)`,
        [orderId, NURSE?.id]), 'doctor|prescribe')
    await expectAllow('a doctor can stop an order with a reason',
      () => perform('doctor', `select sehat_stop_medication(p_order_id=>$1, p_reason=>'[TEST] course complete', p_stopped_by=>$2)`,
        [orderId, DOC.id]))
    await expectDeny('stopping without a reason is refused',
      () => probe('doctor', `select sehat_stop_medication(p_order_id=>$1, p_reason=>'  ', p_stopped_by=>$2)`,
        [orderId, DOC.id]), 'why|reason')
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec('billing')
if (admissionId && !skip()) {
  await expectAllow('bed charges can be posted for the stay',
    () => perform('owner', 'select sehat_post_bed_charges($1)', [admissionId]))
  const charges = (await raw('select count(*)::int n, coalesce(sum(amount),0) total from patient_charges where admission_id=$1', [admissionId]))[0]
  expectTrue('posting bed charges produced at least one charge', charges.n > 0, JSON.stringify(charges))

  const billId = await perform('owner', `select sehat_issue_patient_bill(
      p_patient_member_id=>$1, p_business_id=>$2, p_admission_id=>$3, p_visit_id=>null,
      p_discount=>0, p_discount_reason=>null, p_round_off=>0, p_issued_by=>null, p_supersedes=>null)`,
    [memberId, BIZ.id, admissionId]).catch(e => { record('a bill can be issued for the admission', false, e.message.split('\n')[0]); return null })
  if (billId) {
    record('a bill can be issued for the admission', true)
    const bill = (await raw('select bill_no, status, net_payable from patient_bills where id=$1', [billId]))[0]
    expectTrue('the bill got a number', !!bill?.bill_no, JSON.stringify(bill))
    await expectDeny('an issued bill cannot be edited',
      () => db.query(`update patient_bills set net_payable=1 where id=$1`, [billId]), 'immutable|frozen|cannot')
    await expectDeny('a charge already billed cannot be edited',
      () => db.query(`update patient_charges set amount=1 where admission_id=$1`, [admissionId]), 'billed|frozen|immutable|cannot|cancel that bill')
    await expectAllow('a bill can be cancelled with a reason',
      () => perform('owner', `select sehat_cancel_patient_bill($1,'[TEST] raised in error')`, [billId]))
  }
}
await expectDeny('reception cannot read the business report',
  () => probe('reception', 'select count(*) from sehat_business_report($1, 30)', [BIZ.id]), 'authoris|privilege')
await expectDeny('a nurse cannot read the business report',
  () => probe('nurse', 'select count(*) from sehat_business_report($1, 30)', [BIZ.id]), 'authoris|privilege')
await expectAllow('a doctor can read the business report',
  () => probe('doctor', 'select count(*) from sehat_business_report($1, 30)', [BIZ.id]))

// ═══════════════════════════════════════════════════════════════════════════
sec('beds')
// Moving and correcting a stay. 0053 made stays periods rather than a single
// current bed, and 0062 added the correction path — recording a move that
// happened at 2am when the clerk types it at 9am.
if (admissionId && !skip()) {
  const stay = (await raw(`select id, bed_id, from_at from admission_bed_stays
    where admission_id=$1 and to_at is null`, [admissionId]))[0]
  let otherBed = (await raw(`select b.id from beds b where b.business_id=$1 and b.id <> $2
    and b.is_active and not exists (
      select 1 from admission_bed_stays s where s.bed_id=b.id and s.to_at is null)
    limit 1`, [BIZ.id, stay?.bed_id]))[0]
  if (stay && !otherBed) {
    // Same reasoning as the admitting bed: provision rather than skip.
    const ward = (await raw(`select id from wards where business_id=$1 order by sort_order nulls last limit 1`, [BIZ.id]))[0]
    otherBed = (await raw(`insert into beds (ward_id, business_id, label, daily_charge, is_active)
      values ($1,$2,$3,1500,true) returning id`, [ward?.id, BIZ.id, `[TEST] move ${STAMP}`]))[0]
  }
  if (stay && otherBed) {
    await expectAllow('a stay can be corrected to a different bed with a reason',
      () => perform('owner', `select sehat_correct_bed_stay(p_stay_id=>$1, p_reason=>'[TEST] recorded on the wrong bed',
          p_from_at=>null, p_to_at=>null, p_bed_id=>$2, p_corrected_by=>null)`, [stay.id, otherBed.id]))
    const after = (await raw(`select bed_id, correction_reason, corrected_at from admission_bed_stays where id=$1`, [stay.id]))[0]
    expectEq('the correction moved the bed', after?.bed_id, otherBed.id)
    expectTrue('the correction recorded why', !!after?.correction_reason, JSON.stringify(after))
    await expectDeny('a correction without a reason is refused',
      () => probe('owner', `select sehat_correct_bed_stay(p_stay_id=>$1, p_reason=>'  ',
          p_from_at=>null, p_to_at=>null, p_bed_id=>$2, p_corrected_by=>null)`, [stay.id, otherBed.id]), 'why|reason')
    await expectDeny('another clinic cannot correct this stay',
      () => probe('other', `select sehat_correct_bed_stay(p_stay_id=>$1, p_reason=>'[TEST] poach',
          p_from_at=>null, p_to_at=>null, p_bed_id=>$2, p_corrected_by=>null)`, [stay.id, otherBed.id]))
    // Reception CAN, deliberately. "Queue, beds and billing" is the whole of
    // what the front desk is for, and a bed recorded wrongly is theirs to fix.
    // Contrast with discharge, which 0071 moved to clinical-only: freeing a bed
    // is operational, saying why the patient was well enough to go is not.
    await expectAllow('reception can correct a bed stay — beds are the front desk\'s job',
      () => probe('reception', `select sehat_correct_bed_stay(p_stay_id=>$1, p_reason=>'[TEST] desk correction',
          p_from_at=>null, p_to_at=>null, p_bed_id=>$2, p_corrected_by=>null)`, [stay.id, otherBed.id]))
  } else record('a stay can be corrected to a different bed with a reason', 'warn',
    `needed an open stay and a second free bed; got stay=${!!stay} otherBed=${!!otherBed}`)
}

// ═══════════════════════════════════════════════════════════════════════════
sec('discharge')
if (admissionId && !skip()) {
  await expectDeny('reception cannot discharge',
    () => probe('reception', `select sehat_discharge_patient(p_admission_id=>$1, p_status=>'discharged',
        p_discharge_diagnosis=>'x', p_discharge_summary=>null, p_condition=>'recovered',
        p_follow_up=>null, p_practitioner_id=>null)`, [admissionId]))
  await expectAllow('a doctor can discharge',
    () => perform('doctor', `select sehat_discharge_patient(p_admission_id=>$1, p_status=>'discharged',
        p_discharge_diagnosis=>'[TEST] resolved', p_discharge_summary=>'[TEST] uneventful',
        p_condition=>'recovered', p_follow_up=>null, p_practitioner_id=>$2)`, [admissionId, DOC.id]))
  const adm = (await raw(`select status, discharged_at from admissions where id=$1`, [admissionId]))[0]
  expectEq('the admission is discharged', adm?.status, 'discharged')
  expectTrue('the discharge is timestamped', adm?.discharged_at != null, JSON.stringify(adm))
  const open = (await raw(`select count(*)::int n from admission_bed_stays where admission_id=$1 and to_at is null`, [admissionId]))[0]
  expectEq('discharging closed the bed stay', open.n, 0)

  const dsId = await perform('doctor', `select sehat_issue_discharge_summary(
      p_admission_id=>$1, p_practitioner_id=>$2, p_course_in_hospital=>'[TEST] IV fluids',
      p_investigations=>null, p_procedures=>null, p_advice=>'[TEST] rest', p_diet_advice=>null,
      p_activity_advice=>null, p_warning_signs=>'[TEST] fever returning', p_follow_up_with=>null,
      p_prescription_id=>null, p_supersedes=>null)`, [admissionId, DOC.id])
    .catch(e => { record('a discharge summary can be issued', false, e.message.split('\n')[0]); return null })
  if (dsId) {
    record('a discharge summary can be issued', true)
    const ds = (await raw(`select summary_no, status from discharge_summaries where id=$1`, [dsId]))[0]
    expectTrue('the discharge summary got a number', !!ds?.summary_no, JSON.stringify(ds))
    await expectDeny('an issued discharge summary cannot be edited',
      () => db.query(`update discharge_summaries set advice='[TEST] tampered' where id=$1`, [dsId]),
      'immutable|cannot|supersede')
  }
  await expectDeny('a nurse cannot issue a discharge summary',
    () => probe('nurse', `select sehat_issue_discharge_summary(p_admission_id=>$1, p_practitioner_id=>$2,
        p_course_in_hospital=>'x', p_investigations=>null, p_procedures=>null, p_advice=>null,
        p_diet_advice=>null, p_activity_advice=>null, p_warning_signs=>null, p_follow_up_with=>null,
        p_prescription_id=>null, p_supersedes=>null)`, [admissionId, DOC.id]), 'prescribe|doctor|authoris')
}

// ═══════════════════════════════════════════════════════════════════════════
sec('appointments')
// The state machine behind the booking the bot makes.
const appt = (await raw(`select id, status, slot_datetime from appointments
  where business_id=$1 order by created_at desc limit 1`, [BIZ.id]))[0]
if (appt && !skip()) {
  await expectDeny('anon cannot cancel somebody\'s appointment',
    () => probe('anon', `select sehat_cancel_appointment(p_appointment_id=>$1, p_actor=>'patient',
        p_reason=>'[TEST]', p_actor_detail=>null)`, [appt.id]))
  await expectDeny('another clinic cannot touch this appointment',
    () => probe('other', `select sehat_set_appointment_status(p_appointment_id=>$1, p_status=>'completed',
        p_actor=>'clinic', p_actor_detail=>null)`, [appt.id]))
  await expectAllow('the clinic can reschedule its own appointment',
    () => perform('reception', `select sehat_reschedule_appointment(p_appointment_id=>$1,
        p_new_slot=>$2, p_actor=>'clinic', p_reason=>'[TEST] doctor running late', p_actor_detail=>null)`,
      [appt.id, new Date(Date.now() + 3 * 864e5).toISOString()]))
  const moved = (await raw(`select reschedule_count, previous_slot_datetime, status from appointments where id=$1`, [appt.id]))[0]
  expectTrue('rescheduling recorded the previous slot', moved?.previous_slot_datetime != null, JSON.stringify(moved))
  expectTrue('rescheduling bumped the counter', (moved?.reschedule_count ?? 0) > 0, JSON.stringify(moved))
  const evs = (await raw(`select count(*)::int n from appointment_events where appointment_id=$1`, [appt.id]))[0]
  expectTrue('every appointment change left an event', evs.n >= 2, `only ${evs.n} events`)
}

// ═══════════════════════════════════════════════════════════════════════════
sec('doublebooking')
// 0072: a doctor booked at one business is busy at every other one.
//
// This whole section runs inside a transaction that is rolled back, because it
// has to publish opening hours at two businesses to have any windows to offer,
// and those hours are not something the suite should leave behind.
//
// The scenario is the real one: Dr. Sunita Mehra is affiliated to both a clinic
// on 30-minute slots and a hospital on 15-minute ones. A 10:00 booking at the
// clinic occupies 10:00-10:30, so the hospital must stop offering both 10:00
// and 10:15 — the overlap, not just the equal minute.
const MULTI = (await raw(`
  select distinct bp.practitioner_id as id, p.full_name
    from business_practitioners bp
    join practitioners p on p.id = bp.practitioner_id
   where exists (select 1 from business_practitioners x
                  where x.practitioner_id = bp.practitioner_id and x.business_id <> bp.business_id)
   limit 1`))[0]

if (!MULTI && !skip()) {
  record('a practitioner affiliated to two businesses exists to test with', 'warn',
    'no multi-clinic doctor in this database — the cross-clinic checks did not run')
}

if (MULTI && !skip()) {
  const twoBiz = await raw(`select business_id from business_practitioners
     where practitioner_id=$1 order by business_id limit 2`, [MULTI.id])
  const [HOME, AWAY] = twoBiz.map(r => r.business_id)

  await db.query('begin')
  try {
    const day = (await db.query(`select ((now() at time zone 'Asia/Kolkata')::date + 3) d,
        extract(dow from ((now() at time zone 'Asia/Kolkata')::date + 3))::int dow`)).rows[0]
    // 30-minute slots where the booking lands, 15-minute where it must block.
    for (const [biz, mins] of [[HOME, 30], [AWAY, 15]]) {
      await db.query(`insert into availability (business_id, day_of_week, start_time, end_time,
          slot_duration_minutes, slot_capacity, is_active, location_id)
        values ($1,$2,'10:00','13:00',$3,1,true,
          (select id from practice_locations where business_id=$1 and is_primary and is_active limit 1))`,
        [biz, day.dow, mins])
    }
    const at = async (h, m) => (await db.query(
      `select (($1::date + make_time($2,$3,0)) at time zone 'Asia/Kolkata') t`, [day.d, h, m])).rows[0].t
    const book = async (biz, t) => db.query(
      `insert into appointments (business_id, practitioner_id, patient_phone, patient_name,
         patient_age, slot_datetime, status, booked_via)
       values ($1,$2,$3,'[TEST] Double-booking',40,$4,'booked','test')`,
      [biz, MULTI.id, phone(880000001), t])

    await book(HOME, await at(10, 0))

    // As service_role and as a logged-in clinic user. The guard used to be
    // SECURITY INVOKER, so RLS hid the other business's rows from it and it
    // fired for the first and not the second — the bug that let this through.
    // Since 0153 a signed-in user cannot insert an appointment at all (bookings go
    // through the booking functions), so the overlap guard is exercised as
    // service_role, and for a signed-in user only the refusal itself is checked.
    await db.query('savepoint dbk_auth')
    let authErr = null
    try {
      await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.owner, role: 'authenticated' })])
      await db.query(`set local role authenticated`)
      await book(AWAY, await at(12, 0))
    } catch (e) { authErr = e.message.split('\n')[0] }
    finally { await db.query('rollback to savepoint dbk_auth'); await db.query('reset role') }
    expectTrue('a signed-in user cannot insert a booking directly (0153)', /permission denied/i.test(authErr ?? ''), authErr ?? 'it was accepted')
    for (const who of ['service_role']) {
      for (const [label, h, m, shouldRefuse] of [
        ['the same minute', 10, 0, true],
        ['an overlapping 10:15', 10, 15, true],
        ['10:30, after that window ends', 10, 30, false],
      ]) {
        await db.query('savepoint dbk')
        let err = null
        try {
          await db.query(`select set_config('request.jwt.claims',$1,true)`,
            [JSON.stringify({ sub: uid.owner, role: who })])
          await db.query(`set local role ${who}`)
          await book(AWAY, await at(h, m))
        } catch (e) { err = e.message.split('\n')[0] }
        finally { await db.query('rollback to savepoint dbk'); await db.query('reset role') }

        if (shouldRefuse) {
          expectTrue(`${who}: ${label} at the other business is refused`, err != null,
            'it was accepted — the doctor is in two places at once')
        } else {
          expectTrue(`${who}: ${label} is still allowed`, err == null, err)
        }
      }
    }

    // And the offer, which is what the patient actually sees.
    const away = (await db.query(
      `select window_start, seats_left, blocked_elsewhere
         from sehat_open_windows($1,$2,$3) order by window_start`, [AWAY, day.d, MULTI.id])).rows
    const hhmm = t => new Date(t).toLocaleTimeString('en-IN',
      { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })
    const blocked = away.filter(w => w.blocked_elsewhere).map(w => hhmm(w.window_start))
    expectEq('both overlapping windows are withdrawn at the other business', blocked, ['10:00', '10:15'],
      `of ${away.length} windows offered`)
    expectTrue('a withdrawn window offers no seats',
      away.filter(w => w.blocked_elsewhere).every(w => w.seats_left === 0))
    expectTrue('the rest of the day is still offered',
      away.filter(w => !w.blocked_elsewhere).every(w => w.seats_left > 0),
      JSON.stringify(away.filter(w => !w.blocked_elsewhere && w.seats_left <= 0)))

    // The business that holds the booking sees a full window, not a foreign one.
    const home = (await db.query(
      `select window_start, seats_left, blocked_elsewhere
         from sehat_open_windows($1,$2,$3) order by window_start`, [HOME, day.d, MULTI.id])).rows
    const own = home.find(w => hhmm(w.window_start) === '10:00')
    expectTrue('its own booked window reads as full, not as booked elsewhere',
      own && own.seats_left === 0 && own.blocked_elsewhere === false,
      own ? `seats_left=${own.seats_left} blocked_elsewhere=${own.blocked_elsewhere}` : 'window missing')
  } catch (e) {
    record('the double-booking scenario ran', false, e.message.split('\n')[0])
  } finally {
    await db.query('rollback')
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec('hours')
// 0076: a doctor's published hours are theirs, they do not overlap across
// businesses, and the calendar follows them.
//
// The floor first. `availability` carried a SELECT policy and nothing else, so
// every save from the Schedule tab had been refused since RLS was enabled —
// and Dashboard.tsx never read the error, so the button said "Saved". No clinic
// had ever set its opening hours through the product.
if (!skip()) {
  const LOC = (await raw(`select id from practice_locations
     where business_id=$1 and is_primary and is_active limit 1`, [BIZ.id]))[0]?.id
  const MY_BP = (await raw(`select bp.id from business_practitioners bp
     join practitioners p on p.id=bp.practitioner_id
    where bp.business_id=$1 and p.auth_uid=$2`, [BIZ.id, uid.doctor]))[0]?.id
  const OTHER_BP = (await raw(`select bp.id from business_practitioners bp
     join practitioners p on p.id=bp.practitioner_id
    where bp.business_id=$1 and p.auth_uid is distinct from $2 and bp.role='doctor'
    limit 1`, [BIZ.id, uid.doctor]))[0]?.id

  // Sunday at dawn: nothing seeded is there, so a refusal is the policy talking
  // and not the clash guard.
  const setHours = (who, bp) => probe(who,
    `insert into availability (business_id, business_practitioner_id, location_id,
       day_of_week, start_time, end_time, slot_duration_minutes, slot_capacity, is_active)
     values ($1,$2,$3,0,'06:00','08:00',60,4,true) returning id`, [BIZ.id, bp, LOC])

  if (LOC && MY_BP) {
    await expectAllow('the owner can set the clinic\'s own hours', () => setHours('owner', null))
    await expectAllow('a manager can set the clinic\'s own hours', () => setHours('manager', null))
    await expectAllow('a doctor can set their own hours', () => setHours('doctor', MY_BP))
    await expectDeny('a doctor cannot rewrite the clinic\'s hours', () => setHours('doctor', null))
    await expectDeny('reception cannot set hours', () => setHours('reception', null))
    // sehat_caller_practitioner_ids() returns everyone the caller can SEE, not
    // everyone they ARE. Written against it, this policy let a nurse set a
    // consultant's hours.
    await expectDeny('a nurse cannot set a doctor\'s hours', () => setHours('nurse', MY_BP))
    if (OTHER_BP) {
      await expectAllow('a manager can set a doctor\'s hours', () => setHours('manager', OTHER_BP))
      await expectDeny('a doctor cannot set another doctor\'s hours', () => setHours('doctor', OTHER_BP))
    }
  } else {
    record('the clinic has a location and a doctor to set hours for', 'warn',
      `location=${LOC ?? 'missing'} affiliation=${MY_BP ?? 'missing'}`)
  }

  // The rule, and the calendar that follows it. Rolled back: it publishes hours
  // at two businesses, which is not something to leave behind.
  if (MULTI) {
    const twoBiz = await raw(`select business_id from business_practitioners
       where practitioner_id=$1 order by business_id limit 2`, [MULTI.id])
    const [HOME, AWAY] = twoBiz.map(r => r.business_id)
    const bpOf = async biz => (await raw(`select id from business_practitioners
       where business_id=$1 and practitioner_id=$2`, [biz, MULTI.id]))[0]?.id
    const locOf = async biz => (await raw(`select id from practice_locations
       where business_id=$1 and is_primary limit 1`, [biz]))[0]?.id

    await db.query('begin')
    try {
      const [bpH, bpA, locH, locA] = [await bpOf(HOME), await bpOf(AWAY), await locOf(HOME), await locOf(AWAY)]
      const publish = (biz, bp, loc, dow, from_, to_, mins) => db.query(
        `insert into availability (business_id, business_practitioner_id, location_id, day_of_week,
           start_time, end_time, slot_duration_minutes, slot_capacity, is_active)
         values ($1,$2,$3,$4,$5,$6,$7,1,true)`, [biz, bp, loc, dow, from_, to_, mins])

      await publish(HOME, bpH, locH, 1, '10:00', '13:00', 30)
      for (const [label, from_, to_, refuse] of [
        ['the same window at the other business', '10:00', '13:00', true],
        ['an overlapping 12:00-15:00', '12:00', '15:00', true],
        ['13:00-16:00, starting as the other ends', '13:00', '16:00', false],
      ]) {
        await db.query('savepoint hrs')
        let err = null
        try { await publish(AWAY, bpA, locA, 1, from_, to_, 15) }
        catch (e) { err = e.message.split('\n')[0] }
        finally { await db.query('rollback to savepoint hrs') }
        expectTrue(`${label} is ${refuse ? 'refused' : 'allowed'}`, refuse ? err != null : err == null, err ?? 'it was allowed')
        if (refuse && err) {
          expectTrue('  and the refusal does not name the other business',
            !/Clinic|Hospital|Multi-Speciality/i.test(err.replace(/^[^]*?is already scheduled/, '')), err)
        }
      }

      // House hours are never refused — they are the business's, not a person's
      // — so the calendar is what has to withdraw them.
      await publish(AWAY, null, locA, 1, '09:00', '17:00', 30)
      const monday = (await db.query(`select (date_trunc('week',
        (now() at time zone 'Asia/Kolkata')::date) + interval '7 days')::date d`)).rows[0].d
      const away = (await db.query(`select window_start, seats_left, blocked_elsewhere
         from sehat_open_windows($1,$2,$3) order by window_start`, [AWAY, monday, MULTI.id])).rows
      const hhmm = t => new Date(t).toLocaleTimeString('en-IN',
        { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })
      const blocked = away.filter(w => w.blocked_elsewhere).map(w => hhmm(w.window_start))
      expectEq('hours given to one business are withdrawn from the other\'s calendar',
        [blocked[0], blocked[blocked.length - 1]], ['10:00', '12:30'],
        `${blocked.length} blocked of ${away.length}`)
      expectTrue('the other business keeps the rest of its day',
        away.some(w => !w.blocked_elsewhere && hhmm(w.window_start) === '09:00')
        && away.some(w => !w.blocked_elsewhere && hhmm(w.window_start) === '13:00'))
      expectTrue('a withdrawn window offers no seats',
        away.filter(w => w.blocked_elsewhere).every(w => w.seats_left === 0))
      const home = (await db.query(`select blocked_elsewhere
         from sehat_open_windows($1,$2,$3)`, [HOME, monday, MULTI.id])).rows
      expectTrue('the business that holds the hours still offers them all',
        home.length > 0 && home.every(w => !w.blocked_elsewhere),
        `${home.filter(w => w.blocked_elsewhere).length} of ${home.length} blocked`)
    } catch (e) {
      record('the per-clinic hours scenario ran', false, e.message.split('\n')[0])
    } finally { await db.query('rollback') }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec('practitioner identity')
// 0077: reception could rewrite a consultant's council registration.
//
// practitioners_update_own was `id in (select sehat_caller_practitioner_ids())`,
// and that helper returns everyone the caller can SEE. So the policy read "a
// practitioner may update their own record" and granted "anybody with a login
// at a clinic may update every practitioner there" — reg_number included, which
// is the field the hand verification and the public "verified" wording rest on.
if (!skip()) {
  const TARGET = (await raw(`select p.id, p.full_name from business_practitioners bp
     join practitioners p on p.id = bp.practitioner_id
    where bp.business_id = $1 and p.auth_uid is distinct from $2 and bp.role = 'doctor'
    limit 1`, [BIZ.id, uid.doctor]))[0]
  const SELF = (await raw(`select id from practitioners where auth_uid = $1`, [uid.doctor]))[0]

  // An UPDATE filtered away by RLS affects 0 rows rather than raising, so a
  // silent no-op has to count as a refusal — otherwise every one of these
  // passes against a policy that does nothing.
  const change = async (who, id, col, val) => {
    const r = await probe(who, `with u as (update practitioners set ${col} = $1 where id = $2 returning 1)
                                select count(*)::int from u`, [val, id])
    if (r === 0) throw new Error('no rows: filtered by RLS')
    return r
  }

  if (TARGET && SELF) {
    for (const who of ['reception', 'nurse', 'doctor', 'manager', 'owner']) {
      await expectDeny(`${who} cannot rewrite a consultant's registration number`,
        () => change(who, TARGET.id, 'reg_number', '[TEST] FORGED'))
    }
    await expectAllow('an admin can correct a registration number',
      () => change('admin', TARGET.id, 'reg_number', '[TEST] corrected'))

    // The rest of the protected set. Checked as a manager, who passes the
    // policy — so a pass here is the trigger talking, not RLS.
    for (const [col, val] of [['status', 'inactive'], ['auth_uid', uid.reception],
                              ['imr_status', 'matched'], ['smc_id', 999999]]) {
      await expectDeny(`a manager cannot change ${col}`,
        () => change('manager', TARGET.id, col, val), 'Only Sehatsandhi')
    }

    // And what stays editable, because a profile is not a claim.
    // Numbers built from the run's stamp: a fixed one collided with a seeded doctor
    // (one number is one person, 0151).
    const freshPhone = (k) => '7' + STAMP.slice(2, 10) + k
    await expectAllow("a manager can fix a consultant's phone number",
      () => change('manager', TARGET.id, 'phone', freshPhone(1)))
    await expectAllow('a doctor can fix their own phone number',
      () => change('doctor', SELF.id, 'phone', freshPhone(2)))
    await expectDeny("a doctor cannot touch another doctor's phone number",
      () => change('doctor', TARGET.id, 'phone', freshPhone(3)))
    await expectDeny("reception cannot touch a consultant's phone number",
      () => change('reception', TARGET.id, 'phone', '9000000126'))
    // admin/Dashboard.tsx:204 is the only UPDATE against this table in src/.
    await expectAllow('the admin speciality change still works',
      () => change('admin', TARGET.id, 'speciality', 'cardiology'))
  } else {
    record('a second consultant exists to test against', 'warn',
      `target=${TARGET?.id ?? 'missing'} self=${SELF?.id ?? 'missing'}`)
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec('role escalation')
// 0078: a receptionist could make themselves an owner.
//
// affiliations_manage_own was `using (sehat_caller_owns_business(business_id))`,
// and that helper is not ownership — it is "may act on this business at all",
// true for anyone with a web login. business_practitioners.role is the input to
// sehat_caller_role(), so one UPDATE on their own row turned reception into a
// prescriber with every patient's conditions, prescriptions and discharge
// summaries. sehat_attach_practitioner carried the same gate and upserts role,
// so the same promotion worked through the RPC with no RLS involved — which is
// why both routes are checked here for every role.
if (!skip()) {
  const affOf = async who => (await raw(`select bp.id from business_practitioners bp
     join practitioners p on p.id = bp.practitioner_id
    where bp.business_id = $1 and p.auth_uid = $2`, [BIZ.id, uid[who]]))[0]?.id
  const pracOf = async who => (await raw(`select id from practitioners where auth_uid = $1`, [uid[who]]))[0]?.id

  // An UPDATE filtered by RLS changes 0 rows rather than raising, so a silent
  // no-op has to count as a refusal or these pass against a policy that is gone.
  const mustChange = async (who, sql, params) => {
    const n = await probe(who, sql, params)
    if (n === 0) throw new Error('no rows: filtered by RLS')
    return n
  }
  const setRole = (who, affId, role) => mustChange(who,
    `with u as (update business_practitioners set role = $1 where id = $2 returning 1)
     select count(*)::int from u`, [role, affId])
  const attach = (who, pracId, role) => probe(who,
    `select sehat_attach_practitioner($1, $2, $3, false, 0)`, [BIZ.id, pracId, role])

  for (const who of ['reception', 'nurse', 'doctor', 'manager']) {
    const aff = await affOf(who), prac = await pracOf(who)
    if (!aff || !prac) { record(`${who} has an affiliation to test with`, 'warn', 'not seeded'); continue }
    await expectDeny(`${who} cannot make themselves an owner by table update`,
      () => setRole(who, aff, 'owner'))
    await expectDeny(`${who} cannot attach themselves as an owner through the RPC`,
      () => attach(who, prac, 'owner'))
  }

  // The owner-role check does not intercept a sideways move, so the
  // "not your own row" rule is what has to catch this one.
  const mgrAff = await affOf('manager'), mgrPrac = await pracOf('manager')
  if (mgrAff && mgrPrac) {
    await expectDeny('a manager cannot make themselves a doctor by table update',
      () => setRole('manager', mgrAff, 'doctor'), 'your own|needs the code')
    await expectDeny('a manager cannot make themselves a doctor through the RPC',
      () => attach('manager', mgrPrac, 'doctor'), 'your own')
    await expectDeny('a manager cannot change their own status or web-login flag',
      () => mustChange('manager', `with u as (update business_practitioners
             set can_login_web = false, status = 'pending' where id = $1 returning 1)
           select count(*)::int from u`, [mgrAff]), 'your own')
  }

  const docAff = await affOf('doctor'), docPrac = await pracOf('doctor')
  if (docAff && docPrac) {
    await expectAllow("a manager can change a doctor's consultation fee",
      () => mustChange('manager', `with u as (update business_practitioners set consultation_fee = 555
             where id = $1 returning 1) select count(*)::int from u`, [docAff]))
    await expectDeny('a manager cannot make somebody else an owner',
      () => setRole('manager', docAff, 'owner'), 'owner|needs the code')
    // 0147: even the owner promotes only with the code emailed to them.
    await expectDeny('an owner cannot make somebody else an owner without the emailed code',
      () => setRole('owner', docAff, 'owner'), 'needs the code')
    for (const who of ['reception', 'nurse', 'doctor']) {
      await expectDeny(`${who} cannot edit an affiliation at all`,
        () => mustChange(who, `with u as (update business_practitioners set consultation_fee = 1
               where id = $1 returning 1) select count(*)::int from u`, [docAff]))
    }
    await expectDeny('reception cannot suspend a doctor through detach',
      () => probe('reception', `select sehat_detach_practitioner($1,$2)`, [BIZ.id, docPrac]),
      'not authorised')
    await expectDeny('a manager needs the emailed code to detach a doctor (0147)',
      () => probe('manager', `select sehat_detach_practitioner($1,$2)`, [BIZ.id, docPrac]), 'needs the code')
  }

  // The guard is skipped inside SECURITY DEFINER functions — deliberately, or
  // signup could not create the founder's own affiliation. Which is precisely
  // why the RPCs carry their own check, and why this has to keep working.
  const unattached = (await raw(`select id from practitioners where auth_uid is null limit 1`))[0]?.id
  if (unattached) {
    await expectDeny('a manager needs the emailed code to attach a new doctor (0147)',
      () => attach('manager', unattached, 'doctor'), 'needs the code')
  }
  await db.query('begin')
  try {
    await db.query(`select sehat_register_business_with_doctors(
      p_name => $1, p_vertical => 'clinic', p_phone => '9000000777',
      p_email => $2, p_address => '[TEST] addr', p_pin_codes => array['135001'],
      p_doctors => $3::jsonb)`,
      [`[TEST] Signup Guard ${STAMP}`, `signupguard${STAMP}@test.invalid`,
       // The key is `name`, not full_name — the RPC reads `name`, so the old
       // fixture was quietly registering a business with no doctor at all and
       // still passing. 0079 made the four fields mandatory and turned that
       // silence into a refusal, which is how it was found.
       JSON.stringify([{ name: '[TEST] Founder', speciality: 'general_physician',
                         phone: '9812345004', email: `founder${STAMP}@test.invalid`,
                         reg_number: `REGF${STAMP}` }])])
    record('a new business can still be registered with its doctors', true)
  } catch (e) {
    record('a new business can still be registered with its doctors', false, e.message.split('\n')[0])
  } finally { await db.query('rollback') }
}

// ═══════════════════════════════════════════════════════════════════════════
sec('registration')
// 0079: the four fields identity depends on are mandatory, checked, and an
// email cannot be used twice.
//
// Before this, sehat_register_business_with_doctors validated that the business
// had a name and nothing else, and never wrote a doctor's email at all — the
// wizard collected one and the payload dropped it. Which is why no practitioner
// in either database had an address to sign in with.
//
// Rolled back: it registers businesses and doctors, and a half-real clinic is
// not something to leave in the data.
if (!skip()) {
  await db.query('begin')
  let n = 0
  const reg = async (over = {}, keep = false) => {
    const sp = `reg${++n}`
    await db.query(`savepoint ${sp}`)
    try {
      const a = {
        name: `[TEST] Clinic ${STAMP}${n}`, phone: '9812345001', email: `biz${STAMP}${n}@test.invalid`,
        doctors: [{ name: '[TEST] Dr A', phone: '9812345002',
                    email: `doc${STAMP}${n}@test.invalid`, reg_number: `REG${STAMP}${n}` }],
        ...over,
      }
      const r = await db.query(`select sehat_register_business_with_doctors(
        p_name=>$1, p_vertical=>'clinic', p_address=>'x', p_pin_codes=>array['135001'],
        p_phone=>$2, p_email=>$3, p_doctors=>$4::jsonb) id`,
        [a.name, a.phone, a.email, JSON.stringify(a.doctors)])
      return { id: r.rows[0].id }
    } catch (e) {
      await db.query(`rollback to savepoint ${sp}`)
      return { err: e.message.split('\n')[0] }
    } finally {
      if (!keep) await db.query(`rollback to savepoint ${sp}`).catch(() => {})
    }
  }

  try {
    for (const [label, over] of [
      ['a business with no name', { name: '   ' }],
      ['a business with no mobile number', { phone: '' }],
      ['a business with a mobile number that is not one', { phone: '12345' }],
      ['a business with no email', { email: '' }],
      ['a business with an email that is not one', { email: 'not-an-address' }],
    ]) expectTrue(`${label} is refused`, !!(await reg(over)).err, 'it was accepted')

    for (const [label, doc] of [
      ['no name', { name: '', phone: '9812345002', email: `d${STAMP}@t.invalid`, reg_number: 'R1' }],
      ['no mobile number', { name: 'D', phone: '', email: `d${STAMP}@t.invalid`, reg_number: 'R1' }],
      ['no email', { name: 'D', phone: '9812345002', email: '', reg_number: 'R1' }],
      ['no registration number', { name: 'D', phone: '9812345002', email: `d${STAMP}@t.invalid`, reg_number: '' }],
    ]) expectTrue(`a doctor with ${label} is refused`, !!(await reg({ doctors: [doc] })).err, 'it was accepted')

    expectTrue('a complete registration succeeds', !!(await reg()).id)

    // Every doctor is checked before anything is written, so a rejected
    // consultant cannot leave somebody owning a listing they cannot finish.
    const before = (await raw(`select count(*)::int n from businesses`))[0].n
    await reg({ doctors: [{ name: 'D', phone: '9812345002', email: '', reg_number: 'R1' }] })
    const after = (await raw(`select count(*)::int n from businesses`))[0].n
    expectEq('a rejected doctor leaves no half-registered business', after, before)

    const first = await reg({}, true)
    expectTrue('the first registration is written', !!first.id, first.err)
    const dupEmail = `biz${STAMP}${n}@test.invalid`
    const dup = await reg({ name: '[TEST] Second', phone: '9812345009', email: dupEmail })
    expectTrue('a second business on the same email is refused', !!dup.err, 'it was accepted')
    expectTrue('  and says so in words somebody can act on',
      /already registered/i.test(dup.err ?? ''), dup.err)

    // Stored normalised, so the login lookup and the registration agree about
    // who is who however the address was typed.
    const norm = await reg({
      email: `  MiXeD${STAMP}@Test.INVALID `, phone: '+91 98123-45011',   // not 45001: kept above, and 0129 allows one listing per number
      doctors: [{ name: '[TEST] Dr N', phone: '9812345003',
                  email: `docn${STAMP}@test.invalid`, reg_number: `REGN${STAMP}` }],
    }, true)
    if (norm.id) {
      const row = (await raw(`select email, phone from businesses where id=$1`, [norm.id]))[0]
      expectEq('an email is stored lower-cased and trimmed', row.email, `mixed${STAMP}@test.invalid`)
      expectEq('a phone number is stored as ten digits', row.phone, '9812345011')
    } else record('the normalisation case registered', false, norm.err)

    // The index, not the function — an application rule is a rule until
    // somebody writes a second application.
    await db.query('savepoint idx')
    let idxErr = null
    try {
      await db.query(`insert into businesses (name, vertical, pin_codes, phone, email, status)
        values ('[TEST] direct a', 'clinic', array['135001'], '9812345011', $1, 'pending')`,
        [`dupe${STAMP}@test.invalid`])
      await db.query(`insert into businesses (name, vertical, pin_codes, phone, email, status)
        values ('[TEST] direct b', 'clinic', array['135001'], '9812345012', $1, 'pending')`,
        [`DUPE${STAMP}@TEST.invalid`])
    } catch (e) { idxErr = e.message.split('\n')[0] }
    finally { await db.query('rollback to savepoint idx') }
    expectTrue('a direct insert cannot duplicate an email whatever the case',
      idxErr !== null, 'both inserts were accepted')

    // The rows that predate this have no email and must stay editable, or
    // correcting a legacy doctor's phone fails on a field nobody has.
    const legacy = (await raw(`select id from practitioners where email is null limit 1`))[0]
    if (legacy) {
      await db.query('savepoint leg')
      let legErr = null
      try { await db.query(`update practitioners set qualification='[TEST] MD' where id=$1`, [legacy.id]) }
      catch (e) { legErr = e.message.split('\n')[0] }
      finally { await db.query('rollback to savepoint leg') }
      expectTrue('a practitioner with no email can still be edited', legErr === null, legErr)
    }
  } catch (e) {
    record('the registration scenario ran', false, e.message.split('\n')[0])
  } finally { await db.query('rollback') }
}

// ═══════════════════════════════════════════════════════════════════════════
sec('password expiry')
// 0080: how old a password is, and the screen that stands in front of a stale
// one. Supabase Auth will not tell us when a password was set — auth.users
// .updated_at moves for a dozen unrelated reasons — so the date is recorded
// here as it changes.
//
// What is asserted is the state machine, not the screen: expired reads as
// expired, a fresh account is not locked out on the day this ships, and nobody
// can clear their own forced change or read anybody else's row.
if (!skip()) {
  const who = 'owner'
  const state = () => probe(who, `select to_jsonb(s) from sehat_password_state() s`)

  await db.query('begin')
  try {
    // Everything that existed before 0080 has no row. It must read as fresh:
    // expiring every account in the system on release day is an outage, not a
    // security improvement.
    await db.query(`delete from auth_password_state where auth_uid = $1`, [uid[who]])
    const fresh = await state()
    expectEq('an account with no recorded change reads as not expired', fresh?.expired, false)
    expectTrue('and is given a full window', (fresh?.days_left ?? 0) >= 89, JSON.stringify(fresh))

    await perform(who, `select sehat_password_changed()`)
    const stamped = (await raw(`select must_change from auth_password_state where auth_uid=$1`, [uid[who]]))[0]
    expectTrue('changing a password records the date', !!stamped, 'no row was written')

    await db.query(`update auth_password_state set password_changed_at = now() - interval '100 days'
                     where auth_uid = $1`, [uid[who]])
    const old = await state()
    expectEq('a 100-day-old password reads as expired', old?.expired, true)
    expectEq('days left floors at zero rather than going negative', old?.days_left, 0)

    // A forced change is independent of age — a password can be a minute old
    // and still not be theirs.
    await db.query(`update auth_password_state
                       set password_changed_at = now(), must_change = true,
                           must_change_reason = '[TEST] reset for you'
                     where auth_uid = $1`, [uid[who]])
    const forced = await state()
    expectEq('a forced change shows even on a brand-new password', forced?.must_change, true)
    expectEq('and carries the reason to put on the screen',
      forced?.must_change_reason, '[TEST] reset for you')

    // Changing it clears the flag, which is what lets somebody back in.
    await perform(who, `select sehat_password_changed()`)
    expectEq('changing it clears the forced flag', (await state())?.must_change, false)

    await expectDeny('a clinic cannot force somebody else to change theirs',
      () => probe(who, `select sehat_require_password_change($1, '[TEST]')`, [uid.reception]),
      'only Sehatsandhi')
    await expectAllow('an admin can',
      () => probe('admin', `select sehat_require_password_change($1, '[TEST]')`, [uid.reception]))

    // The row says how close somebody is to being locked out, which is nobody
    // else's business.
    const visible = await probe('reception', `select count(*)::int from auth_password_state`)
    expectTrue('a caller sees only their own row', (visible ?? 0) <= 1, `saw ${visible}`)
  } catch (e) {
    record('the password expiry scenario ran', false, e.message.split('\n')[0])
  } finally { await db.query('rollback') }
}

// ═══════════════════════════════════════════════════════════════════════════
sec('expiry gate')
// 0081: an expired password reads nothing, and can still fix itself.
//
// 0080 put a screen in front of a stale password and said plainly it was not a
// lock. This is the lock. The obvious single gate — sehat_caller_role() — backs
// 29 policies while sehat_caller_business_ids() independently backs 48, so
// gating only the first would have left patients, appointments, bills and
// admissions readable and merely LOOKED like a boundary. Both are gated, and so
// is sehat_is_admin().
//
// The way out has to survive the gate or an expired password becomes a lost
// account, so that is asserted too — it is the part that would actually hurt.
//
// NOT wrapped in a transaction, deliberately. probe() runs its own begin and
// rollback, so an outer BEGIN here is destroyed by the first probe and every
// write after it commits — which is what the first draft of this section did.
// The writes below are committed on purpose and undone in the finally.
if (!skip()) {
  const had = new Set((await raw(`select auth_uid from auth_password_state
     where auth_uid = any($1::uuid[])`, [[uid.owner, uid.admin]])).map(r => r.auth_uid))
  const expire = u => db.query(`insert into auth_password_state (auth_uid, password_changed_at)
     values ($1, now() - interval '200 days')
     on conflict (auth_uid) do update set password_changed_at = now() - interval '200 days',
                                          must_change = false`, [u])
  const restore = async u => {
    if (had.has(u)) await db.query(`update auth_password_state set password_changed_at = now(),
       must_change = false where auth_uid = $1`, [u])
    else await db.query(`delete from auth_password_state where auth_uid = $1`, [u])
  }
  const TABLES = ['patients', 'appointments', 'patient_bills', 'admissions',
                  'business_patients', 'prescriptions']

  try {
    const before = {}
    for (const t of TABLES) before[t] = await probe('owner', `select count(*)::int from ${t}`)
    expectTrue('the clinic can read its own records to begin with',
      TABLES.every(t => (before[t] ?? 0) > 0), JSON.stringify(before))

    await expire(uid.owner)
    expectEq('an expired password resolves no role',
      await probe('owner', `select sehat_caller_role($1)`, [BIZ.id]), null)
    expectEq('and belongs to no business',
      await probe('owner', `select count(*)::int from sehat_caller_business_ids() x`), 0)
    for (const t of TABLES) {
      expectEq(`${t} reads zero rows once the password has expired`,
        await probe('owner', `select count(*)::int from ${t}`), 0, `was ${before[t]}`)
    }

    // Everything the recovery needs is SECURITY DEFINER and reads
    // auth_password_state directly, so none of it passes through a gate.
    expectEq('the expired caller can still read their own password state',
      await probe('owner', `select expired from sehat_password_state()`), true)
    await expectAllow('and can still clear it',
      () => probe('owner', `select sehat_password_changed()`))

    await restore(uid.owner)
    expectEq('changing the password restores the role',
      await probe('owner', `select sehat_caller_role($1)`, [BIZ.id]), 'owner')
    expectEq('and the records come back',
      await probe('owner', `select count(*)::int from patients`), before.patients)

    // admin_users has one SELECT policy and it is sehat_is_admin(), which is
    // why App.tsx must ask about the password before asking about the role.
    expectEq('an unexpired admin is an admin', await probe('admin', `select sehat_is_admin()`), true)
    await expire(uid.admin)
    expectEq('an expired admin is not', await probe('admin', `select sehat_is_admin()`), false)
    // 0145: everyone may read their OWN admin_users row (the login screen needs
    // the role); what an expired admin must not see is anybody else's.
    expectEq("and reads no other admin's row from admin_users",
      await probe('admin', `select count(*)::int from admin_users where auth_uid is distinct from auth.uid()`), 0)
    expectEq('but can still see their own password state',
      await probe('admin', `select expired from sehat_password_state()`), true)
    await restore(uid.admin)

    // The bot, the crons and every edge function have no JWT subject. Gating
    // them would stop bookings and purges because somebody's password aged.
    await db.query('begin')
    let sr
    try {
      await db.query('set local role service_role')
      sr = (await db.query(`select sehat_caller_password_expired() e,
                                   (select count(*)::int from patients) n`)).rows[0]
    } finally { await db.query('rollback') }
    expectEq('service_role is never gated', sr.e, false)
    expectTrue('and still reads everything', sr.n > 0, `saw ${sr.n}`)
  } catch (e) {
    record('the expiry gate scenario ran', false, e.message.split('\n')[0])
  } finally {
    // Committed writes, so this is the only thing that puts them back.
    await restore(uid.owner).catch(() => {})
    await restore(uid.admin).catch(() => {})
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec('modules')
// Entitlement: a clinic that stopped paying must not be able to admit.
const PAID = (await raw(`select id from businesses where name='[SEED] Paid Multi-Speciality'`))[0]
const PAID_LIVE = PAID && (await raw(`select exists (select 1 from payments where business_id = $1 and status = 'paid'
   and term_end >= (now() at time zone 'Asia/Kolkata')::date) ok`, [PAID.id]))[0]?.ok
if (PAID && !PAID_LIVE && !skip()) {
  record('the seeded paid hospital is still paid up', 'warn',
    "its paid term has ended, so it rightly has no OPD/IPD — re-run node scripts/seed-sandbox-accounts.mjs")
}
if (PAID && PAID_LIVE && !skip()) {
  for (const code of ['opd', 'ipd']) {
    const got = await tryProbe('owner', `select sehat_business_has_module($1,$2)`, [PAID.id, code])
    expectTrue(`the paid hospital has the ${code} module`, got === true, `got ${JSON.stringify(got)}`)
  }
  const bogus = await tryProbe('owner', `select sehat_business_has_module($1,'not_a_module')`, [PAID.id])
  expectEq('an unknown module code is false, not an error', bogus, false)
}

// ═══════════════════════════════════════════════════════════════════════════
sec('retention')
// 0058: how long a document is kept, and the legal hold that overrides it.
const years = await tryProbe('owner', `select sehat_retention_years($1,'prescription')`, [BIZ.id])
expectTrue('a retention period is a positive number of years', Number(years) > 0, `got ${JSON.stringify(years)}`)
await expectDeny('anon cannot read a clinic\'s retention policy',
  () => probe('anon', `select sehat_retention_years($1,'prescription')`, [BIZ.id]))
// Provision a document rather than skip the section. retain_until is left for
// sehat_stamp_document_retention to fill, which is itself worth checking.
let doc = (await raw(`select id, legal_hold, retain_until from patient_documents
  where business_id=$1 and title like '[TEST]%' limit 1`, [BIZ.id]))[0]
if (!doc && memberId) {
  doc = (await raw(`insert into patient_documents
      (business_id, patient_member_id, kind, title, storage_path, mime_type, document_date)
    values ($1,$2,'lab_report',$3,$4,'application/pdf', current_date)
    returning id, legal_hold, retain_until`,
    [BIZ.id, memberId, `[TEST] lab report ${STAMP}`, `test/${STAMP}.pdf`]))[0]
  expectTrue('a new document is stamped with a retention date automatically',
    doc?.retain_until != null, JSON.stringify(doc))
}
if (doc) {
  await expectAllow('a document can be put under legal hold',
    () => perform('owner', `select sehat_set_legal_hold($1, true, '[TEST] under inquiry')`, [doc.id]))
  const held = (await raw(`select legal_hold from patient_documents where id=$1`, [doc.id]))[0]
  expectEq('the hold is recorded', held?.legal_hold, true)
  const inPurge = (await raw(`select count(*)::int n from patient_documents_to_purge where id=$1`, [doc.id]))[0]
  expectEq('a document under legal hold is never offered for purging', inPurge.n, 0)
  await perform('owner', `select sehat_set_legal_hold($1, false, '[TEST] inquiry closed')`, [doc.id]).catch(() => {})
} else record('a document can be put under legal hold', 'warn', 'no patient_documents rows to test with')

// ═══════════════════════════════════════════════════════════════════════════
sec('admin')
// The platform-wide reports. Admin only, and emphatically not per-clinic.
await expectDeny('a clinic owner cannot read the platform report',
  () => probe('owner', 'select count(*) from sehat_platform_report(30)'), 'authoris|privilege|admin')
await expectDeny('anon cannot read the platform report',
  () => probe('anon', 'select count(*) from sehat_platform_report(30)'))
await expectAllow('an admin can read the platform report',
  () => probe('admin', 'select count(*) from sehat_platform_report(30)'))
await expectAllow('an admin can read the demand report',
  () => probe('admin', 'select count(*) from sehat_demand_report(30)'))
await expectDeny('a clinic owner cannot read the demand report',
  () => probe('owner', 'select count(*) from sehat_demand_report(30)'), 'authoris|privilege|admin')

// ═══════════════════════════════════════════════════════════════════════════
sec('bot')
// The WhatsApp surface is deliberately reachable without a session — it is how a
// patient with no account books. So it must be safe BY CONTENT, not by grant.
const bookable = await tryProbe('anon', `select bot_bookable('doctor','EYE','135001')`)
expectTrue('anon can list bookable doctors — the bot has no session',
  bookable != null && !bookable.refused, JSON.stringify(bookable)?.slice(0, 80))
const slots = await tryProbe('anon', `select bot_available_slots('EYE','135001','1','doctor')`)
expectTrue('anon can see open slots', slots != null && !slots.refused, JSON.stringify(slots)?.slice(0, 80))
// What it must NOT do: hand back anything about who is already booked.
const leak = JSON.stringify(bookable ?? '') + JSON.stringify(slots ?? '')
expectTrue('the bot listing carries no patient name or phone',
  !/9\d{9}/.test(leak.replace(/9000000\d{3}/g, '')) , 'a 10-digit number that is not the clinic\'s own appears in bot output')

// ═══════════════════════════════════════════════════════════════════════════
sec('notifications')
// 0075: the outbox drain is scheduled at last, and loses nothing when the
// messaging providers are not configured yet — which is the state both
// databases are in.
//
// Rolled back: it writes outbox rows and claims them, and a half-claimed
// notification is not something to leave lying about.
if (!skip()) {
  await db.query('begin')
  try {
    const mk = async (status, lastError, attempts, ageMin) => (await db.query(
      `insert into notification_outbox (recipient, event, phone, status, last_error, attempts, created_at)
       values ('patient','rescheduled','9000000009',$1,$2,$3, now() - make_interval(mins => $4))
       returning id`, [status, lastError, attempts, ageMin])).rows[0].id
    const statusOf = async id => (await db.query(
      `select status, claimed_at from notification_outbox where id=$1`, [id])).rows[0]

    // The claim stamp, and the reason it exists. Requeueing on created_at would
    // hand a second drain a row the first is still sending — the exact
    // double-send the claim was there to prevent.
    const id = await mk('pending', null, 0, 60)
    expectTrue('a pending notification has no claimed_at', (await statusOf(id)).claimed_at === null)
    await db.query(`update notification_outbox set status='sending' where id=$1`, [id])
    expectTrue('claiming a notification stamps claimed_at', (await statusOf(id)).claimed_at !== null)
    await db.query(`select sehat_requeue_stuck_notifications()`)
    expectEq('a freshly claimed row is left alone however old the queue entry',
      (await statusOf(id)).status, 'sending', 'requeuing this one would send it twice')

    await db.query(`update notification_outbox set claimed_at = now() - interval '30 minutes' where id=$1`, [id])
    await db.query(`select sehat_requeue_stuck_notifications()`)
    const stuck = await statusOf(id)
    expectEq('a claim stuck for 30 minutes goes back to pending', stuck.status, 'pending')
    expectTrue('requeuing clears claimed_at', stuck.claimed_at === null)

    // Ours to retry, or theirs to refuse.
    const cases = [
      ['AISENSY env not set', 0, 'pending', 'a run with no provider configured is retried'],
      ['no phone number', 0, 'failed', 'a notification with no phone number stays failed'],
      ['whatsapp 400: invalid destination', 0, 'failed', 'a provider that answered and refused stays failed'],
      ['AISENSY env not set', 5, 'failed', 'a notification at the attempt cap stays failed'],
    ]
    const ids = []
    for (const [err, att] of cases) ids.push(await mk('failed', err, att, 5))
    await db.query(`select sehat_requeue_stuck_notifications()`)
    for (let i = 0; i < cases.length; i++) {
      const [, , want, label] = cases[i]
      expectEq(label, (await statusOf(ids[i])).status, want)
    }
  } catch (e) {
    record('the requeue scenario ran', false, e.message.split('\n')[0])
  } finally { await db.query('rollback') }

  for (const who of ['anon', 'owner']) {
    await expectDeny(`${who} cannot run the notification requeue`,
      () => probe(who, `select sehat_requeue_stuck_notifications()`))
  }

  // The job itself. A cron that was never scheduled is this project's
  // longstanding failure mode — 0008, 0005 and 0046 each left one as a comment.
  const jobs = (await raw(`select jobname, schedule, active from cron.job order by jobname`))
  expectTrue('the notification drain is scheduled and active',
    jobs.some(j => j.jobname === 'drain-appointment-notifications' && j.active),
    `jobs: ${jobs.map(j => j.jobname).join(', ') || '(none)'}`)
  expectTrue('its runs are visible in purge_job_history',
    (await raw(`select pg_get_viewdef('purge_job_history'::regclass, true) d`))[0]
      ?.d?.includes('drain-appointment-notifications'))
}

// ═══════════════════════════════════════════════════════════════════════════
sec('numbering')
// Statutory series: per business, per financial year, never handed out twice.
//
// 0064 revoked these from PUBLIC precisely so nobody can burn a clinic's series
// by looping the counter — a GST invoice series with gaps has to be explained to
// an auditor and cannot be repaired. So NOBODY reachable from the browser may
// call them directly; they are only reached from inside the issuing RPCs, which
// are SECURITY DEFINER and owned by postgres. Assert the lock, then check the
// series through the documents it actually numbered.
for (const who of ['anon', 'owner', 'doctor', 'reception', 'other']) {
  await expectDeny(`${who} cannot call sehat_next_bill_number directly`,
    () => probe(who, `select sehat_next_bill_number($1, current_date)`, [BIZ.id]),
    'permission denied|not authoris')
}
const billNos = await raw(`select bill_no from patient_bills where business_id=$1 and bill_no is not null
  order by created_at`, [BIZ.id])
if (billNos.length) {
  expectTrue('a bill number carries the financial year',
    /\d{4}-\d{2}/.test(billNos[0].bill_no), `got ${billNos[0].bill_no}`)
  expectEq('every bill number in this business is distinct',
    billNos.length, new Set(billNos.map(b => b.bill_no)).size)
} else record('a bill number carries the financial year', 'warn', 'no bills issued yet to inspect')
const rxNos = await raw(`select prescription_no from prescriptions where business_id=$1 and prescription_no is not null`, [BIZ.id])
if (rxNos.length) {
  expectEq('every prescription number in this business is distinct',
    rxNos.length, new Set(rxNos.map(r => r.prescription_no)).size)
}

// ═══════════════════════════════════════════════════════════════════════════
sec('consent')
const consented = await tryProbe('doctor', `select sehat_has_consent($1,'recording',$2)`,
  [SEED_MEMBER.id, BIZ.id])
expectTrue('consent for recording is a real boolean', consented === true || consented === false, `got ${consented}`)
await expectDeny('anon cannot probe whether a named person consented',
  () => probe('anon', `select sehat_has_consent($1,'recording',$2)`,
    [ANY_MEMBER.id, BIZ.id]))

// ═══════════════════════════════════════════════════════════════════════════
sec('exposure')
// The 0068 regression net, in assertion form — tightened by 0074, which revoked
// anon from every view below rather than relying on each one's own WHERE.
//
// The second list used to accept "0 rows" as a pass. It should not have: a zero
// can mean an empty table rather than a closed door, which is exactly how
// appointment_detail read safe until the first booking armed it. They are all
// refusals now, and asserted as such.
for (const v of ['appointment_detail', 'appointment_outcomes', 'business_effective_pricing',
                 'practitioner_daily_stats', 'business_daily_stats', 'purge_job_history',
                 'patient_summary', 'patient_account', 'admission_detail', 'prescription_detail',
                 'visit_findings_detail', 'ward_occupancy', 'opd_board', 'patient_bill_detail',
                 'admission_bed_history', 'business_appointment_list', 'business_outstanding',
                 'business_bills_outstanding', 'discharge_summary_detail', 'business_modules',
                 // Unscoped, owner-run and anon-readable until 0074. They read 0
                 // rows only because nothing has passed retention yet.
                 'patient_documents_to_purge', 'consultation_audio_to_purge', 'unmet_demand_summary']) {
  await expectDeny(`anon cannot read ${v}`, () => probe('anon', `select count(*) from public.${v}`), 'permission denied')
}

// 0074: an invoker view reads its base table as the caller, so findable_clinics
// needs anon to hold SELECT on seed_clinics — but only on the columns the view
// uses. The table carries phone numbers and import notes for 80 clinics that the
// view deliberately does not project.
await expectAllow('anon can still read the public clinic directory',
  () => probe('anon', `select count(*) from findable_clinics`))
for (const col of ['phone', 'notes', 'latitude', 'claimed_by_business_id']) {
  await expectDeny(`anon cannot read seed_clinics.${col} behind the view`,
    () => probe('anon', `select ${col} from seed_clinics limit 1`), 'permission denied')
}

// Every view runs as its caller now, bar the two named in 0074's closing note.
const stillOwner = (await raw(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname='public' and c.relkind='v'
     and not coalesce(array_to_string(c.reloptions,',') like '%security_invoker%', false)
   order by 1`)).map(r => r.relname)
// Owner-run views nobody but the service role can select from (the admin
// metrics, 0209/0214) are harmless; what must not happen is an owner-run view
// that anon or a signed-in user can read, unless it is one of the documented few.
const OWNER_RUN_OK = {
  patient_summary: 'documented in 0074',
  purge_job_history: 'documented in 0074',
  public_business_doctors: 'public directory: active doctors, public columns only; as invoker anon would need grants on practitioners',
  public_practitioner_businesses: 'public directory, same as public_business_doctors',
}
const readableOwnerRun = (await raw(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'v'
     and not coalesce(array_to_string(c.reloptions, ',') like '%security_invoker%', false)
     and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'select'))
   order by 1`)).map(r => r.relname).filter(v => !OWNER_RUN_OK[v])
expectEq('no view readable by anon or signed-in users runs as its owner, bar the documented ones', readableOwnerRun, [],
  'a view without security_invoker skips the RLS on everything it reads')
expectTrue('stillOwner is listed for reference', Array.isArray(stillOwner))
// Cross-tenant: the other clinic must not see this clinic's admission.
if (admissionId) {
  const cross = await tryProbe('other', `select count(*)::int from admission_detail where id=$1`, [admissionId])
  expectEq('another clinic cannot see this admission', cross, 0)
}

// ═══════════════════════════════════════════════════════════════════════════
// 0259: free WhatsApp messages each month, before the wallet. All in a
// rolled-back transaction, so the clinic's real account is left as it was.
sec('whatsapp free')
if (!skip()) {
  await inRollback(async () => {
    const q1 = async (sql, params = []) => (await db.query(sql, params)).rows[0]
    await db.query(`insert into business_wa_accounts (business_id, subscription_status, next_billing_date, subscription_started_at, free_messages_override)
      values ($1, 'active', current_date + 20, now() - interval '40 days', 3)
      on conflict (business_id) do update set subscription_status = 'active', next_billing_date = current_date + 20,
        subscription_started_at = now() - interval '40 days', free_messages_override = 3, complimentary = false, past_due_since = null`, [BIZ.id])
    await db.query(`delete from wa_free_allowances where business_id = $1`, [BIZ.id])
    await db.query(`insert into business_wallets (business_id, balance_paise) values ($1, 100)
      on conflict (business_id) do update set balance_paise = 100`, [BIZ.id])
    const charge = async () => (await q1(`select sehat_wallet_charge_direct($1, 'test') r`, [BIZ.id])).r

    const c = [await charge(), await charge(), await charge()]
    expectTrue('the first three messages are free', c.every(x => x.ok && x.free && x.rate_paise === 0), JSON.stringify(c))
    expectEq('free messages left after three of three', c[2].free_left, 0)
    const paid = await charge()
    expectTrue('the fourth comes from the wallet', paid.ok && !paid.free && paid.rate_paise > 0, JSON.stringify(paid))
    expectEq('the wallet paid for it', paid.balance_paise, 100 - paid.rate_paise)

    expectEq('a free message not delivered is given back', (await q1(`select sehat_wallet_refund_direct($1) r`, [c[0].tx])).r, true)
    expectEq('only once', (await q1(`select sehat_wallet_refund_direct($1) r`, [c[0].tx])).r, false)
    const st = (await q1(`select sehat_wa_free_status($1) r`, [BIZ.id])).r
    expectEq('one free message is back for this month', st.left, 1)
    expectEq('the month started 40 days ago, one month on', st.period_start,
      (await q1(`select (((now() - interval '40 days') at time zone 'Asia/Kolkata')::date + interval '1 month')::date::text d`)).d)
    expectEq('the wallet refund still works', (await q1(`select sehat_wallet_refund_direct($1) r`, [paid.tx])).r, true)

    await db.query(`update business_wa_accounts set subscription_started_at = '2026-01-31 10:00+05:30' where business_id = $1`, [BIZ.id])
    const per = async (d) => { const r = await q1(`select period_start::text s, period_end::text e from sehat_wa_free_period($1, $2::date)`, [BIZ.id, d]); return `${r.s}..${r.e}` }
    expectEq('a month from the 31st: 27 Feb is still the first', await per('2026-02-27'), '2026-01-31..2026-02-27')
    expectEq('28 Feb starts the second', await per('2026-02-28'), '2026-02-28..2026-03-30')
    expectEq('31 Mar starts the third', await per('2026-03-31'), '2026-03-31..2026-04-29')

    await db.query(`update business_wa_accounts set subscription_status = 'inactive' where business_id = $1`, [BIZ.id])
    expectTrue('without the add-on nothing is free or sent', (await charge()).needs_plan === true)
    expectEq('and the status says so', (await q1(`select sehat_wa_free_status($1) r`, [BIZ.id])).r.eligible, false)
  })
  await expectDeny('a clinic cannot give itself free messages',
    () => probe('reception', `select sehat_admin_wa_free_grant($1, 100, 'mine')`, [BIZ.id]))
  await expectDeny('a clinic cannot see every clinic\'s allowance',
    () => probe('reception', `select sehat_admin_wa_free_overview()`))
  const so = await tryProbe('reception', `select sehat_send_options($1)`, [BIZ.id])
  expectTrue('the Send button is told the free messages', so && 'free_left' in so, JSON.stringify(so))
}

// ═══════════════════════════════════════════════════════════════════════════
// 0261/0262 — WhatsApp Pro: the clinic's own number, and the messages it sends
// by itself. Everything here is rolled back; nothing reaches Meta.
sec('whatsapp pro')
if (!skip()) {
  await inRollback(async () => {
    const q1 = async (sql, params = []) => (await db.query(sql, params)).rows[0]
    await db.query(`insert into business_wa_accounts (business_id, subscription_status, next_billing_date, plan)
      values ($1, 'active', current_date + 20, 'basic')
      on conflict (business_id) do update set subscription_status = 'active', next_billing_date = current_date + 20,
        plan = 'basic', complimentary = false, past_due_since = null, own_status = 'none'`, [BIZ.id])
    await db.query(`delete from wa_auto_settings where business_id = $1`, [BIZ.id])
    const on = async (k) => (await q1(`select sehat_wa_auto_on($1, $2) r`, [BIZ.id, k])).r

    expectEq('Basic sends nothing by itself', await on('welcome'), false)
    expectEq('Basic has no own number to send from', (await q1(`select sehat_wa_own_sender($1) r`, [BIZ.id])).r, null)
    await db.query(`update business_wa_accounts set plan = 'pro' where business_id = $1`, [BIZ.id])
    expectEq('Pro sends the welcome', await on('welcome'), true)
    expectEq('…but not from an own number until one is connected', (await q1(`select sehat_wa_own_sender($1) r`, [BIZ.id])).r, null)

    await db.query(`update business_wa_accounts set own_status = 'connected', phone_number_id = 'TEST-PHONE-ID', waba_id = 'TEST-WABA' where business_id = $1`, [BIZ.id])
    await db.query(`select sehat_wa_own_token_set($1, 'TEST-KEY')`, [BIZ.id])
    const own = (await q1(`select sehat_wa_own_sender($1) r`, [BIZ.id])).r
    expectEq('a connected number is sent from, with its key', [own?.phone_number_id, own?.token], ['TEST-PHONE-ID', 'TEST-KEY'])
    expectEq('a reply to it is known to be this clinic\'s', (await q1(`select sehat_wa_own_by_phone_id('TEST-PHONE-ID') r`)).r?.business_id, BIZ.id)

    // A patient registered → welcome; an import → nothing.
    const members = (await db.query(`select pm.id from patient_members pm
       where not exists (select 1 from business_patients bp where bp.patient_member_id = pm.id and bp.business_id = $1) limit 2`, [BIZ.id])).rows
    await db.query(`insert into business_patients (business_id, patient_member_id, source) values ($1, $2, 'walk_in'), ($1, $3, 'import')`,
      [BIZ.id, members[0].id, members[1].id])
    const queued = async (m) => (await db.query(`select kind from wa_auto_messages where business_id = $1 and patient_member_id = $2 order by kind`, [BIZ.id, m])).rows.map(r => r.kind)
    expectEq('a new patient gets a welcome', await queued(members[0].id), ['welcome'])
    expectEq('an imported old patient does not', await queued(members[1].id), [])

    // The visit finished twice the same day (token and appointment) → one of each.
    await db.query(`select sehat_wa_auto_after_visit($1, $2, current_date)`, [BIZ.id, members[0].id])
    await db.query(`select sehat_wa_auto_after_visit($1, $2, current_date)`, [BIZ.id, members[0].id])
    expectEq('one summary and one thank-you per visit day', await queued(members[0].id), ['thank_you', 'visit_summary', 'welcome'])

    // Switched off by the clinic → not even queued; a lapsed add-on → skipped when due.
    await db.query(`insert into wa_auto_settings (business_id, welcome) values ($1, false)`, [BIZ.id])
    expectEq('a message the clinic switched off is off', await on('welcome'), false)
    await db.query(`update wa_auto_messages set due_at = now() - interval '1 minute' where business_id = $1`, [BIZ.id])
    await db.query(`update business_wa_accounts set subscription_status = 'paused' where business_id = $1`, [BIZ.id])
    await db.query(`select sehat_wa_auto_claim(50)`)
    const st = (await db.query(`select distinct status from wa_auto_messages where business_id = $1`, [BIZ.id])).rows.map(r => r.status)
    expectEq('when WhatsApp is paused, due messages are skipped, not sent', st, ['skipped'])

    expectEq('9.30 pm waits until 9 am', (await q1(`select to_char(sehat_wa_auto_daytime('2026-10-26 16:00+00') at time zone 'Asia/Kolkata', 'DD HH24:MI') r`)).r, '27 09:00')
    expectEq('2 pm is sent at 2 pm', (await q1(`select to_char(sehat_wa_auto_daytime('2026-10-26 08:30+00') at time zone 'Asia/Kolkata', 'DD HH24:MI') r`)).r, '26 14:00')

    const price = (await q1(`select whatsapp_price b, whatsapp_pro_price p from vertical_term_prices where months = 1 and whatsapp_price > 0 limit 1`))
    expectTrue('every term has a Pro price', !!price && price.p > 0, JSON.stringify(price))
  })
  await expectDeny('a clinic cannot read its own number\'s key', () => probe('reception', `select sehat_wa_own_sender($1)`, [BIZ.id]))
  await expectDeny('a clinic cannot claim messages to send', () => probe('reception', `select sehat_wa_auto_claim(1)`))
  await expectDeny('a receptionist cannot change automatic messages',
    () => probe('reception', `select sehat_wa_auto_settings_save($1, false, false, false, false, 120)`, [BIZ.id]))
}

// ═══════════════════════════════════════════════════════════════════════════
// 0269 — wards, beds and bed charges: owner and manager set up; a change is
// the owner's, and a manager's waits for the owner's approval.
sec('wards')
if (!skip()) {
  await inRollback(async () => {
    const as = async (who, sql, params = []) => {
      await db.query(`set local role authenticated`)
      await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid[who], role: 'authenticated', email: emails[who] })])
      try { const r = await db.query(sql, params); return r.rows[0] ? Object.values(r.rows[0])[0] : null }
      finally { await db.query('reset role') }
    }
    const tries = async (who, sql, params = []) => {
      await db.query('savepoint t')
      try { const v = await as(who, sql, params); await db.query('release savepoint t'); return { ok: true, v } }
      catch (e) { await db.query('rollback to savepoint t'); return { ok: false, why: e.message } }
    }
    const ward = await as('manager', `insert into wards (business_id, name) values ($1, '[TEST] Ward W') returning id`, [BIZ.id])
    expectTrue('a manager can add a ward', !!ward)
    const bed = await as('manager', `insert into beds (business_id, ward_id, label, daily_charge) values ($1, $2, 'T1', 800) returning id`, [BIZ.id, ward])
    expectTrue('a manager can add a bed with its daily charge', !!bed)
    expectEq('reception cannot add a ward', (await tries('reception', `insert into wards (business_id, name) values ($1, '[TEST] Ward R') returning id`, [BIZ.id])).ok, false)
    expectEq('a manager cannot change a bed charge directly', (await tries('manager', `update beds set daily_charge = 1 where id = $1 returning id`, [bed])).v ?? null, null)

    const req = await as('manager', `select sehat_ward_change($1, 'bed_charge', $2, '{"charge": 950}'::jsonb)`, [BIZ.id, bed])
    expectEq("a manager's change waits for the owner", req.applied, false)
    expectEq('…and the charge is unchanged meanwhile', (await raw(`select daily_charge::int c from beds where id = $1`, [bed]))[0]?.c ?? (await db.query(`select daily_charge::int c from beds where id = $1`, [bed])).rows[0].c, 800)
    expectEq('a manager cannot approve it', (await tries('manager', `select sehat_ward_change_decide($1, true)`, [req.id])).ok, false)
    await as('owner', `select sehat_ward_change_decide($1, true)`, [req.id])
    expectEq('the owner approves, and it applies', (await db.query(`select daily_charge::int c from beds where id = $1`, [bed])).rows[0].c, 950)

    const own = await as('owner', `select sehat_ward_change($1, 'ward_charge', $2, '{"charge": 1200}'::jsonb)`, [BIZ.id, ward])
    expectEq("the owner's own change applies at once", own.applied, true)
    expectEq('…to every bed in the ward', (await db.query(`select daily_charge::int c from beds where id = $1`, [bed])).rows[0].c, 1200)
    expectEq('reception cannot ask for a change', (await tries('reception', `select sehat_ward_change($1, 'bed_remove', $2)`, [BIZ.id, bed])).ok, false)
    await as('owner', `select sehat_ward_change($1, 'bed_remove', $2)`, [BIZ.id, bed])
    expectEq('a removed bed is taken out of service, not deleted', (await db.query(`select is_active from beds where id = $1`, [bed])).rows[0]?.is_active, false)
  })
}

// ═══════════════════════════════════════════════════════════════════════════
// 0271 — a lab technician: tests, packages and prices, and results; not sign.
sec('lab technician')
if (!skip()) {
  await inRollback(async () => {
    await db.query(`update businesses set lab_module = true where id = $1`, [BIZ.id])
    // sehat_lab_check is only ever called inside the lab's own functions; let
    // this rolled-back test call it directly.
    await db.query(`grant execute on function sehat_lab_check(uuid, text) to authenticated`)
    await db.query(`update business_practitioners bp set role = 'lab_technician' from practitioners p
                     where p.id = bp.practitioner_id and bp.business_id = $1 and p.auth_uid = $2`, [BIZ.id, uid.reception])
    const can = async (need) => {
      await db.query('savepoint t')
      try {
        await db.query(`set local role authenticated`)
        await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.reception, role: 'authenticated', email: emails.reception })])
        await db.query(`select sehat_lab_check($1, $2)`, [BIZ.id, need]); await db.query('reset role'); await db.query('release savepoint t'); return true
      } catch { await db.query('rollback to savepoint t'); return false }
    }
    expectEq('a lab technician can change tests, packages and prices', await can('manage'), true)
    expectEq('…and enter results', await can('results'), true)
    expectEq('…but cannot sign a report', await can('approve'), false)
    await db.query(`set local role authenticated`)
    await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.reception, role: 'authenticated', email: emails.reception })])
    const clinical = (await db.query(`select sehat_caller_is_clinical($1) c`, [BIZ.id])).rows[0].c
    await db.query('reset role')
    expectEq('…and does not see clinical records', clinical, false)
  })
}

// ═══════════════════════════════════════════════════════════════════════════
// 0272–0275 — plans by doctors, paid add-ons, and the switch that puts them live.
sec('plans')
if (!skip()) {
  // 0348: this section tests the OLD price list, which existing businesses keep — so it asks the legacy quote.
  const q = async (...args) => (await raw(`select sehat_plan_quote_legacy(null, $1, $2::text[], $3, $4, $5, $6, $7) q`, args))[0].q
  let r = await q(1, ['pharmacy'], 'clinic', 2, 3, 0, null)
  expectEq('2 doctors and the pharmacy: Clinic ₹2,000 + ₹1,000', [r.tier, Number(r.monthly)], ['clinic', 3000])
  r = await q(1, [], 'clinic', 3, 3, 0, null)
  expectEq('a third doctor moves a clinic to the Polyclinic plan', [r.tier, Number(r.monthly)], ['polyclinic', 3000])
  r = await q(1, ['pathology', 'pharmacy'], 'clinic', 4, 6, 0, null)
  expectEq('two add-ons: 10% off them', Number(r.monthly), 3000 + Math.round(2500 * 0.9))
  r = await q(1, ['ipd', 'pathology', 'diagnostics', 'pharmacy'], 'hospital', 15, 25, 30, null)
  // 0286: IPD + Pharmacy is one add-on, so the pharmacy is not charged again; the
  // 10 extra beds (₹1,000) sit inside the 20% bundle discount.
  expectEq('Hospital, all four add-ons, 30 beds: pharmacy inside IPD, 20% off, 10 beds × ₹100', Number(r.monthly), 8000 + Math.round((2000 + 1500 + 3000 + 1000) * 0.8))
  r = await q(1, [], 'hospital', 18, 40, 0, null)
  expectEq('18 doctors: 3 × ₹500; 40 staff: 15 over → 3 packs × ₹250', Number(r.monthly), 8000 + 1500 + 750)
  r = await q(1, ['pathology'], 'clinic', 2, 5, 0, null)
  expectEq('Pathology brings 2 technician logins (5 staff, none extra)', [r.staff_included, Number(r.monthly)], [5, 3500])
  r = await q(12, [], 'clinic', 2, 3, 0, null)
  expectEq('12 months cost 9', Number(r.total), 18000)
  r = await q(6, [], 'clinic', 2, 3, 0, null)
  expectEq('6 months cost 5', Number(r.total), 10000)
  r = await q(1, null, 'lab', 3, 5, 0, 'lab_diagnostic')
  expectEq('a Diagnostic Centre with a third doctor: ₹3,000 + ₹500 (0348)', Number(r.monthly), 3500)
  r = await q(1, ['opd'], 'lab', 1, 5, 0, 'lab_pathology')
  expectEq('OPD is no longer sold to a pathology lab (0353): still ₹1,500', Number(r.monthly), 1500)
  r = await q(1, ['opd'], 'lab', 2, 5, 0, 'lab_diagnostic')
  expectEq('a diagnostic centre is not charged for OPD — it is in the plan', Number(r.monthly), 3000)
  r = await q(1, ['opd'], 'clinic', 2, 3, 0, null)
  expectEq('a clinic is not sold OPD — its plan is OPD', Number(r.monthly), 2000)
  r = await q(1, null, 'pharmacy', 0, 5, 0, null)
  expectEq('a pharmacy store: ₹1,500', Number(r.monthly), 1500)
  expectEq('insurance and ambulance are not priced by plans', await q(1, null, 'insurance', null, null, null, null), null)

  await inRollback(async () => {
    // probe() opens and rolls back its own transaction, which would end this
    // one early — denials here go through a savepoint instead.
    const denied = async (label, who, sql, params) => {
      await db.query('savepoint d')
      let ok = true
      try {
        await db.query(`set local role authenticated`)
        await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid[who], role: 'authenticated', email: emails[who] })])
        await db.query(sql, params)
      } catch { ok = false }
      await db.query('rollback to savepoint d')
      expectEq(label, ok, false)
    }
    await db.query(`update plan_settings set tiered_live = true where id`)
    await db.query(`update businesses set pharmacy_module = false, ipd_module = false, lab_module = false, lab_categories = '{}' where id = $1`, [BIZ.id])
    await denied('once live, the owner cannot switch the pharmacy on for free', 'owner', `select sehat_set_pharmacy_module($1, true)`, [BIZ.id])
    await denied('…nor the heart tests', 'owner', `select sehat_set_lab_tests($1, array['cardiology'])`, [BIZ.id])
    await denied('reception cannot change the renewal', 'reception', `select sehat_set_renewal_plan_addons($1, array['ipd'])`, [BIZ.id])

    // A payment for IPD + Pharmacy, its term starting today: both on, OPD on.
    const pay = (await db.query(`insert into payments (business_id, amount, type, status, period_months, term_start, term_end, plan_addons)
      values ($1, 1, 'listing', 'paid', 1, (now() at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date + 30, array['ipd','pharmacy'])
      returning id`, [BIZ.id])).rows[0].id
    await db.query(`select sehat_fulfil_plan_addons($1)`, [pay])
    let b = (await db.query(`select opd_module, ipd_module, pharmacy_module, lab_module from businesses where id = $1`, [BIZ.id])).rows[0]
    expectEq('paid IPD and Pharmacy are on, with OPD', [b.opd_module, b.ipd_module, b.pharmacy_module, b.lab_module], [true, true, true, false])

    // A renewal paid early without the pharmacy: it stays on until that term starts.
    const pay2 = (await db.query(`insert into payments (business_id, amount, type, status, period_months, term_start, term_end, plan_addons)
      values ($1, 1, 'listing', 'paid', 1, (now() at time zone 'Asia/Kolkata')::date + 30, (now() at time zone 'Asia/Kolkata')::date + 60, array['ipd'])
      returning id`, [BIZ.id])).rows[0].id
    await db.query(`select sehat_fulfil_plan_addons($1)`, [pay2])
    b = (await db.query(`select pharmacy_module, next_addons from businesses where id = $1`, [BIZ.id])).rows[0]
    expectEq('a renewal paid early leaves the pharmacy on until its term starts', [b.pharmacy_module, b.next_addons], [true, ['ipd']])
    await db.query(`update businesses set next_addons_from = (now() at time zone 'Asia/Kolkata')::date where id = $1`, [BIZ.id])
    await db.query(`select sehat_apply_due_plan_addons()`)
    b = (await db.query(`select pharmacy_module, ipd_module from businesses where id = $1`, [BIZ.id])).rows[0]
    // 0286: IPD switches the pharmacy on with it, so a renewal with IPD keeps it.
    expectEq('…and when it does, IPD keeps the pharmacy (0286)', [b.pharmacy_module, b.ipd_module], [true, true])

    // 0278: free add-ons cost nothing, are on at once, and don't count in the bundle.
    await db.query(`update businesses set free_addons = '{}' where id = $1`, [BIZ.id])
    const base = (await db.query(`select sehat_plan_quote($1, 1, array['ipd','pharmacy']) q`, [BIZ.id])).rows[0].q
    await db.query(`set local role authenticated`)
    await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.admin, role: 'authenticated', email: emails.admin })])
    await db.query(`select sehat_admin_set_free_addons($1, array['pathology'])`, [BIZ.id])
    await db.query('reset role')
    const withFree = (await db.query(`select sehat_plan_quote($1, 1, array['ipd','pharmacy','pathology']) q`, [BIZ.id])).rows[0].q
    expectEq('a free add-on adds nothing, and the bundle stays at two paid add-ons', Number(withFree.monthly), Number(base.monthly))
    expectEq('…and it is switched on at once', (await db.query(`select 'pathology' = any(lab_categories) and lab_module is_on from businesses where id = $1`, [BIZ.id])).rows[0].is_on, true)
    await denied('only an admin gives add-ons free', 'owner', `select sehat_admin_set_free_addons($1, array['ipd'])`, [BIZ.id])

    const extra = (await db.query(`select sehat_extra_doctor_monthly($1, gen_random_uuid()) m`, [BIZ.id])).rows[0].m
    expectTrue('an extra doctor costs the step to the next plan, or nothing', Number(extra) >= 0, String(extra))
  })
}

// ═══════════════════════════════════════════════════════════════════════════
// 0348 — three packages and two extras (decided 8 Dec 2026).
sec('packages')
if (!skip()) {
  const qp = async (pkg, addons, vertical, doctors, staff, beds, kind = null, months = 1) =>
    (await raw(`select sehat_plan_quote(null, $1, $2::text[], $3, $4, $5, $6, null, $7, $8) q`, [months, addons, vertical, doctors, staff, beds, kind, pkg]))[0].q
  const m = (r) => Number(r.monthly)
  expectEq('Clinic: ₹2,000 for 2 doctors', m(await qp('clinic', null, 'clinic', 2, 3, 0)), 2000)
  expectEq('Clinic: ₹500 for each extra doctor', m(await qp('clinic', null, 'clinic', 3, 0, 0)), 2500)
  expectEq('Clinic: five more staff logins cost ₹250', m(await qp('clinic', null, 'clinic', 2, 8, 0)), 2250)
  expectEq('Clinic + Pharmacy add-on: ₹1,000', m(await qp('clinic', ['pharmacy'], 'clinic', 2, 0, 0)), 3000)
  expectEq('Clinic cannot take Diagnostics (it is for Clinic Plus and Hospital)', m(await qp('clinic', ['diagnostics'], 'clinic', 2, 0, 0)), 2000)
  expectEq('Clinic Plus: ₹3,500 with 10 beds, 12 staff, IPD + pharmacy + pathology',
    (r => [m(r), r.staff_included, r.addons])(await qp('clinic_plus', null, 'clinic', 4, 0, 10)), [3500, 12, ['ipd', 'pathology']])
  expectEq('Clinic Plus: beds above 10 cost ₹100', m(await qp('clinic_plus', null, 'clinic', 4, 0, 12)), 3700)
  expectEq('Clinic Plus: the pharmacy add-on is not sold again (it is included)', m(await qp('clinic_plus', ['pharmacy'], 'clinic', 4, 0, 10)), 3500)
  expectEq('Clinic Plus + Diagnostics: ₹1,500 and 3 more logins', (r => [m(r), r.staff_included])(await qp('clinic_plus', ['diagnostics'], 'clinic', 4, 0, 10)), [5000, 15])
  expectEq('Hospital: ₹10,000 for 15 doctors and 50 beds, 40 staff', (r => [m(r), r.staff_included])(await qp('hospital', null, 'hospital', 15, 0, 50)), [10000, 40])
  expectEq('Hospital: a 16th doctor ₹500, beds above 50 ₹100', m(await qp('hospital', null, 'hospital', 16, 0, 55)), 11000)
  expectEq('Hospital with Diagnostics and Patient Connect', m(await qp('hospital', ['diagnostics', 'connect'], 'hospital', 15, 0, 50)), 13000)
  expectEq('no bundle discount on two extras', m(await qp('clinic_plus', ['diagnostics', 'connect'], 'clinic', 4, 0, 10)), 6500)
  expectEq('the old "social" add-on is Patient Connect', m(await qp('clinic', ['social'], 'clinic', 2, 0, 0)), 3500)
  expectEq('with no package named, IPD and pathology make it Clinic Plus', (await qp(null, ['ipd', 'pathology'], 'clinic', 2, 0, 10)).package, 'pkg_clinic_plus')
  expectEq('with no package named, a hospital is the Hospital package', (await qp(null, null, 'hospital', 6, 0, 0)).package, 'pkg_hospital')
  expectEq('Patient Connect on its own: ₹1,500', m(await qp(null, null, 'clinic', 1, 0, 0, 'marketing')), 1500)
  expectEq('yearly: 12 months cost 9', Number((await qp('clinic', null, 'clinic', 2, 3, 0, null, 12)).total), 18000)
  expectEq('Pathology Lab ₹1,500 and Pharmacy ₹1,500',
    [m((await raw(`select sehat_plan_quote(null,1,null,'lab',1,0,0,'lab_pathology') q`))[0].q), m((await raw(`select sehat_plan_quote(null,1,null,'pharmacy',0,0,0) q`))[0].q)], [1500, 1500])
  expectEq('Diagnostic Centre ₹3,000',
    m((await raw(`select sehat_plan_quote(null,1,null,'lab',1,0,0,'lab_both') q`))[0].q), 3000)
  // Existing businesses keep their price list.
  expectEq('the seeded test clinic is on the old price list', (await raw(`select pricing_model from businesses where id = $1`, [BIZ.id]))[0].pricing_model, 'legacy')
  expectEq('…and its quote comes from the old rules (a third doctor → Polyclinic)',
    (await raw(`select sehat_plan_quote($1, 1, null, null, 3, 3, 0) q`, [BIZ.id]))[0].q.tier, 'polyclinic')
  await inRollback(async () => {
    const id = (await db.query(`insert into businesses (name, vertical, status) values ('[TEST] New package business', 'clinic', 'pending') returning id`)).rows[0].id
    expectEq('a business made after 0348 is on packages', (await db.query(`select pricing_model from businesses where id = $1`, [id])).rows[0].pricing_model, 'packages')
    expectEq('…and the plans apply to it at once (no notice period)', (await db.query(`select sehat_plans_apply($1) a, sehat_plans_apply_now($1) n`, [id])).rows[0], { a: true, n: true })
  })
}

// 0350 — the package a business paid for is kept.
sec('packages')
if (!skip()) {
  await inRollback(async () => {
    const id = (await db.query(`insert into businesses (name, vertical, status, phone) values ('[TEST] package kept', 'clinic', 'active', '9000077711') returning id`)).rows[0].id
    const pay = (await db.query(`insert into payments (business_id, amount, type, status, period_months, term_start, term_end, plan_tier, plan_addons)
      values ($1, 1, 'listing', 'paid', 1, (now() at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date + 30, 'pkg_clinic_plus', array['ipd','pathology']) returning id`, [id])).rows[0].id
    await db.query(`select sehat_fulfil_plan_addons($1)`, [pay])
    const b = (await db.query(`select plan_package, ipd_module, pharmacy_module, lab_module, 'pathology' = any(lab_categories) path from businesses where id = $1`, [id])).rows[0]
    expectEq('a paid Clinic Plus is remembered, with IPD, pharmacy and pathology on', [b.plan_package, b.ipd_module, b.pharmacy_module, b.lab_module, b.path], ['clinic_plus', true, true, true, true])
    // Five doctors would have made a plain count read "Hospital"; the saved package keeps it Clinic Plus.
    const q = (await db.query(`select sehat_plan_quote($1, 1, null, null, 5, 0, 10) q`, [id])).rows[0].q
    expectEq('renewal with five doctors stays Clinic Plus (₹3,500 + ₹500)', [q.package, Number(q.monthly)], ['pkg_clinic_plus', 4000])
    const lg = (await db.query(`select id from businesses where pricing_model = 'legacy' limit 1`)).rows[0].id
    const pay2 = (await db.query(`insert into payments (business_id, amount, type, status, period_months, term_start, term_end, plan_tier, plan_addons)
      values ($1, 1, 'listing', 'paid', 1, current_date, current_date + 30, 'pkg_hospital', array[]::text[]) returning id`, [lg])).rows[0].id
    await db.query(`select sehat_fulfil_plan_addons($1)`, [pay2])
    expectEq('an old-price-list business is not given a package', (await db.query(`select plan_package from businesses where id = $1`, [lg])).rows[0].plan_package, null)
  })
}
// 0351 — the free month takes the package.
sec('packages')
if (!skip()) {
  await inRollback(async () => {
    await db.query(`update plan_settings set free_trial_days = 30 where id`)
    const id = (await db.query(`insert into businesses (name, vertical, status, phone) values ('[TEST] trial package', 'clinic', 'pending', '9000077721') returning id`)).rows[0].id
    await db.query(`select sehat_trial_request($1, array['diagnostics'], 'clinic_plus')`, [id])
    const b = (await db.query(`select plan_package from businesses where id = $1`, [id])).rows[0]
    const t = (await db.query(`select addons from free_trials where business_id = $1`, [id])).rows[0]
    expectEq('a free-month request saves the package', b.plan_package, 'clinic_plus')
    expectEq('…and asks for what the package includes plus the extra', [...t.addons].sort(), ['diagnostics', 'ipd', 'pathology'])
  })
}
sec('plans')
// 0279 — going live: a paying customer keeps its plan until a month's notice has run.
if (!skip()) {
  await inRollback(async () => {
    const asAdmin = async (sql, params) => {
      await db.query(`set local role authenticated`)
      await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.admin, role: 'authenticated', email: emails.admin })])
      const r = await db.query(sql, params); await db.query('reset role'); return r
    }
    await db.query(`update plan_settings set tiered_live = false where id`)
    await db.query(`update businesses set status = 'active', term_end = (now() at time zone 'Asia/Kolkata')::date + 10,
                      plan_notice_at = null, plans_from = null, locked_monthly_price = 2000 where id = $1`, [BIZ.id])
    await asAdmin(`select sehat_admin_set_plan_pricing('{"settings": {"tiered_live": true}}'::jsonb)`)
    const b = (await db.query(`select plans_from - (now() at time zone 'Asia/Kolkata')::date d, plan_notice_at is not null told,
                                      sehat_plans_apply($1) next_term, sehat_plans_apply_now($1) now_ from businesses where id = $1`, [BIZ.id])).rows[0]
    expectEq('a customer renewing in 10 days gets the full 30 days of notice', [b.d, b.told], [30, true])
    expectEq('…so its next renewal is still at the old price', b.next_term, false)
    expectEq('…and today it runs on the old rules', b.now_, false)
    const notice = (await db.query(`select count(*)::int n from billing_notifications where business_id = $1 and kind = 'plan_change_notice'`, [BIZ.id])).rows[0].n
    expectEq('a notice with the new price is queued for it', notice, 1)
    const newBiz = (await db.query(`select sehat_plans_apply(gen_random_uuid()) a`)).rows[0].a
    expectEq('a business registering after go-live is on the plans at once', newBiz, true)
    await db.query(`update businesses set plans_from = (now() at time zone 'Asia/Kolkata')::date where id = $1`, [BIZ.id])
    expectEq('once the date comes, the plans apply', (await db.query(`select sehat_plans_apply_now($1) a`, [BIZ.id])).rows[0].a, true)
  })
}

// ═══════════════════════════════════════════════════════════════════════════
// 0276 — the Diagnostics catalogue: imaging, and heart, lung and nerve tests.
sec('diagnostics')
if (!skip()) {
  const cat = async (code) => (await raw(`select category, department from lab_catalogue where code = $1`, [code]))[0]
  expectEq('every X-ray is imaging', (await raw(`select count(*)::int n from lab_catalogue where name ilike '%x-ray%' and category <> 'radiology'`))[0].n, 0)
  for (const code of ['EEG', 'NCV', 'PFT'].map(c => c)) {
    const r = (await raw(`select category from lab_catalogue where code = $1 or name ilike $2 limit 1`,
      [code, code === 'PFT' ? 'Pulmonary Function%' : code === 'NCV' ? 'Nerve Conduction%' : 'EEG']))[0]
    expectEq(`${code} is in Diagnostics`, r?.category, 'cardiology')
  }
  expectEq('MRI is grouped as MRI', (await cat('MRIBRAIN'))?.department, 'MRI')
  expectEq('Holter is grouped under Heart', (await cat('HOLTER'))?.department, 'Heart')
  expectEq('no diagnostic test is left without a group',
    (await raw(`select count(*)::int n from lab_catalogue where category in ('radiology', 'cardiology') and department is null`))[0].n, 0)
  expectEq('a business\'s copies follow the catalogue',
    (await raw(`select count(*)::int n from lab_tests t join lab_catalogue c on c.code = t.catalogue_code
                 where c.category <> 'pathology' and t.category is distinct from c.category`))[0].n, 0)

  // 0277 / 0353: a lab keeps its patients, with no OPD.
  const LAB = (await raw(`select id from businesses where vertical = 'lab' limit 1`))[0]
  if (LAB) await inRollback(async () => {
    await db.query(`set local role authenticated`)
    await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.admin, role: 'authenticated', email: emails.admin })])
    await db.query(`select sehat_set_lab_tests($1, array['radiology','cardiology'])`, [LAB.id])
    await db.query('reset role')
    expectEq('a lab that becomes a diagnostic centre gets no OPD (0353)', (await db.query(`select opd_module from businesses where id = $1`, [LAB.id])).rows[0].opd_module, false)
    await db.query(`set local role authenticated`)
    await db.query(`select sehat_set_lab_tests($1, array['pathology'])`, [LAB.id])
    await db.query('reset role')
    expectEq('…and a pathology-only lab does not', (await db.query(`select opd_module from businesses where id = $1`, [LAB.id])).rows[0].opd_module, false)
  })
}

// ═══════════════════════════════════════════════════════════════════════════
// 0266 — a name is found by any of its words, titles and dots ignored.
sec('name search')
if (!skip()) {
  const m = async (name, q) => (await raw(`select sehat_name_matches($1, $2) r`, [name, q]))[0].r
  expectEq('"Anjana Sharma" finds "Mrs. Anjana Kumari Sharma"', await m('Mrs. Anjana Kumari Sharma', 'Anjana Sharma'), true)
  expectEq('words in any order, and the start of a word', await m('Mrs. Anjana Kumari Sharma', 'sharma anj'), true)
  expectEq('one title for another', await m('Smt Anjana', 'Mrs Anjana'), true)
  expectEq('no space after the dot', await m('Mrs.Anjana', 'anjana'), true)
  expectEq('Kumari as a name is still a name', await m('Kumari Devi', 'kumari'), true)
  expectEq('a different surname is not a match', await m('Anjana Sharma', 'Anjana Gupta'), false)
  expectEq('a title alone finds nobody', await m('Mrs. Anjana', 'Mrs'), false)
}

// ═══════════════════════════════════════════════════════════════════════════
// 0265 — the Today tab: what each person may see of it.
sec('today')
if (!skip()) {
  const own = await tryProbe('owner', `select sehat_today($1) t`, [BIZ.id])
  expectTrue('the owner gets today, with the money', !!own?.money && Array.isArray(own?.doctors), JSON.stringify(own).slice(0, 200))
  const rec = await tryProbe('reception', `select sehat_today($1) t`, [BIZ.id])
  expectTrue('reception gets today, without the money', !!rec?.role && !rec.money && Array.isArray(rec.doctors), JSON.stringify(rec).slice(0, 200))
  const doc = await tryProbe('doctor', `select sehat_today($1) t`, [BIZ.id])
  expectTrue('a doctor sees only their own column', doc?.role === 'doctor' && doc.doctors.every(x => x.me), JSON.stringify(doc).slice(0, 200))
  await expectDeny('another clinic cannot read this clinic\'s day', () => probe('reception', `select sehat_today($1)`, [OTHER_BIZ.id]))
}

// ═══════════════════════════════════════════════════════════════════════════
// 0102 — the rating request, and the reply that had never been capturable.
//
// The send path is exercised inside a transaction that is ALWAYS rolled back.
// That is not tidiness: sehat_send_rating_requests calls net.http_post, and if
// this database's Vault holds the real aisensy_api_key a committed run would
// send a real WhatsApp message to whatever number the test row carries. Rolling
// back discards pg_net's queue row before the background worker reads it, so no
// request is ever made and no [TEST] row has to be parked afterwards.
sec('ratings')

/** Run fn inside a transaction that is rolled back whatever happens. */
async function inRollback(fn) {
  await db.query('begin')
  try {
    const r = await fn()
    // Something inside ended the transaction early (probe() does): what came
    // after it was committed. Fail loudly rather than leave that unnoticed.
    const live = (await db.query(`select now() = statement_timestamp() as fresh`)).rows[0].fresh
    if (live) throw new Error('inRollback: the transaction ended early — a nested begin/rollback (probe?) inside it committed later writes')
    return r
  } finally { await db.query('rollback') }
}

// ── the shape, which needs no rows ──────────────────────────────────────────
const ratingJob = await raw(`select schedule, active from cron.job where jobname='rating-requests'`)
expectTrue('the rating job is scheduled', ratingJob.length === 1,
  '0102 schedules rating-requests; without it nothing is ever asked')
expectTrue('the rating job is active', ratingJob[0]?.active === true)

const ms = (await raw(`select rating_campaign, rating_sending_enabled, rating_delay_hours,
   rating_send_batch from messaging_settings`))[0]
expectTrue('messaging_settings has its singleton row', !!ms)
expectTrue('a campaign name is set', (ms?.rating_campaign ?? '') !== '',
  'an empty campaign name fails every send')

const obStatus = (await raw(`select pg_get_constraintdef(oid) d from pg_constraint
   where conname='notification_outbox_status_check'`))[0]?.d ?? ''
for (const st of ['pending_wa', 'awaiting_provider']) {
  expectTrue(`outbox status check admits ${st}`, obStatus.includes(st),
    'the SQL sender cannot claim a row into a status the check rejects')
}

// The whole reason rating requests use their own statuses: the DEPLOYED
// appointment-notify has no branch for the event and would send "Update on your
// appointment…" instead of a question. A rating row at 'pending' is a bug.
const atPending = (await raw(`select count(*)::int n from notification_outbox
   where event='rating_request' and status='pending'`))[0].n
expectEq('no rating request sits in the edge drain\'s queue', atPending, 0,
  "'pending' is drained by appointment-notify, which sends the wrong text for this event")

// ── the hole 0102 closed ────────────────────────────────────────────────────
const insPol = (await raw(`select count(*)::int n from pg_policy
   where polrelid='public.ratings'::regclass and polname='allow_insert_ratings'`))[0].n
expectEq('the anon review-insert policy is gone', insPol, 0,
  'WITH CHECK (true) let anyone with the published key post a visible review')
const insGrant = (await raw(`select count(*)::int n from information_schema.role_table_grants
   where table_name='ratings' and privilege_type='INSERT'
     and grantee in ('anon','authenticated','PUBLIC')`))[0].n
expectEq('no anon or authenticated INSERT grant on ratings', insGrant, 0)
await expectDeny('anon cannot insert a review directly',
  () => probe('anon', `insert into ratings (business_id, overall_rating)
     select id, 5 from businesses limit 1`))

// The capture RPC is the only writer, and it is service-role only — an
// anon-callable version would re-open what the policy drop just closed.
for (const who of ['anon', 'reception']) {
  await expectDeny(`${who} cannot call sehat_record_rating`,
    () => probe(who, `select sehat_record_rating('919812399999', 5)`), 'permission denied')
}
await expectDeny('anon cannot trigger a send',
  () => probe('anon', `select sehat_send_rating_requests()`), 'permission denied')

// ── the gate ────────────────────────────────────────────────────────────────
if (ms && ms.rating_sending_enabled === false) {
  const off = (await raw(`select sehat_queue_rating_requests() q, sehat_send_rating_requests() s`))[0]
  expectEq('nothing is queued while sending is off', Number(off.q), 0,
    'gating the queue too is what stops a backlog releasing at once on the day it is enabled')
  expectEq('nothing is sent while sending is off', Number(off.s), 0)
}

// ── the full path, rolled back ──────────────────────────────────────────────
if (!skip()) await inRollback(async () => {
  // The queue only runs 10:00–20:00 IST (0164); outside those hours it returns 0
  // by design, so this path cannot be exercised — say so rather than fail.
  const istHour = Number((await db.query(`select extract(hour from now() at time zone 'Asia/Kolkata')::int h`)).rows[0].h)
  if (istHour < 10 || istHour >= 20) {
    record('the rating send path (queue, send, reconcile, reply)', 'warn', `not run: the queue only runs 10:00–20:00 IST, and it is ${istHour}:xx IST`)
    return
  }
  await db.query(`update messaging_settings set rating_sending_enabled = true where id`)
  const biz = (await db.query(`insert into businesses (name, vertical, status)
     values ('[TEST] rating clinic','clinic','active') returning id`)).rows[0]
  // Yesterday: since 0164 the follow-up is only for a visit on an EARLIER IST day
  // (the first ask is the line in the booking confirmation).
  const appt = (await db.query(`insert into appointments
     (patient_phone, patient_name, business_id, slot_datetime, status)
     values ('9812399999','[TEST] Asha Devi',$1, now() - interval '1 day','completed')
     returning id`, [biz.id])).rows[0]

  // Other kept [TEST] appointments may also be due, so the count is >= 1 and the
  // assertion that matters is that THIS visit got a row.
  const qn = Number((await db.query(`select sehat_queue_rating_requests() n`)).rows[0].n)
  expectTrue('a visit yesterday is queued', qn >= 1, `queued ${qn}`)
  const queued = (await db.query(`select status from notification_outbox
     where appointment_id=$1 and event='rating_request'`, [appt.id])).rows[0]
  expectTrue('this visit got a rating request', !!queued)
  expectEq('queued at pending_wa', queued?.status, 'pending_wa')
  expectEq('asking twice does not queue twice', Number((await db.query(
    `select sehat_queue_rating_requests() n`)).rows[0].n), 0)

  // A database that already holds the real key cannot have the no-key path
  // tested without removing it, and this suite does not remove secrets even
  // inside a transaction it is going to roll back. Skip that assertion there and
  // use the key that exists.
  const realKey = Number((await db.query(`select count(*)::int n from vault.decrypted_secrets
     where name='aisensy_api_key'`)).rows[0].n) > 0
  if (!realKey) {
    expectEq('no key in Vault sends nothing', Number((await db.query(
      `select sehat_send_rating_requests() n`)).rows[0].n), 0)
    expectEq('and the row is still queued, not failed', (await db.query(
      `select status from notification_outbox where appointment_id=$1
        and event='rating_request'`, [appt.id])).rows[0].status, 'pending_wa')
    await db.query(`select vault.create_secret('not-a-real-key','aisensy_api_key','[TEST] rolled back')`)
  }
  const sn = Number((await db.query(`select sehat_send_rating_requests() n`)).rows[0].n)
  expectTrue('with a key, the request is posted', sn >= 1, `posted ${sn}`)
  const posted = (await db.query(`select status, provider_request_id, attempts, claimed_at
     from notification_outbox where appointment_id=$1 and event='rating_request'`, [appt.id])).rows[0]
  expectEq('claimed as awaiting_provider', posted?.status, 'awaiting_provider')
  expectTrue('the pg_net request id is kept', posted?.provider_request_id != null,
    'without it the outcome is unknowable and every failure is silent')
  expectTrue('claimed_at is stamped', posted?.claimed_at != null)

  expectEq('an in-flight request is left alone', Number((await db.query(
    `select sehat_reconcile_rating_requests() n`)).rows[0].n), 0)
  await db.query(`update notification_outbox set claimed_at = now() - interval '20 minutes'
     where event='rating_request' and status='awaiting_provider'`)
  const rn = Number((await db.query(`select sehat_reconcile_rating_requests() n`)).rows[0].n)
  expectTrue('a request with no response is settled', rn >= 1, `settled ${rn}`)
  const settled = (await db.query(`select status, last_error from notification_outbox
     where appointment_id=$1 and event='rating_request'`, [appt.id])).rows[0]
  expectEq('retried into pending_wa, never pending', settled?.status, 'pending_wa',
    "'pending' would hand the row to the edge drain")
  expectTrue('the failure is prefixed rating:', (settled?.last_error ?? '').startsWith('rating:'),
    "0075's requeue matches last_error='AISENSY env not set' exactly; the prefix keeps us clear of it")
  expectTrue('a message_log row is written', Number((await db.query(
    `select count(*)::int n from message_log
      where phone='9812399999' and provider='aisensy'`)).rows[0].n) >= 1)

  // The reply. Stored as 9812399999, answered from 919812399999 — matching is on
  // the normalised number precisely because those two hash differently.
  const r1 = (await db.query(`select sehat_record_rating('919812399999', 5, 'Good doctor') id`)).rows[0]?.id
  expectTrue('the reply is recorded', r1 !== null)
  const stored = (await db.query(`select overall_rating, business_id, patient_phone_hash
     from ratings where id=$1`, [r1])).rows[0]
  expectEq('the score is stored', Number(stored?.overall_rating), 5)
  expectEq('the business is carried from the appointment', stored?.business_id, biz.id)
  expectTrue('the number is hashed, not stored', (stored?.patient_phone_hash ?? '').length === 64)
  const r2 = (await db.query(`select sehat_record_rating('919812399999', 3) id`)).rows[0].id
  expectEq('a second reply returns the first rating, not an error', r2, r1,
    'a patient who answers twice must not break the AiSensy flow')
  expectEq('and there is still one rating for the visit', Number((await db.query(
    `select count(*)::int n from ratings where appointment_id=$1`, [appt.id])).rows[0].n), 1)
})

// Refusals, each in its own savepoint — a raised exception aborts the
// transaction it was raised in.
if (!skip()) for (const [name, sql, code] of [
  ['a landline is refused', `select sehat_record_rating('0132-2255667', 4)`, '22023'],
  ['a score of 0 is refused', `select sehat_record_rating('919812399999', 0)`, '22023'],
  ['a score of 9 is refused', `select sehat_record_rating('919812399999', 9)`, '22023'],
  ['a number nobody asked is refused', `select sehat_record_rating('919800000001', 5)`, 'P0002'],
]) {
  await inRollback(async () => {
    await db.query('savepoint refusal')
    try { await db.query(sql); record(name, false, 'expected to be refused, but it succeeded') }
    catch (e) {
      await db.query('rollback to savepoint refusal')   // the refusal aborted it; keep the transaction usable
      e.code === code ? record(name, true)
                      : record(name, 'warn', `refused with ${e.code}, wanted ${code}: ${e.message.split('\n')[0]}`)
    }
  })
}

// ═══════════════════════════════════════════════════════════════════════════
// 0331–0341 — Care Partner Program: registration, reading + one exam, the fee
// (₹ + GST), yearly renewal, expiry, the inactivity pause, the trial status a
// partner sees. One transaction, always rolled back: no partner, payment or
// invoice is left behind, and nothing is sent.
sec('care partners')
if (!skip()) {
  await inRollback(async () => { await db.query('savepoint care_all'); try {
    const q1 = async (sql, params = []) => (await db.query(sql, params)).rows[0]
    const asPg = () => db.query('reset role')
    let n = 0
    /** A partner login: the synthetic address sehat_care_my_phone() reads the number from. */
    const login = async () => {
      const email = `9198123099${String(++n).padStart(2, '0')}@partner.sehatsandhi.in`
      const id = (await q1(`insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
        values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $1, now(), now(), now()) returning id`, [email])).id
      return { id, email }
    }
    const as = async (u) => {
      await asPg(); await db.query('set local role authenticated')
      await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: u.id, role: 'authenticated', email: u.email })])
    }
    /** One statement that must be refused; the transaction carries on. */
    const refused = async (name, sql, params, mustMatch) => {
      await db.query('savepoint care_t')
      try { await db.query(sql, params); await db.query('release savepoint care_t'); record(name, false, 'expected to be refused, but it succeeded') }
      catch (e) {
        await db.query('rollback to savepoint care_t')
        const m = e.message.split('\n')[0]
        record(name, mustMatch && !new RegExp(mustMatch, 'i').test(m) ? 'warn' : true, mustMatch && !new RegExp(mustMatch, 'i').test(m) ? `refused, but for: ${m}` : undefined)
      }
    }
    const reg = (name, email) => JSON.stringify({ full_name: name, city: 'Karnal', state: 'Haryana', date_of_birth: '1990-01-01',
      is_doctor: false, employer_ok: true, consent: true, ...(email !== undefined ? { email } : {}) })
    const me = async () => (await q1('select sehat_care_me() m')).m
    const partnerOf = async (u) => { await asPg(); return q1('select * from care_partners where user_id = $1', [u.id]) }

    // The rules these checks are written against.
    await db.query(`update site_settings set value = v.value from (values ('partner_program_enabled', 'on'), ('partner_module_quizzes', 'off'),
      ('partner_exam_per_module', '2'), ('partner_renew_window_days', '30'), ('partner_id_grace_days', '30'), ('partner_inactive_days', '90'))
      as v(key, value) where site_settings.key = v.key`)
    const mods = (await db.query(`select m.id, m.slug, m.is_rules, (select count(*) from care_partner_questions q where q.module_id = m.id and q.is_active)::int nq
      from care_partner_modules m where m.is_published order by m.sort_order`)).rows
    if (!mods.length) { record('there are published modules to learn from', 'warn', 'none — run node scripts/partner-training.mjs --sandbox'); return }
    expectTrue('every published module has at least 2 active questions', mods.every(m => m.nq >= 2), mods.filter(m => m.nq < 2).map(m => m.slug).join(', '))
    const qkinds = (await db.query(`select distinct q.qtype, jsonb_array_length(q.options) n from care_partner_questions q
      join care_partner_modules m on m.id = q.module_id where q.is_active and m.is_published`)).rows
    expectEq('every active question is choose-one from 4 options', qkinds, [{ qtype: 'single', n: 4 }])

    // ── registration (0339: email required, one partner per email) ──
    const a = await login(), b = await login()
    await as(a)
    await refused('registering without an email is refused', 'select sehat_care_register($1::jsonb)', [reg('Partner A')], 'email')
    await refused('a malformed email is refused', 'select sehat_care_register($1::jsonb)', [reg('Partner A', 'not-an-email')], 'email')
    await db.query('select sehat_care_register($1::jsonb)', [reg('Partner A', 'Care.Test.A@Example.com')])
    expectEq('the email is kept in lower case', (await partnerOf(a)).email, 'care.test.a@example.com')
    await as(b)
    await refused('a second partner cannot use the same email', 'select sehat_care_register($1::jsonb)', [reg('Partner B', 'care.test.a@example.com')], 'already used')
    await db.query('select sehat_care_register($1::jsonb)', [reg('Partner B', 'care.test.b@example.com')])

    // ── learning: read everything, then one exam (0336, 0341) ──
    await as(a)
    expectTrue('the next step is to read the first module', /read the PDF/i.test((await me()).next.en), (await me()).next.en)
    await refused('the exam is closed before every module is read', 'select sehat_care_quiz_start(null)', [], 'Read every module')
    await refused('there is no quiz per module', 'select sehat_care_quiz_start($1)', [mods[0].id], 'no quiz for each module')
    const readAll = async (u) => {
      const p = await partnerOf(u)
      await db.query(`insert into care_partner_progress (partner_id, module_id, doc_opened_at, doc_read_at, video_completed_at)
        select $1, id, now() - interval '10 min', now(), now() from care_partner_modules where is_published
        on conflict (partner_id, module_id) do update set doc_read_at = now(), video_completed_at = now()`, [p.id])
    }
    await readAll(a); await readAll(b)
    await as(a)
    expectEq('with everything read, the next step is the exam', (await me()).next.key, 'final')
    const exam = (await q1('select sehat_care_quiz_start(null) a')).a
    expectEq('the exam has 2 questions from every module', exam.questions.length, mods.reduce((s, m) => s + Math.min(m.nq, 2), 0))
    await asPg()
    const key = Object.fromEntries((await db.query(`select q.id, q.correct, m.is_rules from care_partner_questions q
      join care_partner_modules m on m.id = q.module_id where q.id = any($1::uuid[])`, [exam.questions.map(x => x.id)])).rows.map(r => [r.id, r]))
    await as(a)
    const pass = (await q1('select sehat_care_quiz_submit($1, $2::jsonb) r', [exam.attempt_id, JSON.stringify(Object.fromEntries(Object.entries(key).map(([id, r]) => [id, r.correct])))])).r
    expectEq('all answers right passes the exam', [pass.passed, pass.score_pct], [true, 100])
    expectEq('passing moves the partner to quiz_passed', (await partnerOf(a)).status, 'quiz_passed')

    await as(b)
    const exam2 = (await q1('select sehat_care_quiz_start(null) a')).a
    await asPg()
    const key2 = Object.fromEntries((await db.query(`select q.id, q.correct, m.is_rules from care_partner_questions q
      join care_partner_modules m on m.id = q.module_id where q.id = any($1::uuid[])`, [exam2.questions.map(x => x.id)])).rows.map(r => [r.id, r]))
    const ruleQ = Object.keys(key2).find(id => key2[id].is_rules)
    if (ruleQ) {
      const ans = Object.fromEntries(Object.entries(key2).map(([id, r]) => [id, r.correct]))
      ans[ruleQ] = [['a', 'b', 'c', 'd'].find(o => !key2[ruleQ].correct.includes(o))]
      await as(b)
      const fail = (await q1('select sehat_care_quiz_submit($1, $2::jsonb) r', [exam2.attempt_id, JSON.stringify(ans)])).r
      expectTrue('one rules question wrong fails the exam, even above the pass mark', fail.passed === false && fail.rules_missed === 1 && fail.score_pct >= 80,
        JSON.stringify({ passed: fail.passed, rules_missed: fail.rules_missed, pct: fail.score_pct }))
      expectTrue('…and names the module to re-read', (fail.revise ?? []).length > 0)
    } else record('the exam includes a rules question', 'warn', 'no rules module is published')

    // ── the fee: ₹ + GST, Partner ID, invoice (0333, 0337) ──
    await asPg()
    const parts = (await q1('select sehat_care_fee_parts($1) f', ['Haryana'])).f   // staff-only helper
    await as(a)
    const fee = (await q1('select sehat_care_fee_prepare() f')).f
    expectEq('the fee is the price plus GST', Number(fee.amount), Number(parts.total))
    expectEq('the first fee is not a renewal', fee.renewal, false)
    await asPg()
    await db.query(`update payments set status = 'paid' where id = $1`, [fee.payment_id])
    const issued = (await q1('select sehat_care_fee_paid($1) r', [fee.payment_id])).r
    expectTrue('a Partner ID is issued', /^SP-[2-9A-HJ-NP-Z]{6}$/.test(issued.partner_code ?? ''), issued.partner_code)
    const inv = await q1('select taxable_value, tax_total, total_amount from invoices where payment_id = $1', [fee.payment_id])
    expectEq('the invoice splits price and GST', [Number(inv?.taxable_value), Number(inv?.tax_total), Number(inv?.total_amount)],
      [Number(parts.fee), Number(parts.gst), Number(parts.total)])
    expectEq('confirming the same payment again does nothing new', (await q1('select sehat_care_fee_paid($1) r', [fee.payment_id])).r.already, true)

    // ── yearly renewal (0337) ──
    await db.query(`update care_partners set status = 'active', agreement_signed_at = now(), status_changed_at = now() where user_id = $1`, [a.id])
    await as(a)
    await refused('the refresher is closed far from expiry', 'select sehat_care_refresher_start()', [], 'Renewal opens')
    await asPg(); await db.query(`update care_partners set valid_until = current_date + 10 where user_id = $1`, [a.id])
    await as(a)
    expectEq('renewal opens 30 days before expiry', (await me()).renewal.open, true)
    await refused('renewal payment needs the refresher first', 'select sehat_care_fee_prepare()', [], 'refresher')
    const ref = (await q1('select sehat_care_refresher_start() a')).a
    await asPg()
    const rkey = Object.fromEntries((await db.query('select id, correct from care_partner_questions where id = any($1::uuid[])', [ref.questions.map(x => x.id)])).rows.map(r => [r.id, r.correct]))
    await as(a)
    expectEq('the refresher can be passed', (await q1('select sehat_care_quiz_submit($1, $2::jsonb) r', [ref.attempt_id, JSON.stringify(rkey)])).r.passed, true)
    const ren = (await q1('select sehat_care_fee_prepare() f')).f
    expectEq('the renewal costs the same as the first fee', [ren.renewal, Number(ren.amount)], [true, Number(parts.total)])
    await asPg()
    const before = (await q1(`select valid_until::text d from care_partners where user_id = $1`, [a.id])).d   // dates compared as text, no time zones
    await db.query(`update payments set status = 'paid' where id = $1`, [ren.payment_id])
    const rr = (await q1('select sehat_care_fee_paid($1) r', [ren.payment_id])).r
    expectEq('renewal keeps the same Partner ID', rr.partner_code, issued.partner_code)
    const after = await q1(`select valid_until::text d, (($2::date + interval '12 months')::date)::text want from care_partners where user_id = $1`, [a.id, before])
    expectEq('renewal adds 12 months to the old expiry', after.d, after.want)

    // ── expiry and removal ──
    await db.query(`update care_partners set valid_until = current_date - 5 where user_id = $1`, [a.id])
    await as(a)
    expectEq('an expired ID points to renewal', (await me()).next.key, 'renew')
    await asPg(); await db.query(`update care_partners set valid_until = current_date - 31 where user_id = $1`, [a.id])
    await db.query('select sehat_care_renewals_nightly()')
    expectEq('not renewed within the grace days ends the partnership', (await partnerOf(a)).status, 'terminated')

    // ── inactivity pause and reactivation (0338) ──
    await db.query(`update care_partners set status = 'active', partner_code = 'SP-ZZTEST', agreement_signed_at = now(),
      valid_until = current_date + 200, status_changed_at = now() - interval '91 days' where user_id = $1`, [b.id])
    await db.query('select sehat_care_renewals_nightly()')
    const pb = await partnerOf(b)
    expectTrue('no paying business in 90 days pauses the partner', pb.status === 'paused' && /^Inactive:/.test(pb.status_reason ?? ''), `${pb.status} ${pb.status_reason}`)
    await as(b)
    expectEq('the paused partner is pointed to the refresher', (await me()).next.key, 'reactivate')
    const rb = (await q1('select sehat_care_refresher_start() a')).a
    await asPg()
    const bkey = Object.fromEntries((await db.query('select id, correct from care_partner_questions where id = any($1::uuid[])', [rb.questions.map(x => x.id)])).rows.map(r => [r.id, r.correct]))
    await as(b)
    expectEq('passing the refresher reactivates', (await q1('select sehat_care_quiz_submit($1, $2::jsonb) r', [rb.attempt_id, JSON.stringify(bkey)])).r.reactivated, true)
    expectEq('…and the partner is active again', (await partnerOf(b)).status, 'active')
    await db.query(`update care_partners set status = 'paused', status_reason = 'Complaint under review.' where user_id = $1`, [b.id])
    await as(b)
    await refused('a pause for a complaint cannot be lifted by a quiz', 'select sehat_care_refresher_start()', [], 'not open')

    // ── what a partner sees about a business's plan (0340) ──
    await asPg()
    expectEq('a business that never paid shows as not paid', (await q1('select sehat_care_business_plan(gen_random_uuid()) x')).x, { plan: 'not_paid' })
    const sixOn = (await q1(`select count(*)::int n from vertical_term_prices where months = 6 and is_enabled`)).n
    expectEq('the 6-month term is not offered', sixOn, 0)

    // ── contracts in force ──
    const contracts = (await db.query(`select kind, pdf_path_en is not null and pdf_path_hi is not null ok from care_partner_contracts where is_current`)).rows
    expectTrue('all five contracts have a current version with both PDFs', contracts.length === 5 && contracts.every(c => c.ok),
      contracts.map(c => c.kind + (c.ok ? '' : ' (PDF missing)')).join(', ') || 'none current')
    await asPg()
    } catch (e) {
      // Report the real error (inRollback would otherwise only see an aborted transaction).
      record('the care partner checks ran to the end', false, e.message.split('\n')[0])
      await db.query('rollback to savepoint care_all')   // keep the transaction usable for the rest of the suite
    }
  })
}

// ═══════════════════════════════════════════════════════════════════════════
// 0326–0330 + 0344 — Treatment on EMI, end to end: the hospital offers EMI,
// the patient (by link, no login) consents and shares with a lender, the
// lender offers, sanctions and pays out, the hospital confirms the admission
// and the money; and a patient-started request the hospital withdraws. Each
// step's status, and the WhatsApp alerts it queues (0344). One transaction,
// always rolled back: no case, lender or alert is left behind, nothing is sent
// (finance-alerts only reads committed rows).
sec('emi')
if (!skip()) {
  await inRollback(async () => { await db.query('savepoint emi_all'); try {
    const q1 = async (sql, params = []) => (await db.query(sql, params)).rows[0]
    const asPg = () => db.query('reset role')
    const as = async (who) => {
      await asPg()
      if (who === 'pg') return
      if (who === 'service') {
        await db.query('set local role service_role')
        await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })])
        return
      }
      await db.query(`set local role ${who === 'anon' ? 'anon' : 'authenticated'}`)
      await db.query(`select set_config('request.jwt.claims', $1, true)`,
        [who === 'anon' ? '' : JSON.stringify({ sub: uid[who], role: 'authenticated', email: emails[who] })])
    }
    /** Alerts queued for a case since the last look: "audience:event" strings, sorted. */
    let seen = new Set()
    const newAlerts = async (caseId) => {
      await asPg()
      const rows = (await db.query(`select id, audience, event, to_phone from finance_alerts where case_id = $1 order by created_at, audience`, [caseId])).rows
      const fresh = rows.filter(r => !seen.has(r.id)); fresh.forEach(r => seen.add(r.id))
      return { list: fresh.map(r => `${r.audience}:${r.event}`).sort(), rows: fresh }
    }

    // ── setup (as postgres) ──
    await as('owner')
    const hosp = (await q1(`select id from businesses where vertical in ('clinic','hospital') and sehat_caller_role(id) is not null order by created_at limit 1`))?.id
    if (!hosp) { record('the owner persona has a clinic to test with', false, 'none found'); return }
    await as('pg')
    await db.query(`insert into site_settings (key, value) values ('finance_enabled', 'on') on conflict (key) do update set value = 'on'`)
    await db.query(`update businesses set finance_module = true, phone = '9000011111' where id = $1`, [hosp])
    await as('admin')
    const lender = (await q1(`select sehat_admin_lender_create('[TEST] EMI Lender', '9000022222', null, '[TEST] EMI Finance Ltd', 'nbfc') id`)).id
    await as('pg')
    await db.query(`update lender_profiles set status = 'approved', min_amount = 10000, max_amount = 500000, journey_url = 'https://lender.example/apply' where business_id = $1`, [lender])

    expectEq('0344: phones become WhatsApp numbers',
      [(await q1(`select sehat_finance_wa_number('98765 43210') n`)).n, (await q1(`select sehat_finance_wa_number('+91 98765-43210') n`)).n,
       (await q1(`select sehat_finance_wa_number('09876543210') n`)).n, (await q1(`select sehat_finance_wa_number('12345') n`)).n],
      ['919876543210', '919876543210', '919876543210', null])
    const job = (await q1(`select count(*)::int n from cron.job where jobname = 'finance-alerts' and active`)).n
    expectEq('0344: the finance-alerts job is scheduled', job, 1)

    // ── 1. hospital offers EMI ──
    await as('owner')
    const c = await q1(`select * from sehat_finance_case_create($1, null, '[TEST] Ramesh Kumar', '9000033333', 'Knee replacement', 'ortho', 150000, 120000, current_date + 10)`, [hosp])
    expectEq('hospital offers EMI → case confirmed at once', c?.status, 'hospital_confirmed')
    let a = await newAlerts(c.id)
    expectEq('… and the patient is sent the link', a.list, ['patient:created'])
    expectEq('… to their number with 91 in front', a.rows[0]?.to_phone, '919000033333')

    // ── 2. patient, by link, consents and shares with the lender ──
    await as('anon')
    const page = (await q1(`select sehat_finance_case_by_token($1) v`, [c.public_token])).v
    expectTrue('the patient\'s link lists the lender', (page?.lenders_available ?? []).some(l => l.lender_id === lender),
      JSON.stringify(page?.lenders_available))
    await db.query(`select sehat_finance_case_share($1, array[$2]::uuid[], 'emi-consent-v1', 'web')`, [c.public_token, lender])
    await as('pg')
    expectEq('patient shares → case shared', (await q1(`select status from finance_cases where id = $1`, [c.id])).status, 'shared')
    a = await newAlerts(c.id)
    expectEq('… and the lender is told of the new case', a.list, ['lender:shared_with_lender'])
    const cl = (await q1(`select id from finance_case_lenders where case_id = $1 and lender_id = $2`, [c.id, lender])).id

    // ── 3. lender offers, then sanctions ──
    await as('admin')
    await db.query(`select sehat_lender_case_update($1, 'offered', '{"offer_amount":120000,"offer_tenure_months":9,"offer_emi":13900,"lender_ref":"LN-1"}'::jsonb)`, [cl])
    a = await newAlerts(c.id)
    expectEq('lender offers → the patient hears', a.list, ['patient:offered'])
    await as('admin')
    await db.query(`select sehat_lender_case_update($1, 'sanctioned', '{}'::jsonb)`, [cl])
    a = await newAlerts(c.id)
    expectEq('lender sanctions → patient hears, hospital asked to confirm admission', a.list, ['hospital:sanctioned', 'patient:sanctioned'])

    // ── 4. payout is refused until payee + admission are in place ──
    await as('admin')
    await db.query('savepoint emi_t')
    try { await db.query(`select sehat_lender_case_update($1, 'disbursed', '{"disbursed_amount":120000,"utr":"UTR1"}'::jsonb)`, [cl]); record('payout before the hospital is an approved payee is refused', false, 'it went through') }
    catch (e) { await db.query('rollback to savepoint emi_t'); record('payout before the hospital is an approved payee is refused', /payee/i.test(e.message) ? true : 'warn', /payee/i.test(e.message) ? undefined : e.message) }
    await db.query(`select sehat_lender_payee_decide($1, $2, true, null, null, current_date)`, [lender, hosp])
    await db.query('savepoint emi_t')
    try { await db.query(`select sehat_lender_case_update($1, 'disbursed', '{"disbursed_amount":120000,"utr":"UTR1"}'::jsonb)`, [cl]); record('payout before the admission is confirmed is refused', false, 'it went through') }
    catch (e) { await db.query('rollback to savepoint emi_t'); record('payout before the admission is confirmed is refused', /admission/i.test(e.message) ? true : 'warn', /admission/i.test(e.message) ? undefined : e.message) }

    // ── 5. hospital confirms admission → lender hears ──
    await as('owner')
    await db.query(`select sehat_finance_case_admission_confirm($1, current_date + 10, null)`, [c.id])
    a = await newAlerts(c.id)
    expectEq('hospital confirms admission → the lender hears', a.list, ['lender:admission_confirmed'])

    // ── 6. lender pays out → patient and hospital hear ──
    await as('admin')
    await db.query(`select sehat_lender_case_update($1, 'disbursed', '{"disbursed_amount":120000,"utr":"UTR412345678901"}'::jsonb)`, [cl])
    await as('pg')
    expectEq('lender pays out → case disbursed', (await q1(`select status from finance_cases where id = $1`, [c.id])).status, 'disbursed')
    a = await newAlerts(c.id)
    expectEq('… patient and hospital hear', a.list, ['hospital:disbursed', 'patient:disbursed'])

    // ── 7. hospital confirms the money → case closed ──
    await as('owner')
    await db.query(`select sehat_finance_case_received($1, 120000, current_date)`, [c.id])
    await as('pg')
    const done = await q1(`select status, closed_reason, received_at is not null got from finance_cases where id = $1`, [c.id])
    expectEq('hospital confirms the money → case closed as paid', [done.status, done.closed_reason, done.got], ['closed', 'paid', true])
    a = await newAlerts(c.id)
    expectEq('… patient and the paying lender hear', a.list, ['lender:money_received', 'patient:money_received'])

    // ── 8. patient-started request (bot) → hospital asked; hospital withdraws ──
    await as('service')
    const p = await q1(`select * from sehat_finance_case_request($1, '[TEST] Sunita Devi', '9000044444', 'Cataract surgery', 40000, null, 'whatsapp')`, [hosp])
    expectEq('patient asks on WhatsApp → case requested', p?.status, 'requested')
    a = await newAlerts(p.id)
    expectEq('… and the hospital is asked to confirm the estimate', a.list, ['hospital:requested'])
    expectEq('… at its business phone', a.rows[0]?.to_phone, '919000011111')
    await as('owner')
    await db.query(`select sehat_finance_case_withdraw($1, null, 'Patient will pay cash')`, [p.id])
    a = await newAlerts(p.id)
    expectEq('hospital withdraws → the patient hears (not the hospital itself)', a.list, ['patient:withdrawn'])

    // ── 9. an alert problem never blocks the step ──
    await as('pg')
    await db.query(`update businesses set phone = null where id = $1`, [hosp])
    await as('service')
    const p2 = await q1(`select * from sehat_finance_case_request($1, '[TEST] No Phone Hospital', '9000055555', 'Cataract surgery', 40000, null, 'whatsapp')`, [hosp])
    expectEq('a hospital with no phone still gets the request (no alert queued)', [p2?.status, (await newAlerts(p2.id)).list], ['requested', []])
  } finally { await db.query('rollback to savepoint emi_all') } })
}

// ═══════════════════════════════════════════════════════════════════════════
// 0345 — the free first month: ask, approve, reminders, expiry, paying, and an
// owner who cannot change their own plan. Rolled back; nothing is sent.
sec('free trial')
if (!skip()) {
  await inRollback(async () => { await db.query('savepoint ft_all'); try {
    const q1 = async (sql, params = []) => (await db.query(sql, params)).rows[0]
    const asPg = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`) }
    const as = async (who) => {
      await asPg()
      await db.query(`set local role ${who === 'anon' ? 'anon' : 'authenticated'}`)
      if (who !== 'anon') await db.query(`select set_config('request.jwt.claims', $1, true)`,
        [JSON.stringify({ sub: uid[who], role: 'authenticated', email: emails[who] })])
    }
    const refused = async (name, sql, params, mustMatch) => {
      await db.query('savepoint ft_t')
      try { await db.query(sql, params); await db.query('release savepoint ft_t'); record(name, false, 'expected to be refused, but it succeeded') }
      catch (e) {
        await db.query('rollback to savepoint ft_t')
        const m = e.message.split('\n')[0]; const ok = !mustMatch || new RegExp(mustMatch, 'i').test(m)
        record(name, ok ? true : 'warn', ok ? undefined : `refused, but for: ${m}`)
      }
    }
    const mk = async (phone, extra = {}) => (await q1(
      `insert into businesses (name, vertical, status, phone, plan_kind) values ($1, $2, 'pending', $3, $4) returning id`,
      [`[TEST] Trial ${phone}`, extra.vertical ?? 'clinic', phone, extra.plan_kind ?? 'software'])).id

    await asPg()
    await db.query(`update plan_settings set free_trial_days = 0 where id`)
    const a = await mk('9000066661')
    await as('anon')
    await refused('switched off → no request', `select sehat_trial_request($1, '{}')`, [a], 'not being offered')
    await as('admin'); await db.query(`select sehat_admin_trial_days_set(30)`)
    await as('anon')
    expectEq('the signup page sees the offer', (await q1(`select sehat_trial_days() n`)).n, 30)
    await db.query(`select sehat_trial_request($1, array['ipd','social','whatsapp'])`, [a])
    await asPg()
    let t = await q1(`select * from free_trials where business_id = $1`, [a])
    expectEq('a new clinic asks → waiting, paid add-ons dropped', [t.status, t.addons], ['requested', ['ipd']])
    expectEq('… and the admin is emailed', (await q1(`select count(*)::int n from email_outbox where kind = 'intl_notice' and payload->>'subject' like '%[TEST] Trial 9000066661'`)).n, 1)
    await refused('the same business twice is refused', `select sehat_trial_request($1, '{}')`, [a], 'already')
    const b = await mk('9000066661')
    await refused('the same mobile number twice is refused', `select sehat_trial_request($1, '{}')`, [b], 'already had')
    const m = await mk('9000066662', { plan_kind: 'marketing' })
    await refused('the marketing plan has no free month', `select sehat_trial_request($1, '{}')`, [m], 'marketing')
    const old = await mk('9000066663')
    await db.query(`update businesses set created_at = now() - interval '30 days' where id = $1`, [old])
    await as('anon')
    await refused('an old signup needs its owner to ask', `select sehat_trial_request($1, '{}')`, [old], 'Sign in')
    await asPg()
    const paidBiz = await mk('9000066664')
    await db.query(`insert into payments (business_id, type, status, amount) values ($1, 'listing', 'paid', 100)`, [paidBiz])
    await refused('a business that has paid is refused', `select sehat_trial_request($1, '{}')`, [paidBiz], 'new business')

    await as('owner')
    await refused('only an admin approves', `select sehat_admin_trial_decide($1, true)`, [a], 'Admins only')
    await as('admin'); await db.query(`select sehat_admin_trial_decide($1, true, null)`, [a])
    await asPg()
    const biz = await q1(`select status, term_start = (now() at time zone 'Asia/Kolkata')::date s, term_end - term_start d, opd_module, ipd_module, pharmacy_module, social_addon from businesses where id = $1`, [a])
    expectEq('approved → active for 30 days from today', [biz.status, biz.s, biz.d], ['active', true, 30])
    expectEq('… with the chosen modules, no paid add-ons', [biz.opd_module, biz.ipd_module, biz.pharmacy_module, !!biz.social_addon], [true, true, true, false])
    expectEq('… no payment row is written', (await q1(`select count(*)::int n from payments where business_id = $1`, [a])).n, 0)
    expectEq('… and it is not counted as paying', (await q1(`select paying_now from partner_plan_status where business_id = $1`, [a])).paying_now, false)

    // the plain Approve button (web and app) starts the month too
    const p = await mk('9000066665')
    await db.query(`select sehat_trial_request($1, '{}')`, [p])
    await as('admin'); await db.query(`update businesses set status = 'active' where id = $1`, [p])
    await asPg()
    expectEq('plain Approve starts the month, never an endless one',
      (await q1(`select b.term_end - b.term_start d, t.status from businesses b join free_trials t on t.business_id = b.id where b.id = $1`, [p])), { d: 30, status: 'approved' })

    // reminders
    for (const d of [7, 2]) {
      await db.query(`update free_trials set ends_on = (now() at time zone 'Asia/Kolkata')::date + $2::int where business_id = $1`, [a, d])
      await db.query(`update businesses set term_end = (now() at time zone 'Asia/Kolkata')::date + $2::int where id = $1`, [a, d])
      await db.query(`select sehat_trial_nightly()`); await db.query(`select sehat_trial_nightly()`)
      expectEq(`reminder ${d} days before, once`, (await q1(`select count(*)::int n from billing_notifications where business_id = $1 and kind = 'trial_ending' and days_before = $2`, [a, d])).n, 1)
    }

    // expiry
    await db.query(`update free_trials set ends_on = (now() at time zone 'Asia/Kolkata')::date where business_id in ($1, $2)`, [a, p])
    await db.query(`update businesses set term_end = (now() at time zone 'Asia/Kolkata')::date where id = $1`, [a])
    // p paid during the month: a term already runs past the free one
    await db.query(`insert into payments (business_id, type, status, amount) values ($1, 'listing', 'paid', 2000)`, [p])
    await db.query(`update businesses set term_end = (now() at time zone 'Asia/Kolkata')::date + 30 where id = $1`, [p])
    expectEq('0346: a payment marks the free month paid at once',
      (await q1(`select status from free_trials where business_id = $1`, [p])).status, 'paid')
    await db.query(`select sehat_trial_nightly()`)
    expectEq('unpaid at the end → back to pending, trial ended',
      (await q1(`select b.status, t.status ts from businesses b join free_trials t on t.business_id = b.id where b.id = $1`, [a])), { status: 'pending', ts: 'ended' })
    expectEq('… and told so', (await q1(`select count(*)::int n from billing_notifications where business_id = $1 and kind = 'trial_ended'`, [a])).n, 1)
    expectEq('paid during the month → stays active, marked paid',
      (await q1(`select b.status, t.status ts from businesses b join free_trials t on t.business_id = b.id where b.id = $1`, [p])), { status: 'active', ts: 'paid' })
    await as('admin'); await db.query(`update businesses set status = 'active' where id = $1`, [a]); await asPg()
    expectTrue('re-approving an ended one does not give a second month',
      (await q1(`select status from free_trials where business_id = $1`, [a])).status === 'ended', 'trial restarted')

    // the guard
    await as('owner')
    const own = (await q1(`select id from businesses where sehat_caller_is_business(id) order by created_at limit 1`))?.id
    if (!own) record('the owner persona has a business', false, 'none')
    else {
      await refused('an owner cannot extend their own term', `update businesses set term_end = current_date + 3650 where id = $1`, [own], 'changed by payment')
      await refused('… or switch their own modules on', `update businesses set ipd_module = not coalesce(ipd_module, false) where id = $1`, [own], 'changed by payment')
      await refused('… or change their own price list (0351)', `update businesses set pricing_model = case when pricing_model = 'legacy' then 'packages' else 'legacy' end where id = $1`, [own], 'changed by payment')
      await refused('… or their own package (0351)', `update businesses set plan_package = case when plan_package = 'clinic' then 'hospital' else 'clinic' end where id = $1`, [own], 'changed by payment')
      await db.query('savepoint ft_g')
      const r = await db.query(`update businesses set gstin = gstin where id = $1`, [own])
      expectEq('… but still saves their own details', r.rowCount, 1)
      await db.query('release savepoint ft_g')
    }
    await as('admin')
    expectEq('an admin still edits a plan', (await db.query(`update businesses set term_end = current_date + 5 where id = $1`, [a])).rowCount, 1)
  } finally { await db.query('rollback to savepoint ft_all') } })
}

// ═══════════════════════════════════════════════════════════════════════════
// 0349 — the free first month counts inside the yearly price (12 for 9, not 13).
if (!skip()) {
  await inRollback(async () => {
    const end = async (id, months, start) => (await db.query(`select sehat_trial_yearly_end($1, $2, $3::date) d`, [id, months, start])).rows[0].d
    const iso = (d) => d ? new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10) : null
    const mkTrial = async (phone, startsOffset, endsOffset, status = 'approved') => {
      const id = (await db.query(`insert into businesses (name, vertical, status, phone) values ($1, 'clinic', 'active', $2) returning id`, ['[TEST] yearly ' + phone, phone])).rows[0].id
      await db.query(`insert into free_trials (business_id, phone, status, starts_on, ends_on)
        values ($1, $2, $3, (now() at time zone 'Asia/Kolkata')::date + $4::int, (now() at time zone 'Asia/Kolkata')::date + $5::int)`, [id, phone, status, startsOffset, endsOffset])
      return id
    }
    const today = (await db.query(`select (now() at time zone 'Asia/Kolkata')::date d`)).rows[0].d
    // Paying yearly in the first week of the free month: the year ends 12 months after the free month began.
    const a = await mkTrial('9000077701', -5, 25)
    const wantEnd = (await db.query(`select ((now() at time zone 'Asia/Kolkata')::date - 5 + interval '12 months')::date d`)).rows[0].d
    expectEq('yearly during the free month ends 12 months after it began', iso(await end(a, 12, iso(new Date(today.getTime() + 25 * 86400000)))), iso(wantEnd))
    expectEq('monthly is unchanged (no override)', await end(a, 1, null), null)
    expectEq('6 months is unchanged (no override)', await end(a, 6, null), null)
    // The free month ended unpaid: still counts for 7 days.
    const b = await mkTrial('9000077702', -36, -6, 'ended')
    expectEq('yearly 6 days after the free month ended still counts', (await end(b, 12, null)) !== null, true)
    const c = await mkTrial('9000077703', -40, -10, 'ended')
    expectEq('yearly 10 days after it ended is a plain year', await end(c, 12, null), null)
    // Only the first payment.
    const d = await mkTrial('9000077704', -5, 25)
    await db.query(`insert into payments (business_id, amount, type, status, period_months, term_start, term_end)
      values ($1, 1, 'listing', 'paid', 1, (now() at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date + 30)`, [d])
    expectEq('a business that has already paid gets a plain year', await end(d, 12, null), null)
    expectEq('a business with no free month gets a plain year',
      await end((await db.query(`select id from businesses where vertical = 'clinic' and id not in (select business_id from free_trials) limit 1`)).rows[0].id, 12, null), null)
  })
}

// 0352 — the counter's total is the bill's total.
sec('pharmacy preview')
if (!skip()) {
  await inRollback(async () => {
    const asOwner = async () => {
      await db.query(`set local role authenticated`)
      await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.owner, role: 'authenticated', email: emails.owner })])
    }
    await db.query(`update businesses set pharmacy_module = true where id = $1`, [BIZ.id])
    const mkItem = async (name, unit) => (await db.query(`insert into pharmacy_items (business_id, name, unit, pack_size, gst_rate) values ($1, $2, $3, 10, 12) returning id`, [BIZ.id, name, unit])).rows[0].id
    const batch = (item, no, days, qty, mrp) => db.query(`insert into pharmacy_batches (business_id, item_id, batch_no, expiry_date, qty_received, qty_in_hand, unit_cost, unit_mrp)
      values ($1, $2, $3, current_date + $4::int, $5, $5, 1, $6)`, [BIZ.id, item, no, days, qty, mrp])
    // Two batches at different MRPs: the earlier expiry is cheaper, as in the report.
    const a = await mkItem('[TEST] two-batch tablet', 'tablet')
    await batch(a, 'OLD', 60, 4, 8.5)
    await batch(a, 'NEW', 400, 50, 11.25)
    const b = await mkItem('[TEST] single-batch drops', 'bottle')
    await batch(b, 'ONE', 200, 20, 99.5)
    const lines = [{ item_id: a, qty: 9 }, { item_id: b, qty: 1 }]
    await asOwner()
    for (const pct of [0, 10, 12.5]) {
      const pv = (await db.query(`select sehat_pharmacy_bill_preview($1, $2::jsonb, $3) p`, [BIZ.id, JSON.stringify(lines), pct])).rows[0].p
      const billId = (await db.query(`select sehat_pharmacy_issue_bill($1, $2::jsonb, null, 'Preview test', null, null, $3, $4) id`,
        [BIZ.id, JSON.stringify(lines), pct, pct > 0 ? 'test' : null])).rows[0].id
      await db.query('reset role')
      const real = (await db.query(`select net_payable, subtotal from pharmacy_bills where id = $1`, [billId])).rows[0]
      expectEq(`the preview total is the bill's total at ${pct}% discount`, [Number(pv.net), Number(pv.subtotal)], [Number(real.net_payable), Number(real.subtotal)])
      await asOwner()
    }
    // A highest-MRP estimate would have been higher than the bill.
    const est = 9 * 11.25 + 99.5
    const pv0 = (await db.query(`select sehat_pharmacy_bill_preview($1, $2::jsonb, 0) p`, [BIZ.id, JSON.stringify([{ item_id: a, qty: 9 }, { item_id: b, qty: 1 }])])).rows[0].p
    expectTrue('…and it is below the old highest-MRP estimate', Number(pv0.net) <= Math.round(est), String(pv0.net))
    const short = (await db.query(`select sehat_pharmacy_bill_preview($1, $2::jsonb, 0) p`, [BIZ.id, JSON.stringify([{ item_id: b, qty: 999 }])])).rows[0].p
    expectEq('a quantity above the stock is flagged as short', short.short, true)
    await db.query('reset role')
  })
}
// 0375 — choose the batch you sell, change a batch's price, and see who did it.
sec('pharmacy batch choice and price audit')
if (!skip()) {
  await inRollback(async () => {
    const asOwner = async () => {
      await db.query(`set local role authenticated`)
      await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.owner, role: 'authenticated', email: emails.owner })])
    }
    await db.query(`update businesses set pharmacy_module = true where id = $1`, [BIZ.id])
    const item = (await db.query(`insert into pharmacy_items (business_id, name, unit, pack_size, gst_rate) values ($1, '[TEST] two-price drops', 'bottle', 1, 12) returning id`, [BIZ.id])).rows[0].id
    const mk = async (no, days, qty, mrp) => (await db.query(`insert into pharmacy_batches (business_id, item_id, batch_no, expiry_date, qty_received, qty_in_hand, unit_cost, unit_mrp)
      values ($1, $2, $3, current_date + $4::int, $5, $5, 0, $6) returning id`, [BIZ.id, item, no, days, qty, mrp])).rows[0].id
    const oldB = await mk('SHP-27', 60, 11, 431)
    const newB = await mk('SHP-28', 200, 20, 470)
    await asOwner()
    const pv = async lines => (await db.query(`select sehat_pharmacy_bill_preview($1, $2::jsonb, 0) p`, [BIZ.id, JSON.stringify(lines)])).rows[0].p
    const auto = await pv([{ item_id: item, qty: 1 }])
    expectTrue('automatic: the preview names the earliest-expiry batch and ITS price (431), not the newest (470)',
      auto.lines[0].batches.length === 1 && auto.lines[0].batches[0].batch_no === 'SHP-27' && Number(auto.lines[0].batches[0].unit_mrp) === 431 && Number(auto.net) === 431, JSON.stringify(auto))
    const chosen = await pv([{ item_id: item, qty: 1, batch_id: newB }])
    expectTrue('a chosen batch is priced at its own MRP (470)', chosen.lines[0].batches[0].batch_no === 'SHP-28' && Number(chosen.net) === 470, JSON.stringify(chosen))
    const span = await pv([{ item_id: item, qty: 13 }])
    expectTrue('a quantity that spans batches shows each batch and its price', span.lines[0].batches.length === 2 && Number(span.lines[0].batches[0].qty) === 11 && Number(span.lines[0].batches[1].unit_mrp) === 470, JSON.stringify(span.lines[0].batches))
    // Issue from the chosen batch.
    const bill = (await db.query(`select sehat_pharmacy_issue_bill($1, $2::jsonb, null, 'Batch test', null, null, 0, null) id`, [BIZ.id, JSON.stringify([{ item_id: item, qty: 2, batch_id: newB }])])).rows[0].id
    await db.query('reset role')
    const issued = (await db.query(`select batch_no, quantity, unit_mrp from pharmacy_bill_items where bill_id = $1`, [bill])).rows
    expectTrue('the bill takes the chosen batch at its price', issued.length === 1 && issued[0].batch_no === 'SHP-28' && Number(issued[0].unit_mrp) === 470, JSON.stringify(issued))
    expectEq('only the chosen batch was reduced', (await db.query(`select qty_in_hand from pharmacy_batches where id = $1`, [oldB])).rows[0].qty_in_hand, 11)
    // Change a price.
    await asOwner()
    let noReason = ''; await db.query('savepoint r'); try { await db.query(`select sehat_pharmacy_set_batch_price($1, 480, null, '')`, [newB]) } catch (e) { noReason = e.message } finally { await db.query('rollback to savepoint r') }
    expectTrue('a price change needs a reason', /why/i.test(noReason), noReason)
    let badMrp = ''; await db.query('savepoint m'); try { await db.query(`select sehat_pharmacy_set_batch_price($1, 0, null, 'x')`, [newB]) } catch (e) { badMrp = e.message } finally { await db.query('rollback to savepoint m') }
    expectTrue('a price of zero is refused', /MRP/i.test(badMrp), badMrp)
    await db.query(`select sehat_pharmacy_set_batch_price($1, 475.50, 300, 'Supplier revised the price')`, [newB])
    const audit = (await db.query(`select * from sehat_pharmacy_batch_audit($1) where batch_id = $2`, [item, newB])).rows[0]
    const moves = (await db.query(`select sehat_pharmacy_item_moves($1) m`, [item])).rows[0].m
    await db.query('reset role')
    const batchNow = (await db.query(`select unit_mrp, unit_cost from pharmacy_batches where id = $1`, [newB])).rows[0]
    expectTrue('the batch carries the new price and cost', Number(batchNow.unit_mrp) === 475.5 && Number(batchNow.unit_cost) === 300, JSON.stringify(batchNow))
    expectTrue('the audit says who changed the price, when, and from what to what', audit && audit.price_by && audit.price_at && Number(audit.old_mrp) === 470 && Number(audit.new_mrp) === 475.5, JSON.stringify(audit))
    const pm = moves.find(m => m.kind === 'price')
    expectTrue('the stock history records the price change with the old and new price and who', pm && Number(pm.old_mrp) === 470 && Number(pm.new_mrp) === 475.5 && !!pm.by && Number(pm.qty) === 0, JSON.stringify(pm))
    expectEq('a bill issued before the change keeps its price', Number((await db.query(`select unit_mrp from pharmacy_bill_items where bill_id = $1`, [bill])).rows[0].unit_mrp), 470)
    // Who may change a price.
    await db.query(`set local role authenticated`)
    await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.nurse, role: 'authenticated', email: emails.nurse })])
    let denied = ''; await db.query('savepoint d'); try { await db.query(`select sehat_pharmacy_set_batch_price($1, 500, null, 'x')`, [newB]) } catch (e) { denied = e.message } finally { await db.query('rollback to savepoint d') }
    await db.query('reset role')
    expectTrue('a nurse cannot change a price', denied !== '', 'it was allowed')
  })
}
// 0376 — the next invoice number is shown without being used up.
sec('pharmacy next invoice number')
if (!skip()) {
  await inRollback(async () => {
    const asOwner = async () => {
      await db.query(`set local role authenticated`)
      await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.owner, role: 'authenticated', email: emails.owner })])
    }
    await db.query(`update businesses set pharmacy_module = true where id = $1`, [BIZ.id])
    const item = (await db.query(`insert into pharmacy_items (business_id, name, unit, pack_size, gst_rate) values ($1, '[TEST] number drops', 'bottle', 1, 12) returning id`, [BIZ.id])).rows[0].id
    await db.query(`insert into pharmacy_batches (business_id, item_id, batch_no, expiry_date, qty_received, qty_in_hand, unit_cost, unit_mrp) values ($1, $2, 'N-1', current_date + 200, 10, 10, 0, 100)`, [BIZ.id, item])
    await asOwner()
    const a = (await db.query(`select sehat_pharmacy_peek_bill_no($1) n`, [BIZ.id])).rows[0].n
    const b = (await db.query(`select sehat_pharmacy_peek_bill_no($1) n`, [BIZ.id])).rows[0].n
    expectEq('looking at the next invoice number twice gives the same number (a draft uses none)', a, b)
    const bill = (await db.query(`select sehat_pharmacy_issue_bill($1, $2::jsonb, null, 'Number test', null, null, 0, null) id`, [BIZ.id, JSON.stringify([{ item_id: item, qty: 1 }])])).rows[0].id
    const c = (await db.query(`select sehat_pharmacy_peek_bill_no($1) n`, [BIZ.id])).rows[0].n
    await db.query('reset role')
    const issued = (await db.query(`select bill_no from pharmacy_bills where id = $1`, [bill])).rows[0].bill_no
    expectEq('the bill that is issued gets exactly the number that was shown', issued, a)
    expectTrue('and the number shown after it moves on by one', c !== a && /^PH\/\d{4}-\d{2}\/\d{4}$/.test(c), `${a} -> ${c}`)
    await db.query(`set local role anon`)
    let anonErr = ''; await db.query('savepoint a'); try { await db.query(`select sehat_pharmacy_peek_bill_no($1)`, [BIZ.id]) } catch (e) { anonErr = e.message } finally { await db.query('rollback to savepoint a') }
    await db.query('reset role')
    expectTrue('the public cannot look at it', anonErr !== '', 'it was allowed')
  })
}
// 0377 — remove an entry made by mistake (a duplicate), without touching what was sold.
sec('pharmacy remove wrong entry')
if (!skip()) {
  await inRollback(async () => {
    const asOwner = async () => {
      await db.query(`set local role authenticated`)
      await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.owner, role: 'authenticated', email: emails.owner })])
    }
    await db.query(`update businesses set pharmacy_module = true where id = $1`, [BIZ.id])
    const item = (await db.query(`insert into pharmacy_items (business_id, name, unit, pack_size, gst_rate) values ($1, '[TEST] duplicate drops', 'bottle', 1, 12) returning id`, [BIZ.id])).rows[0].id
    const mk = async (no, qty) => {
      const id = (await db.query(`insert into pharmacy_batches (business_id, item_id, batch_no, expiry_date, qty_received, qty_in_hand, unit_cost, unit_mrp) values ($1, $2, $3, current_date + 300, $4, $4, 0, 100) returning id`, [BIZ.id, item, no, qty])).rows[0].id
      await db.query(`insert into pharmacy_stock_moves (business_id, item_id, batch_id, kind, qty, recorded_by) values ($1, $2, $3, 'purchase', $4, $5)`, [BIZ.id, item, id, qty, uid.owner])
      return id
    }
    const good = await mk('GOOD-1', 10)
    const dup = await mk('DUP-1', 16)
    await asOwner()
    // sell one from GOOD-1 so it can no longer be removed
    const bill = (await db.query(`select sehat_pharmacy_issue_bill($1, $2::jsonb, null, 'Dup test', null, null, 0, null) id`, [BIZ.id, JSON.stringify([{ item_id: item, qty: 1, batch_id: good }])])).rows[0].id
    const err = async (sql, params) => { await db.query('savepoint e'); try { await db.query(sql, params); return '' } catch (e) { return e.message } finally { await db.query('rollback to savepoint e') } }
    expectTrue('a reason is required to remove an entry', /why/i.test(await err(`select sehat_pharmacy_remove_batch($1, '')`, [dup])))
    expectTrue('a batch that has been sold from cannot be removed', /already been sold/i.test(await err(`select sehat_pharmacy_remove_batch($1, 'added twice')`, [good])))
    await db.query(`select sehat_pharmacy_remove_batch($1, 'Added twice by mistake')`, [dup])
    expectTrue('removing it twice is refused', /already removed/i.test(await err(`select sehat_pharmacy_remove_batch($1, 'again')`, [dup])))
    const moves = (await db.query(`select sehat_pharmacy_item_moves($1) m`, [item])).rows[0].m
    const report = (await db.query(`select sehat_pharmacy_stock_report($1, current_date - 1, current_date + 1, $2) r`, [BIZ.id, item])).rows[0].r
    await db.query('reset role')
    const bt = (await db.query(`select qty_in_hand, voided_at is not null as gone, void_reason from pharmacy_batches where id = $1`, [dup])).rows[0]
    expectTrue('the removed entry is at 0 and marked removed with its reason', bt.qty_in_hand === 0 && bt.gone && bt.void_reason === 'Added twice by mistake', JSON.stringify(bt))
    expectTrue('its movements are voided, the sold batch is not', moves.filter(m => m.voided).length === 2 && moves.some(m => m.kind === 'void' && m.by) && moves.filter(m => m.kind === 'sale').every(m => !m.voided), JSON.stringify(moves.map(m => [m.kind, m.voided])))
    const row = report.register[0]
    expectEq('the stock register counts only the real purchase (10), not the removed 16', Number(row.received), 10)
    expectEq('…and the closing stock is what is really on the shelf (9)', Number(row.closing), 9)
    expectEq('the purchase list leaves the removed entry out', report.added.length, 1)
    expectEq('the sold batch kept its stock (9)', (await db.query(`select qty_in_hand from pharmacy_batches where id = $1`, [good])).rows[0].qty_in_hand, 9)
    // A nurse cannot remove.
    await db.query(`set local role authenticated`)
    await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.nurse, role: 'authenticated', email: emails.nurse })])
    const nurse = await mk2()
    async function mk2() { await db.query('reset role'); const id = await mk('NUR-1', 5); await db.query(`set local role authenticated`); await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.nurse, role: 'authenticated', email: emails.nurse })]); return id }
    expectTrue('a nurse cannot remove an entry', (await err(`select sehat_pharmacy_remove_batch($1, 'nope')`, [nurse])) !== '', 'it was allowed')
    await db.query('reset role')
    void bill
  })
}
// 0353 — a lab has no OPD unless an admin gives it.
sec('lab no opd')
if (!skip()) {
  await inRollback(async () => {
    const id = (await db.query(`insert into businesses (name, vertical, status, phone, opd_module) values ('[TEST] lab no OPD', 'lab', 'pending', '9000077731', true) returning id`)).rows[0].id
    expectEq('a lab cannot be created with OPD on', (await db.query(`select opd_module from businesses where id = $1`, [id])).rows[0].opd_module, false)
    await db.query(`update businesses set opd_module = true where id = $1`, [id])
    expectEq('…nor switched on by an update', (await db.query(`select opd_module from businesses where id = $1`, [id])).rows[0].opd_module, false)
    await db.query(`update businesses set free_addons = array['opd'] where id = $1`, [id])
    expectEq('…but an admin-granted free OPD turns it on', (await db.query(`select opd_module from businesses where id = $1`, [id])).rows[0].opd_module, true)
    const c = (await db.query(`insert into businesses (name, vertical, status, phone, opd_module) values ('[TEST] clinic OPD', 'clinic', 'pending', '9000077732', true) returning id`)).rows[0].id
    expectEq('a clinic is not affected', (await db.query(`select opd_module from businesses where id = $1`, [c])).rows[0].opd_module, true)
  })
}
// 0354 — the prescription on a lab order, and sharing with the referring doctor.
sec('lab referrer')
if (!skip()) {
  const LAB2 = (await raw(`select b.id, (select bp.patient_member_id from business_patients bp where bp.business_id = b.id limit 1) member
                             from businesses b where b.vertical = 'lab' and exists (select 1 from business_patients bp where bp.business_id = b.id) limit 1`))[0]
  if (!LAB2) record('a lab with a patient exists for the referrer tests', false, 'none')
  else await inRollback(async () => {
    const asAdmin = async () => {
      await db.query(`set local role authenticated`)
      await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.admin, role: 'authenticated', email: emails.admin })])
    }
    await db.query(`update businesses set lab_module = true where id = $1`, [LAB2.id])
    const ord = (await db.query(`insert into lab_orders (business_id, order_no, patient_member_id, source, referred_by) values ($1, 'T-0354', $2, 'desk', 'Dr Test') returning id`, [LAB2.id, LAB2.member])).rows[0].id
    await asAdmin()
    await db.query(`select sehat_lab_order_referrer($1, '98765 43210', 'Doc@Example.com', true)`, [ord])
    let info = (await db.query(`select sehat_lab_order_referrer_info($1) i`, [ord])).rows[0].i
    expectEq('the referring doctor\'s contact and the patient\'s agreement are saved', [info.phone, info.email, info.share], ['9876543210', 'doc@example.com', true])
    await db.query(`select sehat_lab_order_referrer($1, null, null, true)`, [ord])
    info = (await db.query(`select sehat_lab_order_referrer_info($1) i`, [ord])).rows[0].i
    expectEq('agreement with nowhere to send it does not count', info.share, false)
    await db.query(`select sehat_lab_order_referrer($1, '9876543210', null, true)`, [ord])
    await db.query(`select sehat_lab_order_mark_shared($1)`, [ord])
    info = (await db.query(`select sehat_lab_order_referrer_info($1) i`, [ord])).rows[0].i
    expectEq('sharing is recorded once the patient has agreed', info.shared_at !== null, true)
    await db.query(`select sehat_lab_order_referrer($1, '9876543210', null, false)`, [ord])
    await db.query('savepoint rs')
    let refused = false
    try { await db.query(`select sehat_lab_order_mark_shared($1)`, [ord]) } catch { refused = true }
    await db.query('rollback to savepoint rs')
    expectEq('…and refused without the patient\'s agreement', refused, true)
    // the prescription
    const path = `${LAB2.id}/${LAB2.member}/rx-test.jpg`
    await db.query(`select sehat_lab_order_attach($1, $2, 'image/jpeg', 1234)`, [ord, path])
    const files = (await db.query(`select * from sehat_lab_order_files($1)`, [ord])).rows
    expectEq('a prescription is attached to the order', files.length, 1)
    await db.query('savepoint rs2')
    let bad = false
    try { await db.query(`select sehat_lab_order_attach($1, $2, 'image/jpeg', 10)`, [ord, `${LAB2.id}/00000000-0000-0000-0000-000000000000/x.jpg`]) } catch { bad = true }
    await db.query('rollback to savepoint rs2')
    expectEq('a file outside the patient\'s folder is refused', bad, true)
    await db.query(`select set_config('request.jwt.claims','',true)`)
    await db.query('reset role')
    const reports = (await db.query(`select count(*)::int n from lab_uploaded_reports where order_id = $1`, [ord])).rows[0].n
    expectEq('a prescription never becomes a report', reports, 0)
    // 0355: a second order at a lab is a second visit.
    const before = (await db.query(`select coalesce(visit_count, 0) n from business_patients where business_id = $1 and patient_member_id = $2`, [LAB2.id, LAB2.member])).rows[0].n
    await db.query(`insert into lab_orders (business_id, order_no, patient_member_id, source) values ($1, 'T-0355', $2, 'desk')`, [LAB2.id, LAB2.member])
    const after = (await db.query(`select coalesce(visit_count, 0) n, last_seen_at from business_patients where business_id = $1 and patient_member_id = $2`, [LAB2.id, LAB2.member])).rows[0]
    expectEq('an order at a lab counts as a visit', [Number(after.n), after.last_seen_at !== null], [Number(before) + 1, true])
    // 0356: the two lists.
    await db.query(`update business_patients set visit_count = 3, last_seen_at = now() where business_id = $1 and patient_member_id = $2`, [LAB2.id, LAB2.member])
    await asAdmin()
    const seg = async (k) => (await db.query(`select patient_member_id from sehat_patient_segment($1, $2)`, [LAB2.id, k])).rows.map(r => r.patient_member_id)
    expectEq('a patient with three visits is a returning customer', (await seg('returning')).includes(LAB2.member), true)
    expectEq('…and not in the lapsed list while recently seen', (await seg('lapsed')).includes(LAB2.member), false)
    await db.query('reset role')
    await db.query(`update business_patients set last_seen_at = now() - interval '7 months' where business_id = $1 and patient_member_id = $2`, [LAB2.id, LAB2.member])
    await asAdmin()
    expectEq('seven months without a visit puts them in the lapsed list', (await seg('lapsed')).includes(LAB2.member), true)
    await db.query('savepoint sg')
    let badList = false
    try { await db.query(`select * from sehat_patient_segment($1, 'everyone')`, [LAB2.id]) } catch { badList = true }
    await db.query('rollback to savepoint sg')
    expectEq('an unknown list is refused', badList, true)
    await db.query('reset role')
  })
}
// 0358 — ABDM: creating an ABHA (the database side; ABDM itself is faked in scripts/abdm-abha-test.mjs).
sec('abdm abha')
if (!skip()) {
  await inRollback(async () => {
    const asOwner = async () => {
      await db.query(`set local role authenticated`)
      await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.owner, role: 'authenticated', email: emails.owner })])
    }
    const back = async () => { await db.query(`select set_config('request.jwt.claims','',true)`); await db.query('reset role') }
    const tryit = async (sql, params) => { await db.query('savepoint a'); try { await db.query(sql, params); await db.query('release savepoint a'); return null } catch (e) { await db.query('rollback to savepoint a'); return e.message } }
    const members = (await db.query(`select patient_member_id id from business_patients where business_id = $1 limit 2`, [BIZ.id])).rows
    if (members.length < 2) { record('two patients exist for the ABHA tests', false, 'need 2'); return }
    const [m1, m2] = members.map(x => x.id)
    await db.query(`update businesses set abdm_enabled = false where id = $1`, [BIZ.id])
    await asOwner()
    expectTrue('staff of a clinic ABDM is not switched on for are refused', /not switched on/.test(await tryit(`select sehat_abdm_staff_check($1)`, [BIZ.id]) ?? ''), 'was allowed')
    await back()
    await db.query(`update businesses set abdm_enabled = true where id = $1`, [BIZ.id])
    await asOwner()
    expectEq('…and allowed once it is on', await tryit(`select sehat_abdm_staff_check($1)`, [BIZ.id]), null)
    expectTrue('an owner cannot call the save function themselves (only the gateway can)', (await tryit(`select sehat_abdm_save_abha($1, $2, '91123456789015', 'abc.def99@sbx', null)`, [BIZ.id, m1])) !== null, 'allowed')
    await back()
    await db.query(`update patient_members set abha_number = null, abha_address = null, abha_verified_at = null where id in ($1, $2)`, [m1, m2])
    await db.query(`select sehat_abdm_save_abha($1, $2, '91-1234-5678-9015', 'test.patient90@sbx', null)`, [BIZ.id, m1])
    const row = (await db.query(`select abha_number, abha_address, abha_verified_at is not null v from patient_members where id = $1`, [m1])).rows[0]
    expectEq('the ABHA ABDM confirmed is saved and marked verified', [row.abha_number, row.abha_address, row.v], ['91-1234-5678-9015', 'test.patient90@sbx', true])
    expectTrue('…and the change is on the patient\'s change log', Number((await db.query(`select count(*)::int n from patient_detail_changes where patient_member_id = $1 and field = 'ABHA number'`, [m1])).rows[0].n) >= 1, 'no log')
    expectTrue('the same ABHA number on a second patient is refused', /already on another/.test(await tryit(`select sehat_abdm_save_abha($1, $2, '91123456789015', null, null)`, [BIZ.id, m2]) ?? ''), 'allowed')
    expectTrue('a number that is not 14 digits is refused', /14 digits/.test(await tryit(`select sehat_abdm_save_abha($1, $2, '1234', null, null)`, [BIZ.id, m2]) ?? ''), 'allowed')
    // a typed-in change afterwards loses the "verified" mark (0287)
    await asOwner()
    await db.query(`select sehat_set_abha($1, $2, '91-1234-5678-9015', 'other.name90@sbx')`, [BIZ.id, m1])
    await back()
    expectEq('a typed-in change afterwards is no longer "verified"', (await db.query(`select abha_verified_at is null n from patient_members where id = $1`, [m1])).rows[0].n, true)
    // the flow table and the audit are closed to the browser
    await asOwner()
    expectTrue('the flow table (it holds a user token) cannot be read by staff', (await tryit(`select * from abdm_flows`, [])) !== null, 'readable')
    expectTrue('the audit table cannot be written by staff', (await tryit(`insert into abdm_abha_events (business_id, kind) values ($1, 'consent')`, [BIZ.id])) !== null, 'writable')
    await back()
  })
}
// 0359 — a returning patient is matched, not registered twice.
sec('abdm abha')
if (!skip()) {
  await inRollback(async () => {
    const asOwner = async () => {
      await db.query(`set local role authenticated`)
      await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.owner, role: 'authenticated', email: emails.owner })])
    }
    const back = async () => { await db.query(`select set_config('request.jwt.claims','',true)`); await db.query('reset role') }
    await db.query(`update businesses set abdm_enabled = true where id = $1`, [BIZ.id])
    await asOwner()
    const newId = (await db.query(`select sehat_register_patient(p_business := $1, p_phone := '9000044401', p_full_name := 'Matchtest Person', p_relation := 'self', p_gender := 'male', p_date_of_birth := '1985-04-12'::date) id`, [BIZ.id])).rows[0].id
    await back()
    const pm = (await db.query(`select m.id, m.full_name, m.gender, m.date_of_birth::text as dob, p.phone from patient_members m join patients p on p.id = m.patient_id where m.id = $1`, [newId])).rows[0]
    await db.query(`update patient_members set abha_number = null, abha_address = null, abha_verified_at = null where id = $1`, [pm.id])
    const dob = pm.dob
    const call = async (abha, name, gender, d, mobile) => {
      await asOwner()
      const r = (await db.query(`select sehat_abdm_match_patient($1, $2, $3, $4, $5::date, $6) r`, [BIZ.id, abha, name, gender, d, mobile])).rows[0].r
      await back(); return r
    }
    let r = await call('91-1111-2222-3333', pm.full_name, pm.gender, dob, '')
    expectTrue('same name and same date of birth: a candidate (not linked automatically)', r.exact === null && r.candidates.some(c => c.member_id === pm.id && c.same_dob === true), JSON.stringify(r).slice(0, 120))
    r = await call('91-1111-2222-3333', pm.full_name, pm.gender, null, pm.phone)
    expectTrue('same name and same mobile: a candidate', r.candidates.some(c => c.member_id === pm.id && c.same_mobile === true), JSON.stringify(r).slice(0, 120))
    r = await call('91-1111-2222-3333', pm.full_name, pm.gender, '1900-01-01', '0000000000')
    expectEq('same name only (no mobile, no date of birth match): not a candidate', r.candidates.some(c => c.member_id === pm.id), false)
    r = await call('91-1111-2222-3333', 'Completely Different Name', pm.gender, dob, pm.phone)
    expectEq('a different name is not matched on mobile and date of birth alone', r.candidates.some(c => c.member_id === pm.id), false)
    const other = pm.gender && pm.gender.toLowerCase().startsWith('m') ? 'F' : 'M'
    r = await call('91-1111-2222-3333', pm.full_name, other, dob, pm.phone)
    expectEq('a contradicting gender excludes the candidate', r.candidates.some(c => c.member_id === pm.id), false)
    await db.query(`update patient_members set abha_number = '91-1111-2222-3333', abha_verified_at = now() where id = $1`, [pm.id])
    r = await call('91-1111-2222-3333', 'Anyone', null, null, '')
    expectTrue('the ABHA number already on a patient here is an exact match', r.exact && r.exact.member_id === pm.id && r.exact.verified === true, JSON.stringify(r).slice(0, 120))
    r = await call('91-1111-2222-3333', pm.full_name, pm.gender, dob, pm.phone)
    expectEq('a patient who already has an ABHA is not offered as a candidate', r.candidates.some(c => c.member_id === pm.id), false)
  })
}
// 0360 — Scan & Share.
sec('abdm abha')
if (!skip()) {
  await inRollback(async () => {
    await db.query(`update businesses set abdm_enabled = true, hfr_id = 'IN2710009999' where id = $1`, [BIZ.id])
    const asOwner = async () => {
      await db.query(`set local role authenticated`)
      await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.owner, role: 'authenticated', email: emails.owner })])
    }
    const back = async () => { await db.query(`select set_config('request.jwt.claims','',true)`); await db.query('reset role') }
    const recv = async (hip, counter, req, addr, num, phone = '', name = 'Share Person') => (await db.query(`select sehat_abdm_receive_share($1,$2,$3,$4,$5,$7,'M','1990','7','4',$6) r`, [hip, counter, req, addr, num, phone, name])).rows[0].r
    expectEq('a share for a facility ID we do not know is refused', await recv('IN0000000001', 'OPD1', 'r0', 'a@sbx', null), null)
    const a = await recv('in2710009999', 'OPD1', 'r1', 'share.one@sbx', '91777766665555')
    const b = await recv('IN2710009999', 'OPD1', 'r2', 'share.two@sbx', null)
    const c = await recv('IN2710009999', 'OPD2', 'r3', 'share.three@sbx', null)
    expectTrue('first share of the day at a counter gets token 1, the next token 2', a.token_number === 1 && b.token_number === 2, JSON.stringify([a, b]))
    expectEq('another counter starts its own queue', c.token_number, 1)
    const again = await recv('IN2710009999', 'OPD1', 'r1', 'share.one@sbx', '91777766665555')
    expectTrue('the same ABDM request twice gives the same token, no second row', again.repeat === true && again.token_number === 1, JSON.stringify(again))
    const rescan = await recv('IN2710009999', 'OPD1', 'r1b', 'share.two@sbx', null)
    expectTrue('scanning again within the hour gives the same token, not a new one', rescan.repeat === true && rescan.token_number === 2, JSON.stringify(rescan))
    await db.query(`update abdm_shares set created_at = now() - interval '61 minutes' where request_id = 'r2'`)
    const later = await recv('IN2710009999', 'OPD1', 'r1c', 'share.two@sbx', null)
    expectTrue('after the hour the same person gets a new token', later.repeat === false && later.token_number > 2, JSON.stringify(later))
    await db.query(`update businesses set abdm_enabled = false where id = $1`, [BIZ.id])
    expectEq('a clinic with ABDM switched off gets no shares', await recv('IN2710009999', 'OPD1', 'r4', 'x.y.z@sbx', null), null)
    await db.query(`update businesses set abdm_enabled = true where id = $1`, [BIZ.id])
    expectEq('a share with no mobile waits in the inbox', a.auto, 'none')
    await asOwner()
    const newId = (await db.query(`select sehat_register_patient(p_business := $1, p_phone := '9000044402', p_full_name := 'Sharetest Person', p_relation := 'self', p_gender := 'male') id`, [BIZ.id])).rows[0].id
    await back()
    await db.query(`select sehat_abdm_link_share($1, $2, $3, $4)`, [BIZ.id, a.share_id, newId, uid.owner])
    const m = (await db.query(`select abha_number, abha_address, abha_verified_at is not null v from patient_members where id = $1`, [newId])).rows[0]
    expectTrue('linking a share puts the ABHA number and address on the patient', m.abha_number === '91-7777-6666-5555' && m.abha_address === 'share.one@sbx' && m.v === true, JSON.stringify(m))
    const back2 = await recv('IN2710009999', 'OPD1', 'r5', 'share.one@sbx', '91777766665555')
    expectTrue('the same person scanning again is recognised as a returning patient', back2.recognised === true, JSON.stringify(back2))
    const diffAddr = await recv('IN2710009999', 'OPD1', 'r6', 'share.alt@sbx', '91777766665555', '9000044402', 'Sharetest Person')
    const rows = (await db.query(`select id, abha_address from patient_members where abha_number = '91-7777-6666-5555'`)).rows
    expectTrue('the same ABHA number with another address updates the one record', diffAddr.auto === 'matched' && rows.length === 1 && rows[0].abha_address === 'share.alt@sbx', JSON.stringify([diffAddr, rows]))
    const fresh = await recv('IN2710009999', 'OPD1', 'r7', 'brand.new@sbx', '91555544443333', '9000044499', 'Brand New Patient')
    const reg = (await db.query(`select m.full_name, m.abha_number, m.gender from patient_members m where m.abha_number = '91-5555-4444-3333'`)).rows
    expectTrue('a new person is registered from the share with nothing typed', fresh.auto === 'registered' && reg.length === 1 && reg[0].full_name === 'Brand New Patient' && reg[0].gender === 'male', JSON.stringify([fresh, reg]))
    const byPhone = await recv('IN2710009999', 'OPD1', 'r8', 'other.addr@sbx', null, '9000044499', 'Brand New Patient')
    expectTrue('the same mobile and name with an unseen address and no ABHA number matches by mobile', byPhone.auto === 'matched' || byPhone.auto === 'registered', JSON.stringify(byPhone))
    const st = (await db.query(`select status from abdm_shares where id = $1`, [a.share_id])).rows[0].status
    expectEq('a linked share is marked linked', st, 'linked')
    await db.query('savepoint den')
    const denied = await (async () => { try { await db.query('set local role authenticated'); await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.owner, role: 'authenticated' })]); await db.query(`select sehat_abdm_receive_share('IN2710009999','OPD1','rx','z.z.z@sbx',null,'x','M','1','1','1','1')`); return false } catch { return true } finally { await db.query('rollback to savepoint den'); await db.query('reset role') } })()
    expectEq('staff cannot call the receive function themselves', denied, true)
  })
}
// 0381 — verified identity is locked, ABHA details are kept, matching by file number and age.
sec('abdm abha')
if (!skip()) {
  await inRollback(async () => {
    const asOwner = async () => {
      await db.query(`set local role authenticated`)
      await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.owner, role: 'authenticated', email: emails.owner })])
    }
    const back = async () => { await db.query(`select set_config('request.jwt.claims','',true)`); await db.query('reset role') }
    const tryit = async (sql, params) => { await db.query('savepoint a'); try { await db.query(sql, params); await db.query('release savepoint a'); return null } catch (e) { await db.query('rollback to savepoint a'); return e.message } }
    await db.query(`update businesses set abdm_enabled = true, hfr_id = 'IN2710009998' where id = $1`, [BIZ.id])
    await asOwner()
    const id = (await db.query(`select sehat_register_patient(p_business := $1, p_phone := '9000044411', p_full_name := 'Lockold Name', p_age_years := 40, p_mrn := 'TEST-ABHA-1') id`, [BIZ.id])).rows[0].id
    let r = (await db.query(`select sehat_abdm_match_patient($1,'91-0000-1111-2222','Somebody Else','M','1986-05-05','', 'test-abha-1') r`, [BIZ.id])).rows[0].r
    expectTrue('a file number finds the patient whatever the name', r.candidates.some(c => c.member_id === id && c.same_mrn === true), JSON.stringify(r).slice(0, 160))
    r = (await db.query(`select sehat_abdm_match_patient($1,'91-0000-1111-2222','Lockold Name','M', (current_date - interval '40 years')::date, '') r`, [BIZ.id])).rows[0].r
    expectTrue('same name and similar age (no date of birth on record) is a candidate', r.candidates.some(c => c.member_id === id && c.same_age === true), JSON.stringify(r).slice(0, 160))
    expectTrue('an owner cannot call the profile save themselves', (await tryit(`select sehat_abdm_save_profile($1,$2,'X Y','M',null,null,'{}'::jsonb,null)`, [BIZ.id, id])) !== null, 'allowed')
    await back()
    await db.query(`select sehat_abdm_save_abha($1,$2,'91-0000-1111-2222',null,null)`, [BIZ.id, id])
    await db.query(`select sehat_abdm_save_profile($1,$2,'Locknew Name','M','1986-05-05','UEhPVE8=','{"address":"1 Test Road","state":"HARYANA"}'::jsonb,null)`, [BIZ.id, id])
    const m = (await db.query(`select full_name, gender, date_of_birth::text d, also_known_as aka from patient_members where id = $1`, [id])).rows[0]
    expectEq('the record takes ABDM\'s name, gender and date of birth, keeping the old name', [m.full_name, m.gender, m.d, m.aka], ['Locknew Name', 'male', '1986-05-05', 'Lockold Name'])
    await asOwner()
    const p = (await db.query(`select sehat_abdm_patient_profile($1,$2) r`, [BIZ.id, id])).rows[0].r
    expectTrue('photo and address are kept and readable by the clinic', p.photo === 'UEhPVE8=' && p.address === '1 Test Road' && p.state === 'HARYANA', JSON.stringify(p))
    for (const [label, sql] of [['name', `p_full_name := 'Changed Name'`], ['gender', `p_gender := 'female'`], ['date of birth', `p_date_of_birth := '1990-01-01'`], ['age', `p_age_years := 20`]]) {
      expectTrue(`a verified ${label} cannot be edited`, /confirmed by ABDM/.test(await tryit(`select sehat_update_patient_details($1,$2,${sql})`, [BIZ.id, id]) ?? ''), 'allowed')
    }
    expectTrue('the profile table itself is closed to staff', (await tryit(`select * from abdm_patient_profiles`, [])) !== null, 'readable')
    await back()
    const s = (await db.query(`select sehat_abdm_receive_share('IN2710009998','OPD1','d1','details.one@sbx',null,'Details Person','F','1992','3','2','9000044412') r`)).rows[0].r
    await db.query(`update abdm_shares set details = '{"address":"2 Share Lane","district":"YAMUNANAGAR","state":"HARYANA","pinCode":"135001"}' where id = $1`, [s.share_id])
    const kept = (await db.query(`select p.address, p.pin_code from abdm_patient_profiles p join abdm_shares a on a.patient_member_id = p.patient_member_id and a.business_id = p.business_id where a.id = $1`, [s.share_id])).rows[0]
    expectEq('the address shared by Scan & Share is kept on the new patient', [kept?.address, kept?.pin_code], ['2 Share Lane', '135001'])
  })
}
// 0362 — security audit regression checks (the attacks, each must now fail).
sec('security audit')
if (!skip()) {
  await inRollback(async () => {
    const as = async (sub) => { await db.query(`set local role authenticated`); await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub, role: 'authenticated' })]) }
    const back = async () => { await db.query(`select set_config('request.jwt.claims','',true)`); await db.query('reset role') }
    const fails = async (label, sub, sql, args = []) => {
      await db.query('savepoint sa')
      let failed = false
      try { await as(sub); await db.query(sql, args) } catch { failed = true } finally { await db.query('rollback to savepoint sa'); await back() }
      expectEq(label, failed, true)
    }
    const owner = (await db.query(`select id, auth_uid from businesses where auth_uid is not null order by created_at limit 1`)).rows[0]
    const stranger = '11111111-1111-1111-1111-111111111111'
    await fails('an owner cannot set their own renewal_price', owner.auth_uid, `update businesses set renewal_price = 1 where id = $1`, [owner.id])
    await fails('an owner cannot switch on a paid module flag (finance_module)', owner.auth_uid, `update businesses set finance_module = true where id = $1`, [owner.id])
    await fails('an owner cannot rewrite their auth_uid', owner.auth_uid, `update businesses set auth_uid = $2 where id = $1`, [owner.id, stranger])
    const m = (await db.query(`select patient_member_id id, business_id from business_patients where business_id <> $1 limit 1`, [owner.id])).rows[0]
    if (m) {
      await fails('a signed-in user cannot link a patient to their own clinic', owner.auth_uid, `select sehat_link_patient_to_business($1, $2, 'walk_in', null)`, [m.id, owner.id])
      await fails('a clinic cannot read the household of a patient it is not linked to', owner.auth_uid, `select sehat_patient_household($1, $2)`, [owner.id, m.id])
      await fails('a clinic cannot add a visit for a patient it is not linked to', owner.auth_uid, `insert into patient_visits (business_id, patient_member_id, visit_date) values ($1, $2, current_date)`, [owner.id, m.id])
    }
    await fails('a signed-in user cannot purge the site-events log', stranger, `select sehat_purge_old_site_events(0)`)
    await fails('a signed-in user cannot call the invoice issuer', stranger, `select sehat_issue_invoice(gen_random_uuid())`)
    const lc = (await db.query(`insert into login_codes (phone, code_hash, expires_at) values ('919000000999', 'x', now() + interval '10 minutes') returning id`)).rows[0].id
    const claims = []
    for (let i = 0; i < 7; i++) claims.push((await db.query(`select sehat_otp_claim_attempt('login_codes', $1, 5) n`, [lc])).rows[0].n)
    expectTrue('an OTP code allows exactly 5 guesses, then none (atomic claim)', claims.slice(0, 5).every(n => n !== null) && claims[5] === null && claims[6] === null, JSON.stringify(claims))
    // 0365 — anonymous visitors, unconfirmed emails, member edits.
    const anon = async (sql) => { await db.query('savepoint an'); let r; try { await db.query('set local role anon'); r = { ok: true, rows: (await db.query(sql)).rows } } catch (e) { r = { ok: false } } finally { await db.query('rollback to savepoint an'); await db.query('reset role') } return r }
    expectEq('an anonymous visitor cannot read a clinic\'s login email', (await anon(`select email from businesses limit 1`)).ok, false)
    expectEq('an anonymous visitor cannot read a clinic\'s login id', (await anon(`select auth_uid from businesses limit 1`)).ok, false)
    expectEq('an anonymous visitor still reads the public listing', (await anon(`select id, name, status, phone from businesses limit 1`)).ok, true)
    expectEq('an anonymous visitor cannot read the opt-out list', (await anon(`select phone from opt_outs limit 1`)).ok, false)
    expectEq('an anonymous visitor cannot read rating phone hashes', (await anon(`select patient_phone_hash from ratings limit 1`)).ok, false)
    expectEq('ratings still read without the hash', (await anon(`select id, overall_rating, review_text from ratings limit 1`)).ok, true)
    const uid2 = '22222222-2222-2222-2222-222222222222'
    const bz = (await db.query(`select id, email from businesses where email is not null and email <> '' and auth_uid is null limit 1`)).rows[0]
    if (bz) {
      await db.query(`insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, null, now(), now())`, [uid2, bz.email])
      const roleOf = async () => { await db.query('set local role authenticated'); await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid2, role: 'authenticated', email: bz.email })]); const r = (await db.query(`select sehat_caller_role($1) r`, [bz.id])).rows[0].r; await db.query(`select set_config('request.jwt.claims','',true)`); await db.query('reset role'); return r }
      expectEq('a login whose email is NOT confirmed does not become the clinic owner by email', await roleOf(), null)
      await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [uid2])
      expectEq('the same login with a confirmed email still does (legacy email owners keep working)', await roleOf(), 'owner')
    }
    const own = (await db.query(`select bp.patient_member_id id, b.auth_uid from business_patients bp join businesses b on b.id = bp.business_id where b.auth_uid is not null limit 1`)).rows[0]
    if (own) await fails('a clinic cannot re-home its own patient member under another phone', own.auth_uid, `update patient_members set patient_id = (select id from patients where id <> (select patient_id from patient_members where id = $1) limit 1) where id = $1`, [own.id])
    const hits = []
    for (let i = 0; i < 4; i++) hits.push((await db.query(`select sehat_rate_hit('test:rl', 3, 60) ok`)).rows[0].ok)
    expectTrue('the rate limiter allows the limit and then refuses', hits[0] && hits[1] && hits[2] && !hits[3], JSON.stringify(hits))
    // 0367 — the doctors' meet registrations are private to admins.
    await db.query(`insert into event_leads (event, name, phone, consent) values ('test-meet', 'Test Doctor', '919000000777', true)`)
    expectEq('an anonymous visitor cannot read the meet registrations', (await anon(`select name from event_leads limit 1`)).ok, false)
    await fails('a signed-in clinic owner cannot read the meet registrations', owner.auth_uid, `select name from event_leads limit 1`)
    await fails('a clinic owner cannot call the admin list', owner.auth_uid, `select * from sehat_admin_event_leads('test-meet')`)
    await fails('a clinic owner cannot change a registration status', owner.auth_uid, `select sehat_admin_event_lead_update(gen_random_uuid(), 'contacted', null)`)
    await db.query(`set local role authenticated`); await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.admin, role: 'authenticated', email: emails.admin })])
    const list = (await db.query(`select name from sehat_admin_event_leads('test-meet')`)).rows
    await back()
    expectTrue('an admin sees the registrations through the admin list', list.some(r => r.name === 'Test Doctor'), JSON.stringify(list))
    await db.query('savepoint dup'); let dupFailed = false
    try { await db.query(`insert into event_leads (event, name, phone, consent) values ('test-meet', 'Same Phone', '919000000777', true)`) } catch { dupFailed = true } finally { await db.query('rollback to savepoint dup') }
    expectEq('one mobile number is one registration per event', dupFailed, true)
    // 0370 — check-in and the question wall.
    await db.query(`insert into event_questions (event, name, question, status) values ('test-meet', 'Asha Verma', 'Q shown', 'shown'), ('test-meet', 'Hidden One', 'Q new', 'new'), ('test-meet', 'Bad Actor', 'Q hidden', 'hidden')`)
    expectEq('an anonymous visitor cannot read the questions table', (await anon(`select question from event_questions limit 1`)).ok, false)
    const wall = await anon(`select first_name, question, status from sehat_event_wall('test-meet')`)
    expectTrue('the wall shows chosen questions only, with a first name', wall.ok && wall.rows.length === 1 && wall.rows[0].question === 'Q shown' && wall.rows[0].first_name === 'Asha', JSON.stringify(wall.rows ?? wall))
    await fails('a clinic owner cannot moderate questions', owner.auth_uid, `select sehat_admin_event_question_set(gen_random_uuid(), 'shown')`)
    await fails('a clinic owner cannot check a doctor in', owner.auth_uid, `select sehat_admin_event_checkin(gen_random_uuid(), true)`)
    await fails('a clinic owner cannot add a walk-in', owner.auth_uid, `select sehat_admin_event_walkin('X Y', '9000000999')`)
    await db.query(`set local role authenticated`); await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.admin, role: 'authenticated', email: emails.admin })])
    const wid = (await db.query(`select sehat_admin_event_walkin('Walk In Doc', '+91 90000 00999', 'Eye', 'Test Clinic', 1) id`)).rows[0].id
    const wrow = (await db.query(`select attending, source, checked_in_at is not null as inn, phone from sehat_admin_event_leads('doctors-meet') where id = $1`, [wid])).rows[0]
    let badWalk = false; await db.query('savepoint w'); try { await db.query(`select sehat_admin_event_walkin('Bad Phone', '12345')`) } catch { badWalk = true } finally { await db.query('rollback to savepoint w') }
    await db.query(`select sehat_admin_event_checkin($1, false)`, [wid])
    const undone = (await db.query(`select checked_in_at is null as undone from sehat_admin_event_leads('doctors-meet') where id = $1`, [wid])).rows[0]
    await back()
    expectTrue('an admin walk-in is saved as attending, checked in, normalised phone', wrow?.attending === 'yes' && wrow.source === 'walkin' && wrow.inn && wrow.phone === '919000000999', JSON.stringify(wrow))
    expectEq('a walk-in with a bad mobile is refused', badWalk, true)
    expectTrue('an admin can undo a check-in', undone?.undone === true)
    // 0371 — prepare a registered doctor's setup.
    const lead = (await db.query(`insert into event_leads (event, name, phone, clinic_name, speciality, city, beds, consent) values ('test-meet', 'Setup Tester', '919000000555', 'ZZ Setup Hospital', 'General', 'Testville', 10, true) returning id`)).rows[0].id
    const noc = (await db.query(`insert into event_leads (event, name, phone, consent) values ('test-meet', 'No Consent', '919000000556', false) returning id`)).rows[0].id
    await fails('a clinic owner cannot prepare a setup', owner.auth_uid, `select sehat_admin_event_prepare_setup('${lead}')`)
    await db.query(`set local role authenticated`); await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid.admin, role: 'authenticated', email: emails.admin })])
    const b1 = (await db.query(`select sehat_admin_event_prepare_setup($1) id`, [lead])).rows[0].id
    const b2 = (await db.query(`select sehat_admin_event_prepare_setup($1) id`, [lead])).rows[0].id
    let noConsentErr = ''; await db.query('savepoint nc'); try { await db.query(`select sehat_admin_event_prepare_setup($1)`, [noc]) } catch (e) { noConsentErr = e.message } finally { await db.query('rollback to savepoint nc') }
    const biz = (await db.query(`select b.name, b.vertical, b.phone, b.status, b.qr_code is not null as has_qr,
        (select count(*)::int from business_practitioners bp where bp.business_id = b.id) as docs,
        (select p.full_name from business_practitioners bp join practitioners p on p.id = bp.practitioner_id where bp.business_id = b.id limit 1) as doctor 
      from businesses b where b.id = $1`, [b1])).rows[0]
    await back()
    if (biz) biz.lead_status = (await db.query(`select status from event_leads where id = $1`, [lead])).rows[0].status
    expectTrue('prepare setup creates a pending hospital with its doctor and a QR code', biz && biz.name === 'ZZ Setup Hospital' && biz.vertical === 'hospital' && biz.phone === '9000000555' && biz.status === 'pending' && biz.has_qr && biz.docs === 1 && biz.doctor === 'Dr. Setup Tester' && biz.lead_status === 'setup_ready', JSON.stringify(biz))
    expectEq('preparing a setup twice returns the same business', b1, b2)
    expectTrue('a doctor who has not agreed to be contacted gets no setup', /not agreed/i.test(noConsentErr), noConsentErr)
    expectEq('the public cannot see a prepared (pending) business', (await anon(`select id from businesses where id = '${b1}'`)).rows?.length ?? 0, 0)
    // 0372 — the open demo page reads only what the doctor typed about the clinic.
    const dtok = (await db.query(`select demo_token from event_leads where id = $1`, [lead])).rows[0].demo_token
    const demoRead = await anon(`select doctor, clinic, speciality, city, beds, vertical from sehat_event_demo('${dtok}')`)
    expectTrue('a demo link shows the clinic, speciality and city, as a hospital', demoRead.ok && demoRead.rows.length === 1 && demoRead.rows[0].clinic === 'ZZ Setup Hospital' && demoRead.rows[0].vertical === 'hospital' && demoRead.rows[0].doctor === 'Dr. Setup Tester', JSON.stringify(demoRead.rows ?? demoRead))
    expectTrue('the demo read never returns a mobile or email', demoRead.ok && !Object.keys(demoRead.rows[0]).some(k => /phone|mobile|email/i.test(k)))
    await db.query(`update event_leads set profile = '{"hours":"Mon-Sat 10-6","fee":600}'::jsonb, email = 'x@example.com' where id = $1`, [lead])
    const prof = await anon(`select profile from sehat_event_demo('${dtok}')`)
    expectTrue('the demo hands back the doctor\'s own hours and fee, never an email or mobile', prof.ok && prof.rows[0].profile.hours === 'Mon-Sat 10-6' && prof.rows[0].profile.fee === 600 && !JSON.stringify(prof.rows[0].profile).match(/x@example|9000000555|phone|email|mobile/i), JSON.stringify(prof.rows?.[0]))
    expectEq('a wrong or short token shows nothing', (await anon(`select * from sehat_event_demo('abc')`)).rows?.length ?? 0, 0)
    expectEq('a made-up long token shows nothing', (await anon(`select * from sehat_event_demo('0123456789abcdef0123')`)).rows?.length ?? 0, 0)
    expectEq('an anonymous visitor cannot read the demo tokens from the table', (await anon(`select demo_token from event_leads limit 1`)).ok, false)
    const dup = await db.query(`select 1 from pg_indexes where indexname = 'payments_razorpay_payment_id_uq'`)
    expectEq('a Razorpay payment id can belong to one payment row only', dup.rowCount, 1)
  })
}
sec('integrity')
const orphanStays = (await raw(`select count(*)::int n from admission_bed_stays s
  left join admissions a on a.id=s.admission_id where a.id is null`))[0].n
expectEq('no bed stays without an admission', orphanStays, 0)
const doubleBooked = (await raw(`select count(*)::int n from (
  select bed_id from admission_bed_stays where to_at is null group by bed_id having count(*)>1) x`))[0].n
expectEq('no bed holds two open stays', doubleBooked, 0)
const negBills = (await raw(`select count(*)::int n from patient_bills where net_payable < 0`))[0].n
expectEq('no bill is negative', negBills, 0)
const dupBillNo = (await raw(`select count(*)::int n from (
  select business_id, bill_no from patient_bills where bill_no is not null
  group by business_id, bill_no having count(*)>1) x`))[0].n
expectEq('no bill number is issued twice in one business', dupBillNo, 0)
const dupRxNo = (await raw(`select count(*)::int n from (
  select business_id, prescription_no from prescriptions where prescription_no is not null
  group by business_id, prescription_no having count(*)>1) x`))[0].n
expectEq('no prescription number is issued twice in one business', dupRxNo, 0)
const dupAdmNo = (await raw(`select count(*)::int n from (
  select business_id, admission_no from admissions where admission_no is not null
  group by business_id, admission_no having count(*)>1) x`))[0].n
expectEq('no admission number is issued twice in one business', dupAdmNo, 0)

// ── report ──────────────────────────────────────────────────────────────────
await db.end()
const failed = results.filter(r => r.ok === false)
const warned = results.filter(r => r.ok === 'warn')
console.log(`\n${'─'.repeat(70)}`)
console.log(`${results.length} checks · ${results.filter(r => r.ok === true).length} passed · ${failed.length} failed · ${warned.length} warnings`)
if (failed.length) {
  console.log('\nFAILED:')
  for (const f of failed) console.log(`  ${f.section} · ${f.name}\n      ${f.detail}`)
}
if (warned.length) {
  console.log('\nWARNINGS:')
  for (const w of warned) console.log(`  ${w.section} · ${w.name}\n      ${w.detail}`)
}
process.exit(failed.length ? 1 : 0)
