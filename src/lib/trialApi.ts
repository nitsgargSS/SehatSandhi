// The free first month (0345): the offer, a business's own request, and the
// admin's list. Every rule is the database's; this only asks.
import { useEffect, useState } from 'react'
import { supabase } from './supabase'

export type TrialStatus = 'requested' | 'approved' | 'rejected' | 'ended' | 'paid'
export interface MyTrial {
  status: TrialStatus | null
  starts_on: string | null
  ends_on: string | null
  note: string | null
  days: number
  can_ask: boolean
}
export interface AdminTrial {
  business_id: string; name: string; vertical: string; phone: string; addons: string[]
  status: TrialStatus; requested_at: string; starts_on: string | null; ends_on: string | null; note: string | null
}

export const TRIAL_VERTICALS = ['clinic', 'hospital', 'lab', 'pharmacy']

/** Days of the free month on offer; 0 when it is off (or the database has no 0345 yet). */
export function useTrialDays(): number {
  const [days, setDays] = useState(0)
  useEffect(() => {
    supabase.rpc('sehat_trial_days').then(({ data }) => setDays(Number(data) || 0), () => setDays(0))
  }, [])
  return days
}

export async function myTrial(businessId: string): Promise<MyTrial | null> {
  const { data, error } = await supabase.rpc('sehat_trial_mine', { p_business: businessId })
  return error ? null : data as MyTrial
}

export async function requestTrial(businessId: string, addons: string[], pkg?: string): Promise<void> {
  const { error } = await supabase.rpc('sehat_trial_request', { p_business: businessId, p_addons: addons, ...(pkg ? { p_package: pkg } : {}) })
  if (error) throw new Error(error.message)
}

export async function adminTrials(): Promise<AdminTrial[]> {
  const { data, error } = await supabase.rpc('sehat_admin_trials')
  if (error) throw new Error(error.message)
  return (data ?? []) as AdminTrial[]
}

export async function adminTrialDecide(businessId: string, approve: boolean, note?: string): Promise<void> {
  const { error } = await supabase.rpc('sehat_admin_trial_decide', { p_business: businessId, p_approve: approve, p_note: note ?? null })
  if (error) throw new Error(error.message)
}

export async function adminTrialDaysSet(days: number): Promise<void> {
  const { error } = await supabase.rpc('sehat_admin_trial_days_set', { p_days: days })
  if (error) throw new Error(error.message)
}
