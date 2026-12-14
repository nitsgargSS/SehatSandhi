import type { MockKind } from './Mocks'

// The solutions, in a doctor's words. Each one is a short story (problem, what changes, steps, result) and
// carries an honest status, checked against the app and the production database on 14 Dec 2026.
// live      = works today
// launching = built and open, still being filled in
// testing   = built, in testing
// soon      = not built yet
export type Status = 'live' | 'launching' | 'testing' | 'soon'
export type Step = { title: string; text: string; kind: MockKind }
export type Solution = {
  id: string; title: string; problem: string; change: string; result: string
  status: Status; note: string
  gaps: string[]            // survey answers that put this solution first
  steps: Step[]
  tab?: string              // a working screen to open next
}

export const STATUS_LABEL: Record<Status, string> = { live: 'Live', launching: 'Launching', testing: 'In testing', soon: 'Coming soon' }

export const SOLUTIONS: Solution[] = [
  { id: 'found', title: 'Be found and fill my clinic', problem: '“New patients cannot find me, and I have no way to reach them.”',
    change: 'Patients scan your QR code or message you on WhatsApp, see your own page, and book without calling.',
    result: 'More of the people searching near you reach you, and book themselves.', status: 'live',
    note: 'QR poster, WhatsApp booking and your clinic page are live.', gaps: ['reach'],
    steps: [
      { title: 'A QR code that is yours', text: 'Put it at the clinic, on the prescription pad, on your door.', kind: 'qr' },
      { title: 'A page patients can open', text: 'Your name, speciality, timings and a Book on WhatsApp button.', kind: 'site' },
      { title: 'They book on WhatsApp', text: 'A menu in Hindi and English: find a doctor, pick a time, give name and age.', kind: 'chat' },
    ], tab: 'page' },
  { id: 'referral', title: 'Work with other labs and hospitals', problem: '“I send tests and patients to others, and I never know what happened or who owes whom.”',
    change: 'Send tests to a partner lab on Sehatsandhi. The report comes back to you, and a ledger keeps a clear account between you.',
    result: 'No chasing reports, and a monthly statement both sides agree on.', status: 'live',
    note: 'Partner labs are live. Referring patients between hospitals, and inviting other businesses to join, is coming soon.', gaps: ['lab', 'reports'],
    steps: [
      { title: 'Send tests to another lab', text: 'Choose the lab, its tests at its prices, and who pays.', kind: 'refer' },
      { title: 'The report comes back', text: 'The lab does it and signs it. You see it in Reports ready.', kind: 'labreport' },
      { title: 'A clear ledger between you', text: 'Agreed terms, the same lines on both sides, and a monthly statement.', kind: 'ledger' },
      { title: 'Grow your network', text: 'Invite the labs, pharmacies, hospitals and doctors you work with.', kind: 'network' },
    ] },
  { id: 'places', title: 'Practise at several places', problem: '“I sit at more than one hospital, and my timings are in my head.”',
    change: 'Set your days, hours and fee for each place. Patients book the right place and time, and are told which building to go to.',
    result: 'No clashes between places, and patients arrive at the right door.', status: 'live',
    note: 'Live and tested: hours, patients per hour and fee are set place by place, and a time booked at one place is withdrawn at your others.', gaps: ['staff'],
    steps: [
      { title: 'Set hours place by place', text: 'Days, hours, patients per window and your fee at each place.', kind: 'places' },
      { title: 'Patients book by place and time', text: 'They see only the days you sit at each place.', kind: 'placebook' },
      { title: 'Never in two places at once', text: 'Booked at one place, that time disappears at the others.', kind: 'queue' },
    ] },
  { id: 'sections', title: 'Reports that move between sections', problem: '“Staff walk papers from the ward to the lab to the pharmacy, and things get lost.”',
    change: 'A prescription reaches the pharmacy, a test reaches the lab, the signed report comes back to the doctor, and a planned surgery sends its own instructions.',
    result: 'Each section sees what it needs, when it needs it. Less walking, fewer mistakes.', status: 'live',
    note: 'Prescriptions to pharmacy, lab orders and reports back to the doctor, and planned surgeries with before and after messages are live.', gaps: ['lab', 'pharmacy', 'records'],
    steps: [
      { title: 'Prescription reaches the pharmacy', text: 'It waits there. No paper walks across.', kind: 'rxwait' },
      { title: 'Tests reach the lab', text: 'The lab accepts, does and signs.', kind: 'laborder' },
      { title: 'Reports come back to the doctor', text: 'The ordering doctor is told when it is ready.', kind: 'labreport' },
      { title: 'Surgery planned, patient informed', text: 'Plan the date once. Instructions before and care advice after go out on WhatsApp.', kind: 'surgery' },
    ], tab: 'billing' },
  { id: 'international', title: 'Be visible to international patients', problem: '“Patients abroad look for treatment here, and I have no way to be seen.”',
    change: 'List your hospital with its treatments. International enquiries come to you through Sehatsandhi, with quotes and travel handled.',
    result: 'A new kind of patient, found through one trusted place.', status: 'launching',
    note: 'The international patients portal is live. Hospitals are being added now, and there is a strict eligibility check.', gaps: ['reach'],
    steps: [
      { title: 'Your hospital, listed', text: 'Treatments and packages, shown to patients abroad.', kind: 'intl' },
      { title: 'Enquiries come to you', text: 'You see the patient’s need and send a quote through Sehatsandhi.', kind: 'intl' },
    ] },
  { id: 'whatsapp', title: 'Stay connected to patients on WhatsApp', problem: '“Patients forget follow-ups, and I cannot message each one.”',
    change: 'Reminders and messages go out on WhatsApp by themselves: a welcome, the prescription and bill after the visit, a follow-up reminder.',
    result: 'More patients come back for reviews, and know where their papers are.', status: 'live',
    note: 'Automatic messages work on the shared Sehatsandhi number. Connecting your own number is coming soon.', gaps: ['followup', 'reach'],
    steps: [
      { title: 'Choose what goes out', text: 'Switch on the messages you want.', kind: 'autoset' },
      { title: 'A follow-up reminder', text: 'When you advise a review, the patient is reminded on WhatsApp.', kind: 'remind' },
    ] },
  { id: 'records', title: 'Keep every patient’s record in one place', problem: '“Visits, prescriptions, bills and reports are in different books.”',
    change: 'One record per patient: every visit, prescription, bill and report, found in seconds.',
    result: 'You open a patient and see everything. Nothing is lost when staff change.', status: 'live',
    note: 'Live. ABHA linking is in testing.', gaps: ['records', 'billing', 'queue', 'reports', 'staff'],
    steps: [
      { title: 'The queue', text: 'Booked and walk-in patients in one live list.', kind: 'queue' },
      { title: 'The visit', text: 'History in front of you. Prescription in one tap.', kind: 'visit' },
      { title: 'The bill', text: 'Fees and receipt, and the day’s collection ready.', kind: 'bill' },
      { title: 'The record', text: 'Everything for that patient, together.', kind: 'record' },
    ], tab: 'queue' },
  { id: 'abha', title: 'Be ready for digital health (ABHA / ABDM)', problem: '“Patients will start asking for ABHA. I do not want to be the clinic that cannot.”',
    change: 'Create or link a patient’s ABHA with their own OTP at your desk, and let them register by sharing from their phone.',
    result: 'Ready when ABHA becomes part of everyday practice.', status: 'testing',
    note: 'Built and in testing on the government’s sandbox. Not yet approved.', gaps: ['abha'],
    steps: [
      { title: 'Create or link ABHA', text: 'With the patient’s own OTP.', kind: 'abha' },
      { title: 'Patient shares by QR', text: 'Scan your counter QR and the registration is done.', kind: 'share' },
    ] },
]
