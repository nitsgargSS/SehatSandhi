import type { Guardian } from '../../supabase/functions/_shared/abdm/guardian'
import { supabase } from './supabase'

// 0287: ABDM — the patient's ABHA, the clinic's HFR ID and each doctor's HPR ID.
// The screens show only for a clinic an admin has switched ABDM on for.

export async function abdmEnabled(businessId: string): Promise<boolean> {
  const { data } = await supabase.from('businesses').select('abdm_enabled').eq('id', businessId).maybeSingle()
  return !!(data as { abdm_enabled?: boolean } | null)?.abdm_enabled
}

/** Link, change or remove (both blank) a patient's ABHA. Typed in by staff, so not verified. */
export async function setAbha(businessId: string, memberId: string, abhaNumber: string, abhaAddress: string) {
  const { data, error } = await supabase.rpc('sehat_set_abha', {
    p_business: businessId, p_member: memberId, p_number: abhaNumber.trim() || null, p_address: abhaAddress.trim() || null,
  })
  if (error) throw new Error(error.message)
  return data as { changed: number }
}

export async function setHfrId(businessId: string, hfrId: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('sehat_set_hfr_id', { p_business: businessId, p_hfr: hfrId.trim() || null })
  if (error) throw new Error(error.message)
  return (data as string | null) ?? null
}

export async function setHprId(businessId: string, practitionerId: string, hprId: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('sehat_set_hpr_id', { p_business: businessId, p_practitioner: practitionerId, p_hpr: hprId.trim() || null })
  if (error) throw new Error(error.message)
  return (data as string | null) ?? null
}

/** 91-1234-5678-9012 as the patient's card prints it, from whatever was typed. */
export function formatAbhaNumber(s: string): string {
  const d = s.replace(/\D/g, '').slice(0, 14)
  return [d.slice(0, 2), d.slice(2, 6), d.slice(6, 10), d.slice(10, 14)].filter(Boolean).join('-')
}

// ── 0358: ABHA creation by Aadhaar OTP, through the abdm-gateway function ──────
// The Aadhaar number and the OTP go to the gateway once and are encrypted there for ABDM;
// they are never stored. The user's ABDM token stays on the server.

async function gateway<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('abdm-gateway', { body })
  if (error) {
    let msg = error.message
    try { const j = await (error as unknown as { context?: Response }).context?.json?.(); if (j?.error) msg = String(j.error) } catch { /* keep the generic message */ }
    throw new Error(msg)
  }
  return data as T
}

export interface CurrentAddress { address: string; city: string; district: string; state: string; pinCode: string }
export interface AbhaDetailFields {
  address: string; pinCode: string; email: string; mobile: string; state: string; district: string; city: string
  /** Set when the patient now lives elsewhere; absent or null means the ABHA address (0386). */
  current?: CurrentAddress | null
}
export interface AbhaProfile {
  photo?: string; address?: string; pinCode?: string; email?: string; city?: string
  abhaNumber: string; name: string; firstName: string; middleName: string; lastName: string
  gender: string; dob: string; mobile: string; stateName: string; districtName: string; addresses: string[]
}
export const abhaSendOtp = (businessId: string, aadhaar: string, memberId: string, consentVersion: string, guardian?: Guardian | null) =>
  gateway<{ ok: true; txnId: string; message: string }>({ action: 'abha-otp', businessId, aadhaar, memberId, consent: true, declarationsOk: true, consentVersion, guardian })
export const abhaEnrol = (businessId: string, txnId: string, otp: string, mobile: string, memberId: string) =>
  gateway<{ ok: true; txnId: string; isNew: boolean; profile: AbhaProfile }>({ action: 'abha-enrol', businessId, txnId, otp, mobile, memberId })
export const abhaSuggest = (businessId: string, txnId: string) =>
  gateway<{ ok: true; addresses: string[] }>({ action: 'abha-suggest', businessId, txnId })
export const abhaClaim = (businessId: string, txnId: string, abhaAddress: string, memberId: string) =>
  gateway<{ ok: true; abhaNumber: string; address: string }>({ action: 'abha-claim', businessId, txnId, abhaAddress, memberId })
export async function abhaSave(businessId: string, txnId: string, memberId: string, details?: AbhaDetailFields, guardian?: Guardian | null) {
  // 0386: `details` holds the address as ABDM sent it; a different current address is kept beside it, for this clinic.
  const { current, ...fromAbha } = details ?? ({} as AbhaDetailFields)
  if (current) checkCurrent(current)
  const r = await gateway<{ ok: true; abha_number: string; abha_address: string | null }>(
    { action: 'abha-save', businessId, txnId, memberId, details: details ? fromAbha : undefined, guardian })
  if (current) await abhaUpdateContact(businessId, memberId, { current })
  return r
}
const checkCurrent = (c: CurrentAddress) => {
  if (!c.address.trim()) throw new Error('Type the current address, or tick "same as the ABHA address".')
  if (c.pinCode.trim() && !/^[1-9]\d{5}$/.test(c.pinCode.trim())) throw new Error('A PIN code has 6 digits.')
}
/** What was kept from the ABHA for this patient at this clinic (0381). */
export async function abhaPatientProfile(businessId: string, memberId: string): Promise<(Partial<AbhaDetailFields> & { photo?: string | null; pin_code?: string | null; current?: CurrentAddress | null }) | null> {
  const { data } = await supabase.rpc('sehat_abdm_patient_profile', { p_business: businessId, p_member: memberId })
  return data ?? null
}

/** Mobile, email and this clinic's current address (null: same as the ABHA one). The ABDM address is not changed (0386). */
export async function abhaUpdateContact(businessId: string, memberId: string, details: { mobile?: string; email?: string; current?: CurrentAddress | null }) {
  const { error } = await supabase.rpc('sehat_abdm_update_contact', { p_business: businessId, p_member: memberId, p_details: details })
  if (error) throw new Error(error.message)
}

// ── Verifying an EXISTING ABHA (login by ABHA number / Aadhaar, or find by mobile) ──
export type VerifyMode = 'abha-number-mobile' | 'abha-number-aadhaar' | 'aadhaar' | 'address-mobile' | 'address-aadhaar'
export interface FoundAbha { index: number; abhaNumber: string; name: string; gender: string; kycVerified: boolean }
export const abhaLoginOtp = (businessId: string, mode: VerifyMode, value: string, memberId: string, consentVersion?: string, guardian?: Guardian | null) =>
  gateway<{ ok: true; txnId: string; message: string }>({ action: 'abha-login-otp', businessId, mode, value, memberId, ...(consentVersion ? { consent: true, declarationsOk: true, consentVersion, guardian } : {}) })
export const abhaLoginVerify = (businessId: string, mode: VerifyMode, txnId: string, otp: string, memberId: string) =>
  gateway<{ ok: true; txnId: string; profile: AbhaProfile; linkedTo: { memberId: string; name: string } | null }>({ action: 'abha-login-verify', businessId, mode, txnId, otp, memberId })
export const abhaFind = (businessId: string, mobile: string) =>
  gateway<{ ok: true; txnId: string; found: FoundAbha[] }>({ action: 'abha-find', businessId, mobile })
export const abhaFindOtp = (businessId: string, txnId: string, index: number, memberId: string) =>
  gateway<{ ok: true; txnId: string; message: string }>({ action: 'abha-find-otp', businessId, txnId, index, memberId })
export const abhaFindVerify = (businessId: string, txnId: string, otp: string, memberId: string) =>
  gateway<{ ok: true; txnId: string; profile: AbhaProfile; linkedTo: { memberId: string; name: string } | null }>({ action: 'abha-find-verify', businessId, txnId, otp, memberId })

// ── Returning patient (CRT_ABHA_116) ──
export interface AbhaMatch {
  exact: { member_id: string; name: string; verified: boolean } | null
  candidates: { member_id: string; name: string; phone: string | null; age_years: number | null; gender: string | null; same_mobile: boolean; same_dob: boolean; same_age?: boolean; same_mrn?: boolean }[]
}
export const abhaMatch = (businessId: string, txnId: string, mobile: string, mrn = '') =>
  gateway<{ ok: true } & AbhaMatch>({ action: 'abha-match', businessId, txnId, mobile, mrn })

// ── The ABHA card ──
export const abhaCard = (businessId: string, txnId: string, download: boolean) =>
  gateway<{ ok: true; contentType: string; data: string }>({ action: 'abha-card', businessId, txnId, download })

// ── Scan & Share (0360) ──
export interface AbhaShare {
  id: string; counter_id: string; abha_address: string; abha_number: string | null; name: string | null; gender: string | null
  birth_year: string | null; birth_month: string | null; birth_day: string | null; phone: string | null
  token_number: number; status: 'new' | 'linked' | 'dismissed'; patient_member_id: string | null; created_at: string
}
export const shareLink = (businessId: string, shareId: string, memberId: string) =>
  gateway<{ ok: true }>({ action: 'share-link', businessId, shareId, memberId })

// ── ABHA-address login: ABDM says which ways in the address offers ──
export const abhaAddrSearch = (businessId: string, value: string) =>
  gateway<{ ok: true; address: string; ways: ('mobile' | 'aadhaar')[]; others: number }>({ action: 'abha-addr-search', businessId, value })

// ── Update the mobile on the ABHA ──
export const abhaMobileOtp = (businessId: string, txnId: string, mobile: string, memberId?: string) =>
  gateway<{ ok: true; mobileTxnId: string; message: string }>({ action: 'abha-mobile-otp', businessId, txnId, mobile, memberId })
export const abhaMobileVerify = (businessId: string, txnId: string, mobileTxnId: string, otp: string) =>
  gateway<{ ok: true }>({ action: 'abha-mobile-verify', businessId, txnId, mobileTxnId, otp })

// ── Communication mobile of a new ABHA (CRT_ABHA_109) ──
export const abhaCMobileOtp = (businessId: string, txnId: string, mobile: string, memberId: string) =>
  gateway<{ ok: true; txnId: string; message: string }>({ action: 'abha-cmobile-otp', businessId, txnId, mobile, memberId })
export const abhaCMobileVerify = (businessId: string, txnId: string, mobileTxnId: string, otp: string, memberId: string) =>
  gateway<{ ok: true }>({ action: 'abha-cmobile-verify', businessId, txnId, mobileTxnId, otp, memberId })
