/** District and state (and a town to start from) for a 6-digit PIN, from India Post. Null when it is unknown or the service is down:
 *  the boxes are then typed by hand. Only the PIN is sent. */
export async function lookupPin(pin: string): Promise<{ city: string; district: string; state: string } | null> {
  if (!/^[1-9]\d{5}$/.test(pin)) return null
  try {
    const res = await fetch(`https://api.postalpincode.in/pincode/${pin}`)
    const po = (await res.json())?.[0]?.PostOffice?.[0]
    if (!po?.District) return null
    // The town is not reliably given (its "Block" for 135003 is Ambala), so the district stands in until typed.
    return { city: po.District, district: po.District, state: po.State ?? '' }
  } catch { return null }
}
