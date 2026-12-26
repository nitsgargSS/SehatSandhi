// Our own safeguard, not an ABDM rule (ABDM words none for the Aadhaar OTP flow): for a patient under 18 a
// parent or guardian gives the consent, and linking is refused without one.

export const RELATIONS = ['Mother', 'Father', 'Legal guardian']

/** dob as ABDM sends it (dd-mm-yyyy) or as we store it (yyyy-mm-dd). Unknown or unreadable is not "under 18". */
export function isUnder18(dob: string | null | undefined, now = new Date()): boolean {
  const a = /^(\d{2})-(\d{2})-(\d{4})$/.exec(dob ?? ''), b = /^(\d{4})-(\d{2})-(\d{2})/.exec(dob ?? '')
  const [y, m, d] = a ? [+a[3], +a[2], +a[1]] : b ? [+b[1], +b[2], +b[3]] : [0, 0, 0]
  if (!y) return false
  const t = new Date(now.getTime() + 5.5 * 3600_000)   // the date in India
  const month = t.getUTCMonth() + 1
  const age = t.getUTCFullYear() - y - (month < m || (month === m && t.getUTCDate() < d) ? 1 : 0)
  return age < 18
}

export type Guardian = { name: string; relation: string }

/** What the browser sent, or null if it is not a usable guardian. */
export function readGuardian(x: unknown): Guardian | null {
  const g = x as { name?: unknown; relation?: unknown } | null | undefined
  const name = typeof g?.name === 'string' ? g.name.replace(/\s+/g, ' ').trim().slice(0, 80) : ''
  const relation = typeof g?.relation === 'string' ? g.relation : ''
  return name.length >= 2 && RELATIONS.includes(relation) ? { name, relation } : null
}
