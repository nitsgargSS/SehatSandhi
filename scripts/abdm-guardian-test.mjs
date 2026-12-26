import { isUnder18, readGuardian } from '../supabase/functions/_shared/abdm/guardian.ts'
let bad = 0
const ok = (what, cond) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) bad++ }
const now = new Date('2026-12-26T06:00:00Z')
ok('a child, ABDM date form', isUnder18('10-12-2018', now) === true)
ok('an adult', isUnder18('12-09-1978', now) === false)
ok('the day before the 18th birthday', isUnder18('27-12-2008', now) === true)
ok('on the 18th birthday', isUnder18('26-12-2008', now) === false)
ok('stored date form', isUnder18('2018-12-10', now) === true)
ok('unknown date is not treated as a child', isUnder18('', now) === false && isUnder18(undefined, now) === false)
ok('guardian with name and relation', readGuardian({ name: '  Asha  Rani ', relation: 'Mother' })?.name === 'Asha Rani')
ok('no relation, no guardian', readGuardian({ name: 'Asha', relation: '' }) === null)
ok('no name, no guardian', readGuardian({ name: ' ', relation: 'Father' }) === null && readGuardian(null) === null)
console.log(bad ? `${bad} FAILED` : 'All good.')
process.exit(bad ? 1 : 0)
