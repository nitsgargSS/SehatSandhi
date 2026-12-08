// email-send — drain email_outbox (0125).
//
// Called every two minutes by the drain-email-outbox cron, with the service-role
// key from Vault. Picks up rows at least a minute old — the listing's doctors and
// plan choice are written just after the listing itself — reads the business
// fresh, writes the email, and sends it through _shared/email.ts.
//
//   business_welcome     → the business's own address
//   admin_new_business   → ADMIN_EMAIL (admin@sehatsandhi.com)
//   clinic_new_booking   → the business's address, and the doctor's if different (0136)
//   doctor_invite        → the new staff member: sign in, set a password; doctors also fill in the profile (0139, 0149)
//   nurse_unassigned     → the business: a nurse is now linked to no doctor (0149)
//   wa_broadcast_rejected → the business: why a broadcast was not approved, and the refund (0155)
//   wa_broadcast_waiting  → ADMIN_EMAIL: a picture broadcast is waiting for approval (0247)
//   clinic_booking_cancelled → the clinic and the doctor: the patient cancelled (0248)
//   clinic_site_message  → the business: a message from its own website — Contact us,
//                          international patient questionnaire, or a question for the doctor (0304)
//   demo_request         → DEMO_ALERT_EMAIL (default contact@sehatsandhi.com): a doctor asked
//                          for a demo on WhatsApp; the lead is in Admin → Leads (0300)
//   signup_reminder      → a business that registered and stopped at payment: what joining
//                          gives it, and the link to finish (0223). payload.n is 1 or 2.
//
// Until ZEPTOMAIL_TOKEN is set nothing is sent and rows wait. A welcome still
// waiting after two days is skipped rather than sent late; the admin alert is
// sent however late, because admin still needs to know.
//
// Request: {} — service-role auth required.  Response: { ok, sent, failed, waiting }
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SITE_URL, ZEPTOMAIL_TOKEN

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders, json } from '../_shared/cors.ts'
import { sendStaffInvite } from '../_shared/staffInvite.ts'
import { ADMIN_EMAIL, type Email, emailConfigured, esc, layout, sendEmail, type SendResult } from '../_shared/email.ts'
import { isServiceAuth } from '../_shared/serviceKey.ts'

const BATCH = 20
const MAX_ATTEMPTS = 5
const WELCOME_STALE_MS = 2 * 24 * 60 * 60 * 1000
const PAY_GRACE_MS = 15 * 60_000

const TYPE_LABEL: Record<string, string> = {
  clinic: 'Clinic', hospital: 'Hospital', lab: 'Diagnostic lab', pharmacy: 'Pharmacy',
  insurance: 'Health insurance', ambulance: 'Ambulance service',
}
const typeLabel = (v: string | null) => (v && TYPE_LABEL[v]) || (v ? v[0].toUpperCase() + v.slice(1) : 'Business')

interface Biz {
  id: string; name: string; vertical: string | null; phone: string | null; email: string | null
  address: string | null; own_city: string | null; own_district: string | null; own_state: string | null
  own_pin_code: string | null; pin_codes: string[] | null; status: string | null; months_paid: number | null; category: string | null
  renewal_term_months: number | null; renewal_whatsapp: boolean | null; created_at: string
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)

  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const auth = req.headers.get('Authorization') ?? ''
  if (!isServiceAuth(auth)) return json({ error: 'unauthorised' }, 401)

  const db = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey)
  const site = (Deno.env.get('SITE_URL') ?? 'https://sehatsandhi.com').replace(/\/$/, '')

  // A run that died mid-send leaves its row at 'sending'. Ten minutes on, put it
  // back; the attempt count still caps how often that can happen.
  await db.from('email_outbox').update({ status: 'pending' })
    .eq('status', 'sending').lte('created_at', new Date(Date.now() - 10 * 60_000).toISOString())

  const cutoff = new Date(Date.now() - 60_000).toISOString()
  const { data: rows, error } = await db.from('email_outbox')
    .select('id, kind, business_id, appointment_id, practitioner_id, payload, attempts, created_at')
    .eq('status', 'pending').lte('created_at', cutoff)
    .order('created_at').limit(BATCH)
  if (error) return json({ error: error.message }, 500)

  if (!emailConfigured()) {
    return json({ ok: true, sent: 0, failed: 0, waiting: rows?.length ?? 0, note: 'ZEPTOMAIL_TOKEN not set' })
  }

  let sent = 0, failed = 0
  for (const r of rows ?? []) {
    // Claim it, conditional on still being pending, so overlapping runs cannot
    // both send the same row.
    const { data: claimed } = await db.from('email_outbox')
      .update({ status: 'sending', attempts: r.attempts + 1 })
      .eq('id', r.id).eq('status', 'pending').select('id')
    if (!claimed?.length) continue

    const finish = (patch: Record<string, unknown>) => db.from('email_outbox').update(patch).eq('id', r.id)

    if (r.kind === 'business_welcome' && Date.now() - Date.parse(r.created_at) > WELCOME_STALE_MS) {
      await finish({ status: 'skipped', last_error: 'welcome older than two days' })
      continue
    }

    if (r.kind === 'doctor_invite') {
      const res = await sendInvite(db, r.business_id, r.practitioner_id, site)
      if (res === 'skip') { await finish({ status: 'skipped', last_error: 'doctor gone or no email' }); continue }
      if (res.ok) { await finish({ status: 'sent', sent_at: new Date().toISOString(), last_error: null }); sent++ }
      else {
        const giveUp = !res.retry || r.attempts + 1 >= MAX_ATTEMPTS
        await finish({ status: giveUp ? 'failed' : 'pending', last_error: res.error }); failed++
      }
      continue
    }

    if (r.kind === 'wa_broadcast_rejected') {
      const res = await sendBroadcastRejected(db, r.business_id, r.payload, site)
      if (res === 'skip') { await finish({ status: 'skipped', last_error: 'business gone or no address' }); continue }
      if (res.ok) { await finish({ status: 'sent', sent_at: new Date().toISOString(), last_error: null }); sent++ }
      else {
        const giveUp = !res.retry || r.attempts + 1 >= MAX_ATTEMPTS
        await finish({ status: giveUp ? 'failed' : 'pending', last_error: res.error }); failed++
      }
      continue
    }

    // 0304: a message from the clinic's own website — tell the clinic.
    if (r.kind === 'clinic_site_message') {
      const res = await sendSiteMessage(db, r.business_id, r.payload, site)
      if (res === 'skip') { await finish({ status: 'skipped', last_error: 'message gone or no address' }); continue }
      if (res.ok) { await finish({ status: 'sent', sent_at: new Date().toISOString(), last_error: null }); sent++ }
      else {
        const giveUp = !res.retry || r.attempts + 1 >= MAX_ATTEMPTS
        await finish({ status: giveUp ? 'failed' : 'pending', last_error: res.error }); failed++
      }
      continue
    }

    // 0313: International — document checks, reminders, listing changes.
    if (r.kind === 'intl_notice') {
      const res = await sendIntlNotice(db, r.business_id, r.payload, site)
      if (res === 'skip') { await finish({ status: 'skipped', last_error: 'no address' }); continue }
      if (res.ok) { await finish({ status: 'sent', sent_at: new Date().toISOString(), last_error: null }); sent++ }
      else {
        const giveUp = !res.retry || r.attempts + 1 >= MAX_ATTEMPTS
        await finish({ status: giveUp ? 'failed' : 'pending', last_error: res.error }); failed++
      }
      continue
    }

    // 0300: a doctor asked the bot for a demo — tell Sehatsandhi, to call them today.
    if (r.kind === 'demo_request') {
      const res = await sendDemoRequest(r.payload, site)
      if (res.ok) { await finish({ status: 'sent', sent_at: new Date().toISOString(), last_error: null }); sent++ }
      else {
        const giveUp = !res.retry || r.attempts + 1 >= MAX_ATTEMPTS
        await finish({ status: giveUp ? 'failed' : 'pending', last_error: res.error }); failed++
      }
      continue
    }

    // 0247: a picture broadcast is waiting — tell Sehatsandhi's admin.
    if (r.kind === 'wa_broadcast_waiting') {
      const res = await sendBroadcastWaiting(db, r.business_id, r.payload, site)
      if (res === 'skip') { await finish({ status: 'skipped', last_error: 'already reviewed, or the business is gone' }); continue }
      if (res.ok) { await finish({ status: 'sent', sent_at: new Date().toISOString(), last_error: null }); sent++ }
      else {
        const giveUp = !res.retry || r.attempts + 1 >= MAX_ATTEMPTS
        await finish({ status: giveUp ? 'failed' : 'pending', last_error: res.error }); failed++
      }
      continue
    }

    if (r.kind === 'signup_reminder') {
      const res = await sendSignupReminder(db, r.business_id, r.payload, site)
      if (res === 'skip') { await finish({ status: 'skipped', last_error: 'paid, removed, or no address' }); continue }
      if (res.ok) { await finish({ status: 'sent', sent_at: new Date().toISOString(), last_error: null }); sent++ }
      else {
        const giveUp = !res.retry || r.attempts + 1 >= MAX_ATTEMPTS
        await finish({ status: giveUp ? 'failed' : 'pending', last_error: res.error }); failed++
      }
      continue
    }

    if (r.kind === 'nurse_unassigned') {
      const res = await sendNurseUnassigned(db, r.business_id, r.practitioner_id, r.payload, site)
      if (res === 'skip') { await finish({ status: 'skipped', last_error: 'nurse re-linked, gone, or no address' }); continue }
      if (res.ok) { await finish({ status: 'sent', sent_at: new Date().toISOString(), last_error: null }); sent++ }
      else {
        const giveUp = !res.retry || r.attempts + 1 >= MAX_ATTEMPTS
        await finish({ status: giveUp ? 'failed' : 'pending', last_error: res.error }); failed++
      }
      continue
    }

    // 0248: the patient cancelled — tell the clinic and the doctor.
    if (r.kind === 'clinic_booking_cancelled') {
      const res = await sendCancelled(db, r.appointment_id, site)
      if (res === 'skip') { await finish({ status: 'skipped', last_error: 'appointment gone, not cancelled, or no address' }); continue }
      if (res.ok) { await finish({ status: 'sent', sent_at: new Date().toISOString(), last_error: null }); sent++ }
      else {
        const giveUp = !res.retry || r.attempts + 1 >= MAX_ATTEMPTS
        await finish({ status: giveUp ? 'failed' : 'pending', last_error: res.error }); failed++
      }
      continue
    }

    if (r.kind === 'clinic_new_booking') {
      const res = await sendBooking(db, r.appointment_id, site)
      if (res === 'skip') { await finish({ status: 'skipped', last_error: 'appointment gone or no address' }); continue }
      if (res.ok) { await finish({ status: 'sent', sent_at: new Date().toISOString(), last_error: null }); sent++ }
      else {
        const giveUp = !res.retry || r.attempts + 1 >= MAX_ATTEMPTS
        await finish({ status: giveUp ? 'failed' : 'pending', last_error: res.error }); failed++
      }
      continue
    }

    const { data: b } = await db.from('businesses')
      .select('id, name, vertical, phone, email, address, own_city, own_district, own_state, own_pin_code, pin_codes, status, months_paid, category, renewal_term_months, renewal_whatsapp, created_at')
      .eq('id', r.business_id).maybeSingle()
    if (!b) { await finish({ status: 'skipped', last_error: 'business no longer exists' }); continue }

    // Registration is written before checkout, so a minute in, a paying clinic
    // usually still reads as pending. Give payment up to PAY_GRACE_MS so the
    // welcome says "live" and the alert says "paid" — rather than "our team
    // checks your details" to someone who has just paid. Released unclaimed,
    // attempt not counted.
    if (b.status !== 'active' && Date.now() - Date.parse(r.created_at) < PAY_GRACE_MS) {
      await finish({ status: 'pending', attempts: r.attempts })
      continue
    }

    const { data: docs } = await db.from('business_practitioners')
      .select('practitioners(full_name)').eq('business_id', b.id)
    // One practitioner per link, though the client types it as either shape.
    const doctors = ((docs ?? []) as unknown as { practitioners: { full_name: string | null } | { full_name: string | null }[] | null }[])
      .flatMap(d => [d.practitioners ?? []].flat().map(p => p.full_name))
      .filter(Boolean) as string[]

    const email = r.kind === 'business_welcome' ? welcome(b as Biz, site) : adminAlert(b as Biz, doctors)
    if (!email) { await finish({ status: 'skipped', last_error: 'no address' }); continue }

    const res = await sendEmail(email)
    if (res.ok) {
      await finish({ status: 'sent', sent_at: new Date().toISOString(), last_error: null })
      sent++
    } else {
      const giveUp = !res.retry || r.attempts + 1 >= MAX_ATTEMPTS
      await finish({ status: giveUp ? 'failed' : 'pending', last_error: res.error })
      failed++
    }
  }

  return json({ ok: true, sent, failed, waiting: 0 })
})

function place(b: Biz): string {
  return [b.own_city, b.own_district, b.own_state].filter(Boolean)
    .filter((v, i, a) => a.indexOf(v) === i).join(', ') + (b.own_pin_code ? ` ${b.own_pin_code}` : '')
}

// 0223: to a business that registered and did not pay. The first says what
// joining gives it; the second is shorter and offers a call. Checked again at
// send time: a business that has paid since, or been removed, is not written to.
// deno-lint-ignore no-explicit-any
async function sendSignupReminder(db: any, businessId: string | null, payload: any, site: string): Promise<SendResult | 'skip'> {
  if (!businessId) return 'skip'
  const { data: b } = await db.from('businesses').select('id, name, vertical, email, status').eq('id', businessId).maybeSingle()
  const to = String(b?.email ?? '').trim()
  if (!b || b.status !== 'pending' || !to.includes('@')) return 'skip'
  const { data: paid } = await db.from('payments').select('id').eq('business_id', b.id).eq('status', 'paid').limit(1)
  if (paid?.length) return 'skip'
  return sendEmail(signupReminder({ name: b.name, vertical: b.vertical, email: to }, Number(payload?.n) === 2 ? 2 : 1, site))
}

/** What joining gives a business — said plainly, with nothing promised that is not there. */
export function signupReminder(b: { name: string; vertical: string | null; email: string }, n: 1 | 2, site: string): Email {
  const login = `${site}/business/login`
  const clinical = b.vertical === 'clinic' || b.vertical === 'hospital'
  const benefits: [string, string][] = [
    ['More patients find you', 'Patients near you search for a doctor on Sehatsandhi\u2019s WhatsApp, app and website and book with you directly \u2014 day or night, without a phone call.'],
    ['WhatsApp to your own patients \u2014 coming shortly', 'With the WhatsApp add-on you will be able to send your patients a health-camp notice, a festival greeting, news of a new doctor or timings, and their prescriptions and bills \u2014 from Sehatsandhi\u2019s verified WhatsApp number, with your name on every message.'],
    ...(clinical ? [['Free OPD and IPD software', 'Your listing includes the OPD and IPD system at no extra charge: tokens and queue, patient records, prescriptions, bills, beds and discharge summaries \u2014 on your computer and your phone.'] as [string, string]] : []),
    ['A verified profile', 'Your own page with your qualifications, timings and fees, and ratings from patients who actually visited.'],
    ['Less time on the phone', 'Online bookings arrive in your dashboard with the patient\u2019s details, and your staff see the day\u2019s list in one place.'],
  ]
  const li = benefits.map(([h, t]) => `<li style="margin-bottom:10px"><b>${h}.</b> ${t}</li>`).join('')
  const button = `<p style="margin:0 0 18px"><a href="${login}" style="display:inline-block;background:#0f6b4a;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;font-weight:bold">Finish joining Sehatsandhi</a></p>`
  const how = `Log in at <a href="${login}" style="color:#0f6b4a">${login.replace(/^https?:\/\//, '')}</a> with <b>${esc(b.email)}</b> \u2014 choose "Email me a code", no password needed \u2014 and your details are there as you left them.`
  const stop = `<p style="margin:0;color:#5b6b63;font-size:13px">Did not mean to register, or changed your mind? Reply to this email and we will remove your details.</p>`

  if (n === 2) {
    const title = `${b.name} is one step from being listed`
    return {
      to: b.email, toName: b.name, subject: `Shall we help you finish, ${b.name}?`,
      html: layout(title, `
<p style="margin:0 0 14px">You began registering <b>${esc(b.name)}</b> on Sehatsandhi a few days ago and stopped at the last step. Your details are saved; only the plan is left to choose.</p>
<p style="margin:0 0 14px">If something was unclear \u2014 the price, the WhatsApp add-on, how the OPD software works \u2014 just <b>reply to this email with a good time to call</b> and one of us will ring you.</p>
<p style="margin:0 0 18px">${how}</p>
${button}${stop}`),
      text: [title, '', `You began registering ${b.name} on Sehatsandhi a few days ago and stopped at the last step. Your details are saved; only the plan is left to choose.`, '',
        'If something was unclear, reply to this email with a good time to call and one of us will ring you.', '',
        `Finish here: ${login} (log in with ${b.email}, "Email me a code")`, '',
        'Did not mean to register, or changed your mind? Reply and we will remove your details.'].join('\n'),
    }
  }

  const title = `${b.name}: your Sehatsandhi registration is waiting`
  return {
    to: b.email, toName: b.name, subject: `Finish joining Sehatsandhi \u2014 ${b.name} is almost listed`,
    html: layout(title, `
<p style="margin:0 0 14px">Thank you for starting to register <b>${esc(b.name)}</b>. You stopped just before the last step, so your listing is not live yet. Here is what you get when it is:</p>
<ul style="margin:0 0 18px;padding-left:20px">${li}</ul>
<p style="margin:0 0 18px">${how}</p>
${button}${stop}`),
    text: [title, '', `Thank you for starting to register ${b.name}. You stopped just before the last step, so your listing is not live yet. What you get when it is:`, '',
      ...benefits.map(([h, t]) => `- ${h}. ${t}`), '',
      `Finish here: ${login} (log in with ${b.email}, "Email me a code")`, '',
      'Did not mean to register, or changed your mind? Reply and we will remove your details.'].join('\n'),
  }
}

function welcome(b: Biz, site: string): Email | null {
  const to = (b.email ?? '').trim()
  if (!to.includes('@')) return null
  const login = `${site}/business/login`
  const live = b.status === 'active'

  const steps = [
    ...(live ? [] : ['Our team checks your details, usually within one working day. We may call or WhatsApp you on the number you registered with.']),
    `Log in any time at <a href="${login}" style="color:#0f6b4a">${login.replace(/^https?:\/\//, '')}</a> with <b>${esc(to)}</b>. Choose "Email me a code" — no password needed.`,
    live
      ? 'Your listing is live. Your invoice is in your dashboard under Plan.'
      : 'Your listing goes live once it is paid or approved by our team. If your plan has a monthly fee, please pay from the dashboard within 7 days — after that the dashboard opens only to the payment screen until it is paid.',
    'Add your doctors, timings and fees from the dashboard so patients see the right details.',
  ]

  const html = layout(`Welcome to Sehatsandhi, ${b.name}`, `
<p style="margin:0 0 14px">Thank you for registering <b>${esc(b.name)}</b> (${esc(typeLabel(b.vertical))}${place(b) ? `, ${esc(place(b))}` : ''}). Here is what happens next:</p>
<ol style="margin:0 0 18px;padding-left:20px">${steps.map(s => `<li style="margin-bottom:8px">${s}</li>`).join('')}</ol>
<p style="margin:0 0 18px"><a href="${login}" style="display:inline-block;background:#0f6b4a;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:6px;font-weight:bold">Log in to your dashboard</a></p>
<p style="margin:0;color:#5b6b63;font-size:13px">If you did not register on Sehatsandhi, reply to this email and we will remove the listing.</p>`)

  const text = [
    `Welcome to Sehatsandhi, ${b.name}`, '',
    `Thank you for registering ${b.name} (${typeLabel(b.vertical)}${place(b) ? `, ${place(b)}` : ''}). What happens next:`, '',
    ...steps.map((s, i) => `${i + 1}. ${s.replace(/<[^>]+>/g, '')}`), '',
    `Log in: ${login}`, '',
    'If you did not register on Sehatsandhi, reply to this email and we will remove the listing.',
  ].join('\n')

  return { to, toName: b.name, subject: `Welcome to Sehatsandhi — ${b.name} is registered`, html, text }
}

function adminAlert(b: Biz, doctors: string[]): Email {
  const rows: [string, string][] = [
    ['Business', b.name],
    ['Type', typeLabel(b.vertical)],
    ['Category', b.category || '—'],
    ['Place', place(b) || '—'],
    ['Address', b.address || '—'],
    ['Phone', b.phone || '—'],
    ['Email', b.email || '— (no welcome email sent)'],
    ['Doctors', doctors.length ? doctors.join(', ') : '—'],
    ['Areas served', `${b.pin_codes?.length ?? 0} PIN code${(b.pin_codes?.length ?? 0) === 1 ? '' : 's'}`],
    ['Plan chosen', b.renewal_term_months ? `${b.renewal_term_months} month${b.renewal_term_months === 1 ? '' : 's'}${b.renewal_whatsapp ? ' + WhatsApp' : ''}` : '—'],
    ['Paid', (b.months_paid ?? 0) > 0 ? `Yes, ${b.months_paid} month(s)` : 'Not yet'],
    ['Status', b.status || '—'],
    ['Registered', new Date(b.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })],
  ]
  const next = b.status === 'active'
    ? 'Paid and already live — nothing to approve.'
    : 'Not paid yet. Review it in the admin panel → Pending.'
  const html = layout(`New registration: ${b.name}`, `
<table cellpadding="0" cellspacing="0" style="width:100%;font-size:14px;border-collapse:collapse">
${rows.map(([k, v]) => `<tr><td style="padding:6px 10px 6px 0;color:#5b6b63;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;border-bottom:1px solid #eef2ef">${esc(v)}</td></tr>`).join('')}
</table>
<p style="margin:16px 0 0;color:#5b6b63;font-size:13px">${esc(next)}</p>`)
  const text = [`New registration: ${b.name}`, '', ...rows.map(([k, v]) => `${k}: ${v}`), '', next].join('\n')
  return { to: ADMIN_EMAIL, toName: 'Sehatsandhi Admin', subject: `New ${typeLabel(b.vertical).toLowerCase()} registered: ${b.name}${b.own_city ? `, ${b.own_city}` : ''}`, html, text }
}

// A new booking (0136): to the clinic, and to the doctor when they have their
// own address. Until WhatsApp works this is how a clinic hears about a bot
// booking without keeping the dashboard open.
// deno-lint-ignore no-explicit-any
// 0248: to the clinic and the doctor — a patient cancelled a booking that was still to come.
// deno-lint-ignore no-explicit-any
async function sendCancelled(db: any, appointmentId: string | null, site: string): Promise<SendResult | 'skip'> {
  if (!appointmentId) return 'skip'
  const { data: a } = await db.from('appointments')
    .select('id, business_id, practitioner_id, slot_datetime, patient_name, patient_phone, patient_age, status, cancel_reason, last_actor_detail')
    .eq('id', appointmentId).maybeSingle()
  if (!a || a.status !== 'cancelled') return 'skip'
  const { data: b } = await db.from('businesses').select('name, email').eq('id', a.business_id).maybeSingle()
  const { data: p } = a.practitioner_id
    ? await db.from('practitioners').select('full_name, email').eq('id', a.practitioner_id).maybeSingle()
    : { data: null }
  const recipients = Array.from(new Set([b?.email, p?.email].map(e => (e ?? '').trim().toLowerCase()).filter(e => e.includes('@') && !e.endsWith('@wa.sehatsandhi.in'))))
  if (!recipients.length) return 'skip'

  const when = new Date(a.slot_datetime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
  const via = /whatsapp/.test(a.last_actor_detail ?? '') ? 'WhatsApp' : a.last_actor_detail === 'app' ? 'the app' : a.last_actor_detail === 'website' ? 'the website' : ''
  const rows: [string, string][] = [
    ['Was booked for', when],
    ['Patient', `${a.patient_name ?? '—'}${a.patient_age ? `, ${a.patient_age}y` : ''}`],
    ['Mobile', a.patient_phone ?? '—'],
    ['Doctor', p?.full_name ?? 'Any doctor'],
    ...(via ? [['Cancelled on', via] as [string, string]] : []),
    ...(a.cancel_reason ? [['Reason given', String(a.cancel_reason)] as [string, string]] : []),
  ]
  const dash = `${site}/business/dashboard`
  const html = layout(`Appointment cancelled: ${when}`, `
<p style="margin:0 0 12px">The patient has cancelled this appointment. The time is free again for other patients.</p>
<table cellpadding="0" cellspacing="0" style="width:100%;font-size:14px;border-collapse:collapse">
${rows.map(([k, v]) => `<tr><td style="padding:6px 10px 6px 0;color:#5b6b63;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;border-bottom:1px solid #eef2ef">${esc(v)}</td></tr>`).join('')}
</table>
<p style="margin:16px 0 0"><a href="${dash}" style="display:inline-block;background:#0f6b4a;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:bold">Open your dashboard</a></p>`)
  const text = [`Appointment cancelled by the patient at ${b?.name ?? 'your clinic'}`, '', ...rows.map(([k, v]) => `${k}: ${v}`), '', `Dashboard: ${dash}`].join('\n')

  let last: SendResult = { ok: true }
  for (const addr of recipients) {
    last = await sendEmail({ to: addr, toName: b?.name ?? undefined, subject: `Appointment cancelled — ${a.patient_name ?? 'patient'}, ${when}`, html, text })
    if (!last.ok) return last
  }
  return last
}

async function sendBooking(db: any, appointmentId: string | null, site: string): Promise<SendResult | 'skip'> {
  if (!appointmentId) return 'skip'
  const { data: a } = await db.from('appointments')
    .select('id, business_id, practitioner_id, slot_datetime, patient_name, patient_phone, patient_age, booked_via, status')
    .eq('id', appointmentId).maybeSingle()
  if (!a || !['booked', 'confirmed'].includes(a.status)) return 'skip'
  const { data: b } = await db.from('businesses').select('name, email').eq('id', a.business_id).maybeSingle()
  const { data: p } = a.practitioner_id
    ? await db.from('practitioners').select('full_name, email').eq('id', a.practitioner_id).maybeSingle()
    : { data: null }
  const to = [b?.email, p?.email].map(e => (e ?? '').trim().toLowerCase()).filter(e => e.includes('@'))
  const recipients = Array.from(new Set(to))
  if (!recipients.length) return 'skip'

  const when = new Date(a.slot_datetime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
  const via = a.booked_via === 'whatsapp_bot' ? 'WhatsApp' : a.booked_via === 'website' ? 'the website' : (a.booked_via ?? 'Sehatsandhi')
  const rows: [string, string][] = [
    ['When', when],
    ['Patient', `${a.patient_name ?? '—'}${a.patient_age ? `, ${a.patient_age}y` : ''}`],
    ['Mobile', a.patient_phone ?? '—'],
    ['Doctor', p?.full_name ?? 'Any doctor'],
    ['Booked via', via],
  ]
  const dash = `${site}/business/dashboard`
  const html = layout(`New appointment: ${when}`, `
<table cellpadding="0" cellspacing="0" style="width:100%;font-size:14px;border-collapse:collapse">
${rows.map(([k, v]) => `<tr><td style="padding:6px 10px 6px 0;color:#5b6b63;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;border-bottom:1px solid #eef2ef">${esc(v)}</td></tr>`).join('')}
</table>
<p style="margin:16px 0 0"><a href="${dash}" style="display:inline-block;background:#0f6b4a;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:bold">Open your dashboard</a></p>
<p style="margin:12px 0 0;color:#5b6b63;font-size:13px">Please call the patient if the time does not work. WhatsApp confirmations to patients are not switched on yet.</p>`)
  const text = [`New appointment at ${b?.name ?? 'your clinic'}`, '', ...rows.map(([k, v]) => `${k}: ${v}`), '', `Dashboard: ${dash}`].join('\n')

  let last: SendResult = { ok: true }
  for (const addr of recipients) {
    last = await sendEmail({ to: addr, toName: b?.name ?? undefined, subject: `New appointment — ${a.patient_name ?? 'patient'}, ${when}`, html, text })
    if (!last.ok) return last
  }
  return last
}

// The owner's invite to a doctor (0139): one login for every clinic they work at.
// deno-lint-ignore no-explicit-any
async function sendInvite(db: any, businessId: string | null, practitionerId: string | null, _site: string): Promise<SendResult | 'skip'> {
  if (!businessId || !practitionerId) return 'skip'
  // 29 Sep 2026: the same invitation the dashboard sends — a link to set up
  // the login, no codes (_shared/staffInvite.ts). WhatsApp too, when configured.
  const r = await sendStaffInvite(db, businessId, practitionerId)
  if (r.email === 'no address') return 'skip'
  return r.email === 'sent' ? { ok: true } : { ok: false, error: r.email, retry: true }
}

/**
 * 0149: a nurse whose last doctor left or was unlinked. To the business's own
 * address. Skipped if, by the time this runs, they have a doctor again, have
 * become a ward nurse, or are no longer a nurse there.
 */
// deno-lint-ignore no-explicit-any
async function sendNurseUnassigned(db: any, businessId: string | null, nurseId: string | null, payload: any, site: string): Promise<SendResult | 'skip'> {
  if (!businessId || !nurseId) return 'skip'
  const [{ data: b }, { data: p }, { data: aff }, { count: links }] = await Promise.all([
    db.from('businesses').select('name, email').eq('id', businessId).maybeSingle(),
    db.from('practitioners').select('full_name').eq('id', nurseId).maybeSingle(),
    db.from('business_practitioners').select('role, status, ward_nurse').eq('business_id', businessId).eq('practitioner_id', nurseId).maybeSingle(),
    db.from('nurse_doctor_links').select('doctor_id', { count: 'exact', head: true }).eq('business_id', businessId).eq('nurse_id', nurseId),
  ])
  const to = String(b?.email ?? '').trim()
  if (!b || !p || !to.includes('@') || to.endsWith('@wa.sehatsandhi.in')) return 'skip'
  if (!aff || aff.role !== 'nurse' || aff.status === 'suspended' || aff.ward_nurse || (links ?? 0) > 0) return 'skip'
  const last = payload?.last_doctor ? ` Their last doctor was ${payload.last_doctor}.` : ''
  const login = `${site}/business/login`
  const html = layout(`${p.full_name} is not linked to any doctor`, `
<p style="margin:0 0 12px">At <b>${esc(b.name)}</b>, nurse <b>${esc(p.full_name)}</b> is no longer linked to any doctor.${esc(last)}</p>
<p style="margin:0 0 12px">Until they are linked to a doctor — or made a ward nurse — they cannot see any patients.</p>
<p style="margin:0 0 16px">Open <b>Doctors &amp; staff</b> on your dashboard to link them, or remove them if they have left.</p>
<p style="margin:0"><a href="${login}" style="display:inline-block;background:#0f6b4a;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:6px;font-weight:bold">Open dashboard</a></p>`)
  const text = `At ${b.name}, nurse ${p.full_name} is no longer linked to any doctor.${last}\nUntil they are linked to a doctor, or made a ward nurse, they cannot see any patients.\nOpen Doctors & staff: ${login}`
  return sendEmail({ to, toName: b.name, subject: `${p.full_name} is not linked to any doctor at ${b.name}`, html, text })
}

/** 0155: a broadcast Sehatsandhi did not approve — why, and that the money is back. */
// deno-lint-ignore no-explicit-any
// 0247: to Sehatsandhi's admin — a picture broadcast is waiting to be read.
const SITE_MESSAGE_KIND: Record<string, string> = {
  contact: 'Contact us',
  international: 'International patient',
  question: 'Question for the doctor',
}
const DETAIL_LABEL: Record<string, string> = {
  procedure: 'Treatment needed', city: 'City', age: 'Age', travel_from: 'Travel from', travel_to: 'Travel to',
  companions: 'People coming with the patient', room: 'Room', airport: 'Arriving at', pickup: 'Airport pickup and drop',
  visa_letter: 'Needs a visa letter', passport_country: 'Passport country', language: 'Language', reports: 'Reports',
  contact_by: 'Contact by', subject: 'Subject', bot_answer: 'Bot replied',
}

// 0304: a message from the clinic's own website, to the clinic's email.
// deno-lint-ignore no-explicit-any
async function sendSiteMessage(db: any, businessId: string | null, payload: any, site: string): Promise<SendResult | 'skip'> {
  if (!businessId) return 'skip'
  const { data: m } = await db.from('clinic_site_messages')
    .select('kind, name, phone, email, country, message, details, created_at').eq('id', payload?.message_id ?? '').maybeSingle()
  const { data: b } = await db.from('businesses').select('name, email').eq('id', businessId).maybeSingle()
  const to = String(b?.email ?? '').trim().toLowerCase()
  if (!m || !to.includes('@')) return 'skip'
  const kind = SITE_MESSAGE_KIND[m.kind] ?? 'Message'
  const rows: [string, string][] = [
    ['From', m.name ?? '—'],
    ['Phone', m.phone ?? '—'],
    ['Email', m.email ?? '—'],
    ...(m.country ? [['Country', m.country] as [string, string]] : []),
    ...Object.entries((m.details ?? {}) as Record<string, unknown>)
      .filter(([, v]) => v !== null && v !== '' && v !== false)
      .map(([k, v]) => [DETAIL_LABEL[k] ?? k, v === true ? 'Yes' : String(v)] as [string, string]),
  ]
  const dash = `${site}/business/dashboard`
  const html = layout(`${kind} — from your website`, `
<p style="margin:0 0 12px;white-space:pre-wrap">${esc(m.message)}</p>
<table cellpadding="0" cellspacing="0" style="width:100%;font-size:14px;border-collapse:collapse">
${rows.map(([k, v]) => `<tr><td style="padding:6px 10px 6px 0;color:#5b6b63;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:6px 0;border-bottom:1px solid #eef2ef">${esc(v)}</td></tr>`).join('')}
</table>
<p style="margin:16px 0 0"><a href="${dash}" style="display:inline-block;background:#0f6b4a;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:bold">Open Website → Messages</a></p>`)
  const text = [`${kind} — from your website`, '', m.message, '', ...rows.map(([k, v]) => `${k}: ${v}`), '', `Dashboard: ${dash}`].join('\n')
  return sendEmail({ to, toName: b?.name ?? undefined, subject: `${kind} from your website — ${m.name ?? m.phone ?? m.email ?? 'a visitor'}`, html, text })
}

// deno-lint-ignore no-explicit-any
async function sendDemoRequest(payload: any, site: string): Promise<SendResult> {
  const phone = String(payload?.phone ?? '').replace(/^91/, '')
  const pretty = phone.length === 10 ? `${phone.slice(0, 5)} ${phone.slice(5)}` : phone
  const details = String(payload?.details ?? '') || '(they did not say)'
  const name = String(payload?.name ?? '')
  const panel = `${site}/${Deno.env.get('ADMIN_PATH') ?? 'ng-ctrl-2026'}`
  const html = layout('A doctor asked for a demo', `
<p style="margin:0 0 12px">Someone asked for a free demo on WhatsApp. Call them today.</p>
<p style="margin:0 0 6px"><b>Phone:</b> <a href="tel:+91${esc(phone)}" style="color:#0f6b4a">${esc(pretty)}</a> · <a href="https://wa.me/91${esc(phone)}" style="color:#0f6b4a">WhatsApp</a></p>
<p style="margin:0 0 6px"><b>They wrote:</b> ${esc(details)}</p>
${name ? `<p style="margin:0 0 6px"><b>WhatsApp name:</b> ${esc(name)}</p>` : ''}
<p style="margin:14px 0 0"><a href="${panel}" style="display:inline-block;background:#0f6b4a;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:6px;font-weight:bold">Open Admin → Leads</a></p>`)
  const text = `A doctor asked for a demo on WhatsApp. Call them today.\nPhone: ${pretty}\nThey wrote: ${details}\n${name ? `WhatsApp name: ${name}\n` : ''}Leads: ${panel}`
  return sendEmail({ to: Deno.env.get('DEMO_ALERT_EMAIL') ?? 'contact@sehatsandhi.com', toName: 'Sehatsandhi', subject: `Demo request — ${pretty}${details !== '(they did not say)' ? ` — ${details.slice(0, 60)}` : ''}`, html, text })
}

async function sendBroadcastWaiting(db: any, businessId: string | null, payload: any, site: string): Promise<SendResult | 'skip'> {
  if (!businessId) return 'skip'
  const { data: b } = await db.from('businesses').select('name, own_city').eq('id', businessId).maybeSingle()
  if (!b) return 'skip'
  // Reviewed already (someone was at the panel): nothing to tell.
  const { data: w } = await db.from('wa_broadcasts').select('status').eq('id', payload?.broadcast_id ?? '').maybeSingle()
  if (!w || w.status !== 'pending_approval') return 'skip'
  const panel = `${site}/${Deno.env.get('ADMIN_PATH') ?? 'ng-ctrl-2026'}`
  const picture = /^[0-9a-f-]{36}\/[A-Za-z0-9._-]+\.(jpe?g|png)$/i.test(String(payload?.picture ?? ''))
    ? `${Deno.env.get('SUPABASE_URL')}/storage/v1/object/public/wa-broadcast-images/${payload.picture}` : ''
  const words = String(payload?.words ?? '')
  const n = Number(payload?.recipients ?? 0)
  const html = layout('A WhatsApp picture broadcast is waiting', `
<p style="margin:0 0 12px"><b>${esc(b.name)}</b>${b.own_city ? `, ${esc(b.own_city)}` : ''} wants to send a picture to <b>${n}</b> patient${n === 1 ? '' : 's'} on WhatsApp. It will not go out until it is approved.</p>
<p style="margin:0 0 12px"><b>Their words:</b> ${esc(words)}</p>
${picture ? `<p style="margin:0 0 14px"><a href="${picture}"><img src="${picture}" alt="The picture" style="max-width:320px;width:100%;border-radius:8px;border:1px solid #e5e7eb"></a></p>` : ''}
<p style="margin:0 0 14px;color:#555">Read the picture as carefully as the words: no patient or report in it, no "before and after", no promise of a cure, no "best" or "No. 1".</p>
<p style="margin:0"><a href="${panel}" style="display:inline-block;background:#0f6b4a;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:6px;font-weight:bold">Open the admin panel to approve or reject</a></p>`)
  const text = `${b.name} wants to send a picture to ${n} patients on WhatsApp. It waits for approval.\nTheir words: ${words}\n${picture ? `Picture: ${picture}\n` : ''}Approve or reject: ${panel}`
  return sendEmail({ to: ADMIN_EMAIL, toName: 'Sehatsandhi Admin', subject: `WhatsApp picture waiting for approval — ${b.name}`, html, text })
}

async function sendBroadcastRejected(db: any, businessId: string | null, payload: any, site: string): Promise<SendResult | 'skip'> {
  if (!businessId) return 'skip'
  const { data: b } = await db.from('businesses').select('name, email').eq('id', businessId).maybeSingle()
  const to = String(b?.email ?? '').trim()
  if (!b || !to.includes('@') || to.endsWith('@wa.sehatsandhi.in')) return 'skip'
  const refund = `₹${(Number(payload?.refund_paise ?? 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
  const reason = String(payload?.reason ?? '')
  const login = `${site}/business/login`
  const html = layout('Your WhatsApp message was not sent', `
<p style="margin:0 0 12px">A WhatsApp broadcast from <b>${esc(b.name)}</b> to ${esc(payload?.recipients ?? '')} patients was reviewed and <b>not approved</b>, so it was not sent.</p>
<p style="margin:0 0 12px"><b>Why:</b> ${esc(reason)}</p>
<p style="margin:0 0 16px">The ${esc(refund)} it would have cost is back in your WhatsApp wallet. You can send a corrected message from the WhatsApp tab.</p>
<p style="margin:0"><a href="${login}" style="display:inline-block;background:#0f6b4a;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:6px;font-weight:bold">Open dashboard</a></p>`)
  const text = `A WhatsApp broadcast from ${b.name} was not approved, so it was not sent.\nWhy: ${reason}\n${refund} is back in your WhatsApp wallet.\n${login}`
  return sendEmail({ to, toName: b.name, subject: `Your WhatsApp message was not sent — ${b.name}`, html, text })
}

// 0313: International notices. payload { to: 'hospital' | 'admin', subject, lines[] }.
// The hospital's copy goes to its international coordinator, else the business email.
// deno-lint-ignore no-explicit-any
async function sendIntlNotice(db: any, businessId: string | null, payload: any, site: string): Promise<SendResult | 'skip'> {
  const lines = (Array.isArray(payload?.lines) ? payload.lines : []).map(String).filter((l: string) => l.trim())
  const subject = String(payload?.subject ?? 'Sehatsandhi International')
  let to = ADMIN_EMAIL, toName = 'Sehatsandhi Admin'
  let link = `${site}/${Deno.env.get('ADMIN_PATH') ?? 'ng-ctrl-2026'}`, button = String(payload?.button || 'Open Admin → International')
  if (payload?.to === 'patient') {
    // 0323: a status update to the patient who asked, with their tracking link.
    to = String(payload?.email ?? '').trim().toLowerCase()
    if (!to.includes('@')) return 'skip'
    toName = String(payload?.name ?? '')
    link = `${site}/international/track/${String(payload?.token ?? '')}`; button = 'See your request'
  } else if (payload?.to === 'hospital') {
    if (!businessId) return 'skip'
    const [{ data: b }, { data: h }] = await Promise.all([
      db.from('businesses').select('name, email').eq('id', businessId).maybeSingle(),
      db.from('intl_hospitals').select('coordinator_email').eq('business_id', businessId).maybeSingle(),
    ])
    to = String(h?.coordinator_email || b?.email || '').trim().toLowerCase()
    if (!to.includes('@') || to.endsWith('@wa.sehatsandhi.in')) return 'skip'
    toName = b?.name ?? ''
    link = `${site}/business/dashboard?tab=international`; button = 'Open your dashboard → International'
  }
  const html = layout(subject, `
${lines.map((l: string) => `<p style="margin:0 0 10px">${esc(l)}</p>`).join('')}
<p style="margin:16px 0 0"><a href="${link}" style="display:inline-block;background:#0f6b4a;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:bold">${esc(button)}</a></p>`)
  return sendEmail({ to, toName, subject, html, text: [...lines, '', link].join('\n') })
}
