import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'

/** ABDM has confirmed who this patient is (0383), so name, gender, date of birth and ABHA number
 *  are locked, also while the address is being verified again. `again` re-reads it. */
export function useAbhaConfirmed(memberId: string, again: unknown) {
  const [confirmed, setConfirmed] = useState(false)
  useEffect(() => {
    let stale = false
    supabase.from('patient_members').select('abha_confirmed_number').eq('id', memberId).maybeSingle()
      .then(({ data }) => { if (!stale) setConfirmed(!!(data as { abha_confirmed_number?: string | null } | null)?.abha_confirmed_number) })
    return () => { stale = true }
  }, [memberId, again])
  return confirmed
}
