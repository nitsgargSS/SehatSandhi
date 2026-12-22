// eventBot — the doctors' meet on WhatsApp (0378). The invite is posted by hand in the doctors' group; its
// links open a chat with the bot number with a word already typed: RSVP, DEMO or ASK. English only (Nitin, 21 Dec 2026: all-Hindi reads odd).
//
// Only a person who messages us first is answered, so there is no template and no list to keep. Answered ONLY
// on the main bot line, and only until the day after the event. Anything else returns null and the normal bot runs.
//
// Never says "ABDM certified", never mentions insurance or referral money; the demo is clearly a sample.
// deno-lint-ignore-file no-explicit-any
import { graphSend } from './whatsapp.ts'
import { ADMIN_EMAIL, esc, sendEmail } from './email.ts'

export const EVENT = {
  title: 'Sehatsandhi Launch Symposium',
  when: 'Saturday, 16 January 2027 · from 8:00 PM',
  where: 'Aviary, Yamunanagar',
  maps: 'https://www.google.com/maps/search/?api=1&query=Aviary+Yamunanagar',
  endsAfter: Date.parse('2027-01-18T00:00:00+05:30'),
  site: 'https://www.sehatsandhi.com',
}
const IDLE_MS = 3600e3
const botNumber = () => (Deno.env.get('EVENT_WA_NUMBER') ?? '917015399355').replace(/\D/g, '')
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

type Msg = Record<string, any>
const text = (body: string): Msg => ({ type: 'text', text: { body, preview_url: false } })
const buttons = (body: string, opts: [string, string][]): Msg => ({
  type: 'interactive',
  interactive: { type: 'button', body: { text: body }, action: { buttons: opts.slice(0, 3).map(([id, title]) => ({ type: 'reply', reply: { id, title: title.slice(0, 20) } })) } },
})

/** "RSVP – Dr Sharma, Sharma Hospital" → name and hospital. Either may be missing. */
export function parseRsvp(raw: string): { name: string; clinic: string } {
  const rest = raw.replace(/^\s*(rsvp|confirm|seat|रजिस्टर|पक्की)\b[\s:.\-–—]*/i, '').replace(/[_]{2,}/g, ' ').trim()
  if (!rest || /^(dr\.?)?\s*$/i.test(rest)) return { name: '', clinic: '' }
  const parts = rest.split(/\s*(?:,|\n|\||–|—|\s-\s|\bhospital\s*[:\-]|\bclinic\s*[:\-])\s*/i).map(s => s.trim()).filter(Boolean)
  // Leftovers of the blanks in the invite link ("Dr ____, Hospital ____"): stray underscores, a leading "Hospital"/"Clinic" label.
  const clean = (s: string) => s.replace(/_+/g, ' ').replace(/^(name|naam|नाम)\s*[:\-]\s*/i, '').replace(/^(hospital|clinic)\s*[:\-]?\s+(?=\S)/i, '').replace(/\s+/g, ' ').slice(0, 100).trim()
  // An unfilled blank ("Dr ____, Hospital ____") leaves only the labels: treat those as nothing.
  const name = clean(parts[0] ?? ''), clinic = clean(parts.slice(1).join(', ')).slice(0, 120)
  return { name: /^dr\.?$/i.test(name) ? '' : name, clinic: /^(hospital|clinic)$/i.test(clinic) ? '' : clinic }
}

const invite = (n: string) => `https://wa.me/${botNumber()}?text=${encodeURIComponent(n)}`

function confirmation(name: string, clinic: string, token: string | null): Msg[] {
  const dr = /^dr\.?\s/i.test(name) ? name.replace(/^dr\.?\s+/i, 'Dr. ') : `Dr. ${name}`
  return [
    text(`✅ ${dr}, your seat is confirmed.\n${clinic ? `${clinic}\n` : ''}\n*${EVENT.title}*\n📅 ${EVENT.when}\n📍 ${EVENT.where}\n🍸 Drinks · Dinner · Fun · Talks by doctors\n\nMap: ${EVENT.maps}`),
    ...(token ? [text(`We have prepared a test setup of your clinic. Take a look:\n${EVENT.site}/demo/${token}`)] : []),
    buttons('What next?', [['ev:demo', 'Try as a patient'], ['ev:ask', 'Ask a question'], ['ev:bring', 'Invite a colleague']]),
  ]
}

const bodyOf = (m: Msg) => String(m.text?.body ?? m.interactive?.body?.text ?? '').slice(0, 1500)

/** Keep this conversation in the inbox (0379): only the meet's, and a request for a person. */
async function keep(db: any, phone: string, dir: 'in' | 'out', body: string, name?: string | null) {
  if (!body) return
  const now = new Date().toISOString()
  if (dir === 'in') {
    await db.from('wa_inbox_threads').upsert({ phone, ...(name ? { name } : {}), last_in_at: now, last_text: body.slice(0, 200), updated_at: now }, { onConflict: 'phone' })
  } else {
    await db.from('wa_inbox_threads').upsert({ phone, updated_at: now }, { onConflict: 'phone', ignoreDuplicates: true })
  }
  await db.from('wa_inbox_messages').insert({ phone, direction: dir, body })
}

async function send(db: any, to: string, from: string, msgs: Msg[]) {
  for (const m of msgs) { await graphSend({ to, ...m }, from); await keep(db, to, 'out', bodyOf(m)) }
}

const HUMAN = /(^|\s)(human|agent|insaan|call me|speak to (someone|a person)|talk to (someone|a person)|baat karni|baat karna|mujhse baat|कॉल करें|बात करनी|बात करना|किसी से बात)/i

/** Returns what it did (for the log), or null when this message is not for the event. */
export async function eventBot(db: any, e: { phone: string; name: string | null; text: string | null; replyId: string | null; toPhoneId: string; id?: string | null }): Promise<string | null> {
  if (Date.now() > EVENT.endsAfter) return null
  const { phone, toPhoneId: from } = e
  const raw = String(e.text ?? '').trim()
  const id = e.replyId ?? ''
  const word = raw.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').trim()

  const { data: lead } = await db.from('event_leads').select('id, name, clinic_name, demo_token, wa_state, wa_state_at').eq('event', 'doctors-meet').eq('phone', phone).maybeSingle()
  const live = lead?.wa_state && lead.wa_state_at && Date.now() - Date.parse(lead.wa_state_at) < IDLE_MS ? lead.wa_state : null
  const setState = (s: string | null) => db.from('event_leads').update({ wa_state: s, wa_state_at: s ? new Date().toISOString() : null }).eq('phone', phone).eq('event', 'doctors-meet')

  const isRsvp = /^(rsvp|confirm)\b/.test(word) || id === 'ev:rsvp'
  const isDemo = /^demo\b/.test(word) || id.startsWith('ev:d')
  const isAsk = /^(ask|question|sawal|सवाल)\b/.test(word) || id === 'ev:ask'
  const isBring = id === 'ev:bring'
  // Also while a question is being typed: "call me" there is a request for a person, not a question.
  // Someone who has been talking to the event bot in the last hour: a plain message from them is a question for us,
  // not a patient's request (a doctor who comes back later to book as a patient still reaches the patient bot).
  const { data: th } = await db.from('wa_inbox_threads').select('last_in_at').eq('phone', phone).maybeSingle()
  const recent = !!th?.last_in_at && Date.now() - Date.parse(th.last_in_at) < IDLE_MS
  const freeText = recent && !id && raw.length > 0 && !live
  const wantsHuman = id === 'ev:human' || (!!lead && live !== 'name' && live !== 'clinic' && HUMAN.test(raw.toLowerCase()))
  if (!(isRsvp || isDemo || isAsk || isBring || wantsHuman || live || freeText)) return null

  // Meta can deliver one message twice (the live number is on two accounts): answer it once. Claimed only now,
  // after this is known to be an event message, so an ordinary patient message still reaches the normal bot.
  if (e.id) {
    const { data: mine, error: cErr } = await db.rpc('sehat_wa_claim_message', { p_message_id: e.id, p_line: 'event' })
    if (!cErr && mine === false) return 'event: another copy of this message is being answered'
  }

  // From here the conversation is kept in the admin inbox (0379).
  await keep(db, phone, 'in', raw || id, lead?.name ?? e.name)
  if (wantsHuman) {
    const now = new Date().toISOString()
    // Tell the team — once per request (not again while the person is still waiting).
    const { data: cur } = await db.from('wa_inbox_threads').select('needs_human, resolved_at').eq('phone', phone).maybeSingle()
    const alreadyWaiting = !!cur?.needs_human && !cur?.resolved_at
    if (!alreadyWaiting) {
      const who = lead?.name ?? e.name ?? 'A doctor'
      const where = lead?.clinic_name ? ` (${lead.clinic_name})` : ''
      await sendEmail({
        to: ADMIN_EMAIL, toName: 'Sehatsandhi Admin', subject: `${who} asked to speak to a person — WhatsApp`,
        html: `<p><b>${esc(who)}</b>${esc(where)} asked to speak to a person on WhatsApp.</p><p>Their message: <i>${esc(raw)}</i></p><p>Number: <b>+${esc(phone)}</b></p><p>Reply from the admin dashboard → WhatsApp inbox, or call them.</p>`,
        text: `${who}${where} asked to speak to a person on WhatsApp.\nTheir message: ${raw}\nNumber: +${phone}\nReply from the admin dashboard → WhatsApp inbox, or call them.`,
      }).catch(() => undefined)
    }
    await db.from('wa_inbox_threads').update({ needs_human: true, needs_human_at: now, resolved_at: null, updated_at: now }).eq('phone', phone)
    await setState(null)
    await send(db, phone, from, [text('🙏 Sure — someone from our team will reach out to you shortly.')])
    return 'event: asked for a person'
  }

  // ---- a plain message right after talking to the bot: a question for us -------------------------------------
  if (freeText && !isRsvp && !isDemo && !isAsk && !isBring && !wantsHuman) {
    if (raw.length < 10) {
      await send(db, phone, from, [buttons('Anything else?', [['ev:ask', 'Ask a question'], ['ev:human', 'Talk to a person'], ['ev:demo', 'Try as a patient']])])
      return 'event: short message'
    }
    await db.from('event_questions').insert({ event: 'doctors-meet', name: lead?.name ?? e.name, phone, question: raw.slice(0, 400) })
    await send(db, phone, from, [buttons('Thanks — we have your message and will answer it personally.', [['ev:human', 'Talk to a person'], ['ev:ask', 'Ask another question']])])
    return 'event: message saved as a question'
  }

  // ---- a conversation already going ----------------------------------------------------------------------
  if (live && !isRsvp && !isDemo && !isAsk && !isBring) {
    if (live === 'ask') {
      if (raw.length < 3) { await send(db, phone, from, [text('Please type your question as a message.')]); return 'event: ask, not typed' }
      await db.from('event_questions').insert({ event: 'doctors-meet', name: lead?.name ?? e.name, phone, question: raw.slice(0, 400) })
      await setState(null)
      await send(db, phone, from, [buttons('Thank you — we have your question. We will answer it personally, and may take it up at the event.', [['ev:ask', 'Another question'], ['ev:demo', 'Try as a patient']])])
      return 'event: question saved'
    }
    const nm = live === 'name' ? raw : lead!.name
    const cl = live === 'clinic' ? raw : lead!.clinic_name
    await db.from('event_leads').update({ name: String(nm).slice(0, 100), clinic_name: cl ? String(cl).slice(0, 120) : null, updated_at: new Date().toISOString() }).eq('id', lead!.id)
    if (live === 'name') { await setState('clinic'); await send(db, phone, from, [text('Thank you. Now please type your *hospital / clinic name*.')]); return 'event: asked clinic' }
    await setState(null)
    await send(db, phone, from, confirmation(String(nm), String(cl ?? ''), lead!.demo_token))
    return 'event: rsvp done'
  }

  // ---- RSVP ----------------------------------------------------------------------------------------------
  if (isRsvp) {
    const p = parseRsvp(raw)
    const name = p.name || lead?.name || ''
    const clinic = p.clinic || lead?.clinic_name || ''
    const row = { event: 'doctors-meet', phone, name: (name || e.name || 'Doctor').slice(0, 100), clinic_name: clinic || null, attending: 'yes', consent: true,
      source: 'whatsapp', updated_at: new Date().toISOString(), wa_state: null as string | null, wa_state_at: null as string | null }
    const { data: saved, error } = await db.from('event_leads').upsert(row, { onConflict: 'event,phone' }).select('id, demo_token').single()
    if (error) { console.error('eventBot rsvp', error.message); return `event: rsvp failed ${error.message}`.slice(0, 200) }
    if (!name) { await setState('name'); await send(db, phone, from, [text(`Welcome to the ${EVENT.title} 🙏\nPlease type your *name* (for example Dr. Sharma).`)]); return 'event: asked name' }
    if (!clinic) { await setState('clinic'); await send(db, phone, from, [text('Thank you. Now please type your *hospital / clinic name*.')]); return 'event: asked clinic' }
    await send(db, phone, from, confirmation(name, clinic, saved.demo_token))
    return 'event: rsvp done'
  }

  // ---- ask / bring ---------------------------------------------------------------------------------------
  if (isAsk) {
    if (!lead) await db.from('event_leads').upsert({ event: 'doctors-meet', phone, name: (e.name ?? 'Doctor').slice(0, 100), consent: true, source: 'whatsapp' }, { onConflict: 'event,phone' })
    await setState('ask')
    await send(db, phone, from, [text('Type your question here — we will answer it personally.')])
    return 'event: asked for question'
  }
  if (isBring) {
    await send(db, phone, from, [text(`Forward this to a fellow doctor 👇\n\n🙏 *${EVENT.title}*\n${EVENT.when}\n📍 ${EVENT.where}\nConfirm your seat: ${invite('RSVP Dr ____, Hospital ____')}`)])
    return 'event: bring a colleague'
  }

  // ---- DEMO: the patient's side, a sample (nothing is saved, no real patient) ---------------------------
  const clinic = lead?.clinic_name || 'your clinic'
  if (id === 'ev:d1' || id === 'ev:d2') {
    const slot = id === 'ev:d1' ? 'today, 6:30 PM' : 'tomorrow, 10:30 AM'
    await send(db, phone, from, [text(`✅ *Sample booking*\n${clinic}\n🎫 Token #7 · ${slot}\n\nThis is what your patient receives — no phone call needed.`)])
    await wait(3500)
    await send(db, phone, from, [text(`⏰ *Sample reminder*\nYour appointment at ${clinic} is in 1 hour.`)])
    await wait(3500)
    await send(db, phone, from, [text(`💊 *Sample prescription ready*\nMedicines and advice go to the patient's phone as a PDF.\n🧾 Bill: ₹300 · paid`)])
    await wait(3000)
    await send(db, phone, from, [buttons('All of this goes to your patients in your clinic\'s name. _This was a sample — made-up patient, nothing saved._\n\nSee the full product on 16 January.', [['ev:rsvp', 'Confirm my seat'], ['ev:ask', 'Ask a question'], ['ev:human', 'Talk to a person']])])
    return 'event: demo finished'
  }
  await send(db, phone, from, [buttons(`🩺 *Try it as a patient*\nImagine you are a patient booking an appointment at ${clinic}. _(Sample — no real data.)_\n\nWhen?`, [['ev:d1', 'Today evening'], ['ev:d2', 'Tomorrow morning']])])
  return 'event: demo started'
}
