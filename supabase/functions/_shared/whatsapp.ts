// Sending a WhatsApp template, through whichever provider is configured.
//
// Every function that messages someone first (a login code, a bill, an
// appointment) goes through sendTemplate, so the provider is a matter of which
// secrets are set and not of which file was edited.
//
// The provider is Meta: the Cloud API called directly. META_PHONE_NUMBER_ID and META_ACCESS_TOKEN
// are secrets, and each message's template name is in a secret named META_<NAME>_TEMPLATE. The value is
// the template name, or name:language ("bill_link:hi"); the language otherwise is META_TEMPLATE_LANG,
// else "en". (The campaignEnv names below still start AISENSY_: they are only the keys the callers
// use to say WHICH message this is; AiSensy itself is gone and nothing here calls it.)

const GRAPH = 'https://graph.facebook.com/v25.0'

export type WaProvider = 'meta'

export interface TemplateSend {
  /** Names which message this is (legacy AISENSY_*_CAMPAIGN keys map to Meta templates). Several: the first known wins. */
  campaignEnv: string | string[]
  /** Digits only, with country code. */
  to: string
  /** Shown as the contact's name. */
  userName: string
  /** The template's variables, in the approved template's order. */
  params: string[]
  /** A login code: Meta wants it in the copy-code button as well as the body. */
  otp?: boolean
  /** Free-text source tag. */
  source?: string
  /**
   * Sent from the number kept for businesses, META_CLINIC_PHONE_NUMBER_ID,
   * when that is set: what a clinic sends its patient (a prescription, a
   * bill), and what Sehatsandhi sends a business (a booking alert, an
   * invoice, a staff invite). Login codes go from the main number: login_code
   * is approved only in its account (28 Oct 2026). The main number, META_PHONE_NUMBER_ID,
   * is kept for patients — decided 9 Oct 2026. The template has to exist in
   * the sending number's own messaging account.
   */
  fromClinic?: boolean
  /**
   * 0261: send from a clinic's OWN number (Pro, connected through Embedded
   * Signup), with the access key Meta gave for its account. Meta only — the
   * template is the one wa-connect created in that account. Wins over fromClinic.
   */
  sender?: { phoneNumberId: string; token: string }
}

export interface SendOutcome {
  ok: boolean
  /** Who answered last. null: no provider is set up for this message. */
  provider: WaProvider | null
  /** Why it did not go, ready for a log line. Never contains the params. */
  error?: string
  /** Meta says the number cannot be reached — most often it has no WhatsApp. */
  unreachable?: boolean
  /** Meta's id for the message, when it went. */
  id?: string
}

const envs = (e: string | string[]) => Array.isArray(e) ? e : [e]
const firstSet = (names: string[]) => names.map(n => Deno.env.get(n)).find(v => !!v) ?? null

/** AISENSY_INVOICE_CAMPAIGN → META_INVOICE_TEMPLATE */
export const metaEnvFor = (campaignEnv: string) =>
  campaignEnv.replace(/^AISENSY_/, 'META_').replace(/_CAMPAIGN$/, '_TEMPLATE')

export const metaConfigured = () => !!Deno.env.get('META_PHONE_NUMBER_ID') && !!Deno.env.get('META_ACCESS_TOKEN')

/**
 * 0261: the template each message uses in a clinic's OWN account — always the
 * ones wa-connect created there (_shared/clinicTemplates.ts), whatever our
 * own account's secrets say.
 */
const OWN_TEMPLATE: Record<string, string> = {
  AISENSY_PRESCRIPTION_CAMPAIGN: 'prescription_link', AISENSY_BILL_CAMPAIGN: 'bill_link',
  AISENSY_LAB_REPORT_CAMPAIGN: 'lab_report_link', AISENSY_DISCHARGE_CAMPAIGN: 'discharge_link',
  AISENSY_APPOINTMENT_CAMPAIGN: 'appointment_update', AISENSY_RATING_CAMPAIGN: 'rating_request:hi',
  AISENSY_WELCOME_CAMPAIGN: 'welcome_patient', AISENSY_VISIT_SUMMARY_CAMPAIGN: 'visit_summary',
  // follow_up_due, not follow_up_reminder: Meta filed the latter as Marketing
  // (0281); follow_up_due takes the same four values in the same order.
  AISENSY_FOLLOW_UP_CAMPAIGN: 'follow_up_due',
  AISENSY_SURGERY_REMINDER_CAMPAIGN: 'surgery_reminder', AISENSY_SURGERY_AFTERCARE_CAMPAIGN: 'surgery_aftercare',
}

const AUTO_TEMPLATE: Record<string, string> = {
  AISENSY_WELCOME_CAMPAIGN: 'welcome_patient', AISENSY_VISIT_SUMMARY_CAMPAIGN: 'visit_summary',
  AISENSY_FOLLOW_UP_CAMPAIGN: 'follow_up_due',
  // 0289: before and after a planned surgery, in the hospital's own words.
  AISENSY_SURGERY_REMINDER_CAMPAIGN: 'surgery_reminder', AISENSY_SURGERY_AFTERCARE_CAMPAIGN: 'surgery_aftercare',
  // 0280: billing notices to a business (_shared/billingTemplates.ts). Meta only.
  AISENSY_PLAN_RENEWAL_CAMPAIGN: 'plan_renewal_reminder', AISENSY_PLAN_AUTO_DEBIT_CAMPAIGN: 'plan_auto_debit_notice',
  AISENSY_PLAN_CHANGE_CAMPAIGN: 'plan_change_update',
  // 0345: the free first month.
  AISENSY_TRIAL_ENDING_CAMPAIGN: 'plan_trial_ending', AISENSY_TRIAL_ENDED_CAMPAIGN: 'plan_trial_ended',
  // 0323: Sehatsandhi International (_shared/intlTemplates.ts). Meta only.
  AISENSY_INTL_UPDATE_CAMPAIGN: 'intl_request_update', AISENSY_INTL_TEAM_CAMPAIGN: 'intl_team_new_request',
  // 0344: Treatment on EMI (_shared/financeTemplates.ts). Meta only.
  AISENSY_EMI_LINK_CAMPAIGN: 'emi_request_link', AISENSY_EMI_STATUS_CAMPAIGN: 'emi_status',
  AISENSY_EMI_HOSPITAL_CAMPAIGN: 'emi_hospital_update', AISENSY_EMI_LENDER_CAMPAIGN: 'emi_lender_update',
}

function metaTemplate(t: TemplateSend): { name: string; lang: string } | null {
  if (t.sender) {
    const own = envs(t.campaignEnv).map(e => OWN_TEMPLATE[e]).find(Boolean)
    if (!own) return null
    const [name, lang] = own.split(':')
    return { name, lang: lang || 'en' }
  }
  // 0262: the automatic messages' templates have one name everywhere; a
  // secret may still override it.
  const fixed = envs(t.campaignEnv).map(e => AUTO_TEMPLATE[e]).find(Boolean)
  // META_TEMPLATE_NAME is the login template's older secret; login_code its default.
  const raw = firstSet(envs(t.campaignEnv).map(metaEnvFor))
    ?? (t.otp ? Deno.env.get('META_TEMPLATE_NAME') ?? 'login_code' : null)
  if (!raw) return fixed ? { name: fixed, lang: 'en' } : null
  const [name, lang] = raw.split(':')
  return { name, lang: lang || Deno.env.get('META_TEMPLATE_LANG') || 'en' }
}

/**
 * Whether any provider is set up to carry this template — asked before money
 * is taken for a message, so nothing is charged for a send that cannot start.
 */
export function canSendTemplate(t: Pick<TemplateSend, 'campaignEnv' | 'otp' | 'sender'>): boolean {
  if (t.sender) return !!metaTemplate({ ...t, to: '', userName: '', params: [] })
  return metaConfigured() && !!metaTemplate({ ...t, to: '', userName: '', params: [] })
}

async function viaMeta(t: TemplateSend): Promise<SendOutcome | null> {
  const tpl = metaTemplate(t)
  if (!tpl || (!t.sender && !metaConfigured())) return null
  const text = (s: string) => ({ type: 'text', text: s })
  const components: unknown[] = []
  if (t.params.length) components.push({ type: 'body', parameters: t.params.map(text) })
  // 'url' even though the button is COPY_CODE. Meta rejects the send outright
  // if this says 'copy_code', and a code template sent without the button
  // parameter arrives with a button that does nothing.
  if (t.otp) components.push({ type: 'button', sub_type: 'url', index: 0, parameters: [text(t.params[0])] })
  const r = await graphSend({
    to: t.to, type: 'template',
    template: { name: tpl.name, language: { code: tpl.lang }, components },
  }, t.sender?.phoneNumberId ?? (t.fromClinic ? Deno.env.get('META_CLINIC_PHONE_NUMBER_ID') ?? undefined : undefined), t.sender?.token)
  return { ok: r.ok, provider: 'meta', error: r.error, unreachable: r.unreachable, id: r.id }
}

/**
 * One message to Meta's Cloud API. `message` is everything but
 * messaging_product: { to, type, text | interactive | template | … }, or a
 * read receipt { status: 'read', message_id }. Never throws.
 */
export async function graphSend(
  message: Record<string, unknown>,
  /** The number to send from. A reply goes out from the number that was written to. */
  fromPhoneId?: string,
  /** 0261: the key for a clinic's own number; ours otherwise. */
  accessToken?: string,
): Promise<{ ok: boolean; id?: string; error?: string; unreachable?: boolean }> {
  const phoneId = fromPhoneId ?? Deno.env.get('META_PHONE_NUMBER_ID')
  const token = accessToken ?? Deno.env.get('META_ACCESS_TOKEN')
  if (!phoneId || !token) return { ok: false, error: 'META_PHONE_NUMBER_ID / META_ACCESS_TOKEN not set' }
  try {
    const res = await fetch(`${GRAPH}/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...message }),
    })
    // deno-lint-ignore no-explicit-any
    const body = await res.json().catch(() => ({})) as any
    if (res.ok) return { ok: true, id: body?.messages?.[0]?.id }
    const code = body?.error?.code
    // Meta's message is often just "Invalid parameter"; which one is in
    // error_data.details. Never contains the template's variables.
    const details = body?.error?.error_data?.details
    return {
      ok: false,
      error: `whatsapp ${res.status}: ${String(body?.error?.message ?? '').slice(0, 150)}${code ? ` (${code})` : ''}${details ? ` — ${String(details).slice(0, 200)}` : ''}`,
      // 131026: cannot deliver — most often the number has no WhatsApp account.
      // 131047: outside the allowed window for a non-template send.
      unreachable: code === 131026 || code === 131047,
    }
  } catch (e) {
    return { ok: false, error: `whatsapp: ${String((e as Error).message ?? e)}` }
  }
}

/**
 * Send a template. Never throws: a provider outage must not fail whatever
 * called this.
 */
export async function sendTemplate(t: TemplateSend): Promise<SendOutcome> {
  // A clinic's own number is on Meta and nowhere else.
  if (t.sender) return await viaMeta(t) ?? { ok: false, provider: null, error: `${envs(t.campaignEnv).join(' / ')} is not set` }
  const r = await viaMeta(t)
  if (r) return r
  return { ok: false, provider: null, error: `${envs(t.campaignEnv).join(' / ')} is not set` }
}
