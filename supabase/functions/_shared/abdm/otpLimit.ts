// One patient gets an OTP and two resends (CRT_ABHA_106, VRFY_ABHA_405), then none for 30 minutes,
// however the screen is closed and reopened. The screen's own counter starts again on reopening;
// this one is read from the audit of OTPs actually sent. A completed verification starts it again.

export const OTP_MAX = 3
export const OTP_LOCK_MS = 30 * 60_000

export type OtpEvent = { kind: string; detail?: string | null; created_at: string }
/** 'main' proves who the patient is (Aadhaar or ABHA OTP); 'mobile' proves a contact number. Counted apart. */
export type OtpSeries = 'main' | 'mobile'

const isMobile = (detail?: string | null) => detail === 'communication mobile' || detail === 'update mobile'
const endsSeries = (e: OtpEvent, series: OtpSeries) =>
  series === 'main' ? e.kind === 'abha_created' || e.kind === 'abha_existing' : e.kind === 'linked'

/** Minutes left to wait, or 0 when another OTP may be sent. `events` are this patient's, newest first. */
export function otpWaitMinutes(events: OtpEvent[], series: OtpSeries, now: number): number {
  const sent: number[] = []
  for (const e of events) {
    if (endsSeries(e, series)) break
    if (e.kind === 'otp_requested' && isMobile(e.detail) === (series === 'mobile')) sent.push(Date.parse(e.created_at))
    if (sent.length === OTP_MAX) break
  }
  if (sent.length < OTP_MAX || sent[0] - sent[OTP_MAX - 1] > OTP_LOCK_MS) return 0
  return Math.max(0, Math.ceil((sent[0] + OTP_LOCK_MS - now) / 60_000))
}
