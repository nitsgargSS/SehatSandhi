import { createContext, useContext, type ReactNode } from 'react'

// Who the screens are drawn for. A doctor who has typed their name sees their own name and clinic.
export type MockProfile = { doctor: string; clinic: string; where: string }
export const DEFAULT_PROFILE: MockProfile = { doctor: 'Dr. Sharma', clinic: 'Dr. Sharma’s Clinic', where: 'Eye · Indore' }
export const ProfileCtx = createContext<MockProfile>(DEFAULT_PROFILE)

// Illustrated app screens for the doctors' meet page. They mirror what the app really does, with made-up
// names and numbers (no real patient or clinic data). Each is drawn for a ~250px-wide phone.

export const TEAL = '#0f766e'
const INK = '#1f2937'
const MUTED = '#6b7280'
const LINE = '#e5e7eb'

export function Phone({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <div style={{ width: 262, margin: '0 auto', background: '#111827', borderRadius: 34, padding: 9, boxShadow: '0 18px 40px rgba(15,23,42,.22)' }}>
      <div style={{ background: '#fff', borderRadius: 26, overflow: 'hidden', minHeight: 440, display: 'flex', flexDirection: 'column' }}>
        <div style={{ background: TEAL, color: '#fff', padding: '14px 14px 10px', fontSize: 13, fontWeight: 700 }}>{title ?? 'Sehatsandhi'}</div>
        <div style={{ padding: 12, flex: 1, fontSize: 12, color: INK }}>{children}</div>
      </div>
    </div>
  )
}

const Pill = ({ children, tone = 'teal' }: { children: ReactNode; tone?: 'teal' | 'amber' | 'green' | 'gray' }) => {
  const c = { teal: ['#ccfbf1', '#115e59'], amber: ['#fef3c7', '#92400e'], green: ['#dcfce7', '#166534'], gray: ['#f3f4f6', '#4b5563'] }[tone]
  return <span style={{ background: c[0], color: c[1], borderRadius: 99, padding: '2px 8px', fontSize: 10.5, fontWeight: 700 }}>{children}</span>
}
const Row = ({ a, b, c }: { a: ReactNode; b?: ReactNode; c?: ReactNode }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', borderBottom: `1px solid ${LINE}` }}>
    <div style={{ flex: 1, fontWeight: 600 }}>{a}</div>{b && <div style={{ color: MUTED }}>{b}</div>}{c}
  </div>
)
const Bubble = ({ me, children }: { me?: boolean; children: ReactNode }) => (
  <div style={{ alignSelf: me ? 'flex-end' : 'flex-start', background: me ? '#dcf8c6' : '#f3f4f6', borderRadius: 12, padding: '7px 10px', maxWidth: '85%', lineHeight: 1.35 }}>{children}</div>
)
const H = ({ children }: { children: ReactNode }) => <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 6 }}>{children}</div>
const Btn = ({ children }: { children: ReactNode }) => <div style={{ background: TEAL, color: '#fff', borderRadius: 10, padding: '9px 0', textAlign: 'center', fontWeight: 700, marginTop: 10 }}>{children}</div>
const Box = ({ children }: { children: ReactNode }) => <div style={{ border: `1px solid ${LINE}`, borderRadius: 12, padding: 10, marginBottom: 8 }}>{children}</div>

export type MockKind =
  | 'qr' | 'chat' | 'queue' | 'visit' | 'bill' | 'remind'
  | 'beds' | 'ward' | 'wardrx' | 'discharge'
  | 'rxwait' | 'stock' | 'pharmbill'
  | 'laborder' | 'labreport'
  | 'refer' | 'ledger'
  | 'abha' | 'share' | 'places' | 'placebook' | 'invite' | 'invited' | 'network' | 'site' | 'surgery' | 'autoset' | 'intl' | 'record'

export function Mock({ kind }: { kind: MockKind }) {
  const P = useContext(ProfileCtx)
  switch (kind) {
    case 'qr': return (<Phone title={P.clinic}>
      <div style={{ textAlign: 'center' }}>
        <div style={{ width: 140, height: 140, margin: '6px auto 10px', background: `repeating-conic-gradient(#111 0% 25%, #fff 0% 50%) 0 / 14px 14px`, border: '8px solid #fff', outline: `1px solid ${LINE}` }} />
        <H>Scan to book or check in</H>
        <div style={{ color: MUTED }}>{P.where}<br />Mon–Sat, 10 am – 6 pm</div>
        <Btn>Message us on WhatsApp</Btn>
      </div></Phone>)
    case 'chat': return (<Phone title="WhatsApp · Sehatsandhi">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        <Bubble me>Hi</Bubble>
        <Bubble>नमस्ते! 🙏 Sehatsandhi में आपका स्वागत है।<br />आपको क्या चाहिए? नीचे से चुनें।</Bubble>
        <div style={{ border: `1px solid ${LINE}`, borderRadius: 10, overflow: 'hidden' }}>
          {['🩺 डॉक्टर खोजें', '🔬 डायग्नोस्टिक लैब', '💊 मेडिसिन ऑर्डर करें'].map(t => <div key={t} style={{ padding: '7px 10px', borderBottom: `1px solid ${LINE}`, fontWeight: 600 }}>{t}</div>)}
        </div>
        <Bubble me>🩺 डॉक्टर खोजें</Bubble>
        <Bubble>समय चुनें 👇</Bubble>
      </div></Phone>)
    case 'queue': return (<Phone title="Queue · today">
      <Row a="T-05 · Asha R." b="in room" c={<Pill tone="green">Now</Pill>} />
      <Row a="T-06 · Mohan L." b="waiting 8 min" c={<Pill tone="amber">Next</Pill>} />
      <Row a="T-07 · Priya S." b="booked 10:30" c={<Pill tone="gray">Later</Pill>} />
      <Row a="T-08 · Walk-in" b="just now" c={<Pill tone="gray">Later</Pill>} />
      <Btn>Call next patient</Btn></Phone>)
    case 'visit': return (<Phone title="Visit · Priya S.">
      <Box><b>History</b><div style={{ color: MUTED }}>Last visit 3 months ago · Dry eyes</div></Box>
      <Box><b>Prescription</b><div>Lubricant drops · 4×/day · 2 weeks</div></Box>
      <Box><b>Advice</b><div>Review in 2 weeks</div></Box>
      <Btn>Save and print</Btn></Phone>)
    case 'bill': return (<Phone title="Bill · Priya S.">
      <Row a="Consultation" b="₹500" /><Row a="Eye test" b="₹300" />
      <Row a={<b>Total</b>} b={<b>₹800</b>} />
      <div style={{ display: 'flex', gap: 6, marginTop: 10 }}><Pill tone="green">UPI</Pill><Pill tone="gray">Cash</Pill><Pill tone="gray">Card</Pill></div>
      <Btn>Collect and send receipt</Btn></Phone>)
    case 'remind': return (<Phone title="WhatsApp · follow-up">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        <Bubble>Hello Priya, at your last visit {P.doctor} of {P.clinic} advised a follow-up visit on Friday. This is a reminder of that follow-up. Reply to this message if you need to change the date.</Bubble>
        <Bubble me>Thank you</Bubble>
      </div></Phone>)
    case 'beds': return (<Phone title="Beds · Ward A">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
        {[['A1', 1], ['A2', 1], ['A3', 0], ['A4', 1], ['A5', 0], ['A6', 0], ['A7', 1], ['A8', 0]].map(([n, o]) => (
          <div key={n as string} style={{ borderRadius: 10, padding: '10px 0', textAlign: 'center', fontWeight: 700, background: o ? '#fee2e2' : '#dcfce7', color: o ? '#991b1b' : '#166534' }}>{n}</div>))}
      </div>
      <div style={{ marginTop: 10, color: MUTED }}>4 occupied · 4 free</div><Btn>Admit a patient</Btn></Phone>)
    case 'ward': return (<Phone title="Stay · bed A4">
      <Row a="Room, per day" b="₹1,500" /><Row a="Medicines so far" b="₹640" /><Row a="Procedure" b="₹12,000" />
      <Row a={<b>Running total</b>} b={<b>₹14,140</b>} /><Btn>Add a charge</Btn></Phone>)
    case 'wardrx': return (<Phone title="Pharmacy · ward orders">
      <Row a="Bed A4 · Ramesh K." b="3 items" c={<Pill tone="amber">Pending</Pill>} />
      <Row a="Bed A2 · Sunita D." b="2 items" c={<Pill tone="green">Issued</Pill>} />
      <Btn>Issue to ward</Btn></Phone>)
    case 'discharge': return (<Phone title="Discharge summary">
      <Box><b>Ramesh K.</b><div style={{ color: MUTED }}>Admitted 9 Dec · Discharged 12 Dec</div></Box>
      <Box><b>Treatment</b><div>Cataract surgery, uneventful</div></Box>
      <Box><b>Go home on</b><div>Drops 4×/day · Review in 1 week</div></Box>
      <Btn>Print or send</Btn></Phone>)
    case 'rxwait': return (<Phone title="Prescriptions waiting">
      <Row a="Priya S." b={P.doctor} c={<Pill tone="amber">New</Pill>} />
      <Row a="Asha R." b={P.doctor} c={<Pill tone="amber">New</Pill>} />
      <Row a="Mohan L." b="Dr. Verma" c={<Pill tone="green">Billed</Pill>} />
      <Btn>Open and make the bill</Btn></Phone>)
    case 'stock': return (<Phone title="Stock">
      <Row a="Lubricant drops" b="42 in stock" /><Row a="Antibiotic eye drops" b="6 in stock" c={<Pill tone="amber">Low</Pill>} />
      <Row a="Tablet X 10s" b="120 in stock" /><Row a="Batch expiring" b="Jan 2027" c={<Pill tone="amber">Soon</Pill>} />
      <Btn>Add stock</Btn></Phone>)
    case 'pharmbill': return (<Phone title="Pharmacy bill">
      <Row a="Lubricant drops × 1" b="₹180" /><Row a="Antibiotic drops × 1" b="₹95" />
      <Row a={<b>Total</b>} b={<b>₹275</b>} /><Btn>Bill and print</Btn></Phone>)
    case 'laborder': return (<Phone title="Lab · orders">
      <Row a="CBC · Priya S." b={P.doctor} c={<Pill tone="amber">Sample</Pill>} />
      <Row a="Sugar fasting · Asha R." b="Walk-in" c={<Pill tone="amber">Sample</Pill>} />
      <Row a="Lipid profile · Mohan L." b="Dr. Verma" c={<Pill tone="green">Done</Pill>} />
      <Btn>Enter results</Btn></Phone>)
    case 'labreport': return (<Phone title="Report · CBC">
      <Row a="Haemoglobin" b="13.2 g/dL" c={<Pill tone="green">Normal</Pill>} />
      <Row a="WBC" b="11,800" c={<Pill tone="amber">High</Pill>} />
      <Row a="Platelets" b="2.4 lakh" c={<Pill tone="green">Normal</Pill>} />
      <Btn>Sign and send to patient and doctor</Btn></Phone>)
    case 'refer': return (<Phone title="Send tests to another lab">
      <Row a="City Pathology Lab" b="Indore" /><Row a="Thyroid profile" b="₹450" /><Row a="Vitamin D" b="₹900" />
      <Row a="Who pays" b="Hospital" /><Btn>Send to lab</Btn></Phone>)
    case 'ledger': return (<Phone title="Partner lab · ledger">
      <Row a="Tests sent this month" b="38" /><Row a="Agreed rate" b="Partner price" />
      <Row a={<b>Owed this month</b>} b={<b>₹21,400</b>} />
      <div style={{ marginTop: 8, color: MUTED }}>Both sides see the same lines and a monthly statement.</div>
      <Btn>Download statement</Btn></Phone>)
    case 'abha': return (<Phone title="ABHA">
      <Box><b>Create or link ABHA</b><div style={{ color: MUTED }}>With the patient’s own OTP on their phone</div></Box>
      <Row a="ABHA number" b="XX-XXXX-XXXX-1234" /><Row a="ABHA address" b="priya@abdm" />
      <Btn>Link to this patient</Btn></Phone>)
    case 'share': return (<Phone title="Records shared">
      <Box><b>Patient scans your counter QR</b><div style={{ color: MUTED }}>Name, ABHA and mobile reach the desk</div></Box>
      <Row a="Priya S." c={<Pill tone="green">Registered</Pill>} />
      <div style={{ marginTop: 8, color: MUTED }}>No form to fill at the desk.</div></Phone>)
    case 'places': return (<Phone title={`Schedule · ${P.doctor}`}>
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}><Pill tone="teal">City Hospital</Pill><Pill tone="gray">{P.clinic}</Pill></div>
      <Box><b>Tuesday</b><div style={{ color: MUTED }}>10 am – 1 pm · 60-minute windows</div><div style={{ color: MUTED }}>Up to 12 patients per window</div></Box>
      <Box><b>Fee here</b><div style={{ color: MUTED }}>₹800 (set separately for each place)</div></Box>
      <Btn>Save hours for City Hospital</Btn></Phone>)
    case 'invite': return (<Phone title="Invite a business">
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}><Pill tone="teal">Lab</Pill><Pill tone="gray">Pharmacy</Pill><Pill tone="gray">Hospital</Pill><Pill tone="gray">Doctor</Pill></div>
      <Box><b>City Pathology Lab</b><div style={{ color: MUTED }}>Mobile: 98XXX XXXXX</div></Box>
      <div style={{ color: MUTED }}>They get a link on WhatsApp with your name on it.</div><Btn>Send invite on WhatsApp</Btn></Phone>)
    case 'invited': return (<Phone title="WhatsApp">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        <Bubble>{P.doctor} invites City Pathology Lab to join Sehatsandhi. Your first month is free.<br /><span style={{ color: TEAL, fontWeight: 700 }}>Join in two minutes →</span></Bubble>
        <Bubble me>Joined</Bubble>
        <Bubble>✅ You are connected with {P.doctor}. Tests can now be sent to you.</Bubble>
      </div></Phone>)
    case 'network': return (<Phone title="My network">
      <Row a="City Pathology Lab" b="Lab" c={<Pill tone="green">Connected</Pill>} />
      <Row a="Jain Medical Store" b="Pharmacy" c={<Pill tone="green">Connected</Pill>} />
      <Row a="Apollo Hospital" b="Hospital" c={<Pill tone="amber">Invited</Pill>} />
      <Row a="Dr. Verma" b="Doctor" c={<Pill tone="amber">Invited</Pill>} />
      <Btn>Invite another</Btn></Phone>)
    case 'site': return (<Phone title={P.clinic}>
      <div style={{ fontWeight: 800, fontSize: 15 }}>{P.clinic}</div>
      <div style={{ color: MUTED, marginBottom: 8 }}>{P.where}</div>
      <Box><b>Open today</b><div style={{ color: MUTED }}>10 am – 6 pm · Mon to Sat</div></Box>
      <Box><b>{P.doctor}</b><div style={{ color: MUTED }}>Consultation · reviews · procedures</div></Box>
      <Btn>Book on WhatsApp</Btn></Phone>)
    case 'surgery': return (<Phone title="Planned surgery">
      <Row a="Cataract · Ramesh K." b="Fri 9 am" c={<Pill tone="teal">Planned</Pill>} />
      <div style={{ marginTop: 8, fontWeight: 700 }}>Messages to the patient</div>
      <Row a="Day before: instructions" c={<Pill tone="green">Scheduled</Pill>} />
      <Row a="After: care advice" c={<Pill tone="green">Scheduled</Pill>} />
      <Btn>Reschedule or cancel</Btn></Phone>)
    case 'autoset': return (<Phone title="Automatic messages">
      <Row a="Welcome message" c={<Pill tone="green">On</Pill>} />
      <Row a="Prescription and bill after the visit" c={<Pill tone="green">On</Pill>} />
      <Row a="Follow-up reminder" c={<Pill tone="green">On</Pill>} />
      <Row a="Thank-you and rating" c={<Pill tone="gray">Off</Pill>} />
      <div style={{ marginTop: 8, color: MUTED }}>You decide what goes out.</div></Phone>)
    case 'intl': return (<Phone title="International enquiry">
      <Box><b>Knee replacement</b><div style={{ color: MUTED }}>Patient from Kenya · enquiry received</div></Box>
      <Row a="Medical report" c={<Pill tone="green">Received</Pill>} />
      <Row a="Quote from your hospital" c={<Pill tone="amber">Waiting for you</Pill>} />
      <Row a="Travel plan" c={<Pill tone="gray">Next</Pill>} />
      <Btn>Send quote</Btn></Phone>)
    case 'record': return (<Phone title="Priya S. · record">
      <Row a="Visits" b="6" /><Row a="Prescriptions" b="6" /><Row a="Bills" b="₹4,200" /><Row a="Reports" b="3" />
      <div style={{ marginTop: 8, display: 'flex', gap: 6 }}><Pill tone="green">ABHA linked</Pill></div>
      <Btn>Open full history</Btn></Phone>)
    case 'placebook': return (<Phone title={`Book · ${P.doctor}`}>
      <H>Choose a day</H>
      <Row a="Tue · City Hospital" b="10 am – 1 pm" c={<Pill tone="green">Open</Pill>} />
      <Row a={`Thu · ${P.clinic}`} b="5 pm – 8 pm" c={<Pill tone="green">Open</Pill>} />
      <Row a={`Tue at ${P.clinic}`} b="not offered" c={<Pill tone="gray">Closed</Pill>} />
      <div style={{ marginTop: 8, color: MUTED }}>The patient is told which building to go to.</div></Phone>)
  }
}
