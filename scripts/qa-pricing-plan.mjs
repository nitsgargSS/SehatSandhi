#!/usr/bin/env node
// qa-pricing-plan — the printable test sheet for the 2026-12 pricing release (NEW functionality only):
// packages, free month, plan tab, labs, pharmacy counter. The shared QA password is read from
// .env.supabase and written into the sheet, so the sheet goes OUTSIDE the repo.
//
//   node scripts/qa-pricing-plan.mjs [out.html]      (default: ~/Desktop/Sehatsandhi-Pricing-Test-Plan.html)
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import dotenv from 'dotenv'
dotenv.config({ path: '.env.supabase', quiet: true })
const PW = process.env.QA_PASSWORD
if (!PW) throw new Error('QA_PASSWORD missing — run scripts/seed-staging-qa.mjs first')
const out = process.argv[2] || `${homedir()}/Desktop/Sehatsandhi-Pricing-Test-Plan.html`
const SITE = 'https://sehat-sandhi-staging.vercel.app'
const css = readFileSync('docs/qa/staging-test-plan.template.html', 'utf8').match(/<style>[\s\S]*?<\/style>/)[0]
const DATE = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
const e = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
const c = s => `<code>${e(s)}</code>`
let n = 0
const test = (id, name, who, steps, expected) => `<div class="test"><header><span class="id">${id}</span><span class="name">${name}</span><span class="who">${who}</span></header>
<ol>${steps.map(s => `<li>${s}</li>`).join('')}</ol>
<p class="expect"><b>Expected:</b> ${expected}</p>
<div class="result"><span><span class="cb"></span>Pass</span><span><span class="cb"></span>Fail</span><span class="line"></span></div></div>`
const sec = (t, intro = '') => `<h2>${t}</h2>${intro}`

const LOGIN = [
  ['Clinic package', 'QA Package Clinic', 'qa-pkg-clinic@sehatsandhi.test', '90002 00001', 'Clinic ₹2,000, OPD only'],
  ['Clinic Plus package', 'QA Package Clinic Plus', 'qa-pkg-plus@sehatsandhi.test', '90002 00002', 'Clinic Plus ₹3,500: IPD, pharmacy, pathology on'],
  ['Hospital package', 'QA Package Hospital', 'qa-pkg-hospital@sehatsandhi.test', '90002 00003', 'Hospital ₹10,000'],
  ['Patient Connect only', 'QA Patient Connect Only', 'qa-pkg-connect@sehatsandhi.test', '90002 00004', 'No clinic software, ₹1,500'],
  ['Free-month request', 'QA Free Month Clinic', 'qa-freemonth@sehatsandhi.test', '90002 00005', 'Waiting for the admin to approve (test C2)'],
  ['Pathology lab', 'QA City Path Lab', 'qa-pathlab@sehatsandhi.test', '90001 00001', 'Lab ₹1,500, no OPD, no patients yet'],
  ['Diagnostic centre', 'QA Scan & Diagnostic Centre', 'qa-diagnostic@sehatsandhi.test', '90001 00002', 'Lab ₹3,000, no OPD'],
  ['Medical store', 'QA Medical Store', 'qa-pharmacy@sehatsandhi.test', '90001 00003', 'Pharmacy ₹1,500; Dolo 650 has two batches at different prices'],
  ['Admin', 'Sehatsandhi admin', 'qa-admin@sehatsandhi.test', '—', `Sign in at ${SITE}/ng-ctrl-2026`],
  ['Old price list', 'Sehatsandhi Training Hospital', 'phone 90000 00077', '90000 00077', 'Existing business: must stay on the OLD plans (test H1)'],
]

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sehatsandhi — Pricing release test plan</title>${css}</head><body>
<div class="wrap">
<span class="label">Sehatsandhi · staging</span>
<h1>Test plan — new pricing, free month, labs, pharmacy counter</h1>
<p class="sub">Version ${DATE}. Covers only what is NEW in this release. Everything runs on the <b>staging</b> website with test data; nothing is real: no real patient, no real money.</p>

<div class="box">
  <p><b>Website:</b> ${c(SITE)} (purple "STAGING" banner at the top). <b>Admin:</b> ${c(SITE + '/ng-ctrl-2026')}</p>
  <p><b>Shared password</b> for every email login below: <span class="pw">${e(PW)}</span> &nbsp;(Capital letter O, not zero, where you see it: copy and paste.)</p>
  <p><b>How to sign in:</b> ${c(SITE + '/business/login')} → press <b>Password</b> → email + shared password. Use the email, not the phone, for the QA businesses below.</p>
  <p><b>Phone numbers:</b> any number starting <code>9000</code> is a test number: no real WhatsApp is sent and the 6-digit code appears <b>on screen</b>.</p>
  <p><b>New sign-ups (section B):</b> use a made-up mobile starting <code>90003 1</code> (for example <code>90003 10001</code>, then <code>90003 10002</code> …) and your OWN email with a plus tag (<code>yourname+pkg1@gmail.com</code>, then <code>+pkg2</code> …): the sign-up emails a code to that inbox. The purple <b>Autofill test data</b> button fills the form; then change the mobile and email as above.</p>
  <p><b>Payments:</b> Razorpay is in <b>test mode</b>. In the payment window use <b>Netbanking</b> → any bank → press <b>Success</b> on the test page (UPI shows only a QR here: do not scan it). Or card <code>4111 1111 1111 1111</code>, any future date, any CVV, any OTP. No real money moves.</p>
</div>

<h2 class="keep">How to work through this plan</h2>
<ol>
  <li>Use a laptop with <b>Chrome</b>. Use a separate Chrome profile or an Incognito window for each login you keep open at the same time (for example owner in one window, admin in another).</li>
  <li>Some tests change what later tests see (a paid add-on stays on). The order below is the safe order. Each business can be tested once for a paid change; for a second go, register a new one (section B).</li>
  <li>For every test: follow the steps, compare with <b>Expected</b>, tick Pass or Fail, and write what you saw if it failed. Take a screenshot of every failure.</li>
  <li>GST is 18% and is added on top of the prices shown. The numbers below give both: price + GST = amount in the payment window.</li>
</ol>
<div class="note"><b>Not part of this test:</b> real WhatsApp delivery, the Android app, EMI, the Care Partner Program, and the international patients portal. They are not in this release.</div>

<h2>Logins and demo businesses</h2>
<div class="tablewrap"><table><thead><tr><th>Who</th><th>Business</th><th>Email login</th><th>Phone</th><th>Notes</th></tr></thead><tbody>
${LOGIN.map(r => `<tr><td>${e(r[0])}</td><td>${e(r[1])}</td><td>${c(r[2])}</td><td class="mono">${e(r[3])}</td><td>${e(r[4])}</td></tr>`).join('')}
</tbody></table></div>

${sec('A · Public pricing page', '<p>No login. Open the page in a normal window.</p>')}
${test('A1', 'The three packages', 'No login', [`Open ${c(SITE + '/business')} and scroll to the prices.`],
  'Heading <b>"Three simple packages"</b>. <b>Clinic ₹2,000</b> (up to 2 doctors · 3 staff logins), <b>Clinic Plus ₹3,500</b> (up to 4 doctors · 12 staff logins · 10 beds), <b>Hospital ₹10,000</b> (up to 15 doctors · 40 staff logins · 50 beds). A line saying each extra doctor ₹500/month, each bed beyond the package ₹100/month, 5 more staff logins ₹250/month. No "Polyclinic" or "Multi-speciality".')}
${test('A2', 'Extras', 'No login', ['Scroll to "Add only what you need".'],
  'Three cards: <b>Patient Connect + ₹1,500</b>, <b>Diagnostics + ₹1,500</b> (with Clinic Plus or Hospital), <b>Pharmacy + ₹1,000</b> (for a Clinic package; included in the others).')}
${test('A3', 'Labs and pharmacies', 'No login', ['Scroll to "Labs and pharmacies".'],
  '<b>Pathology Lab ₹1,500</b> (5 staff logins), <b>Diagnostic Centre ₹3,000</b> (8 staff logins), <b>Pharmacy ₹1,500</b> (5 staff logins). Nothing about OPD for labs.')}
${test('A4', 'Terms line', 'No login', ['Read the sentence under the prices.'],
  'It says the first month is free, then monthly or yearly, and that yearly is <b>12 months for the price of 9 with the free month counted inside the year</b>. No 6-month option anywhere. Prices are shown before GST.')}
${test('A5', 'Website and WhatsApp section', 'No login', ['Scroll to "Marketing — with or without the software".'],
  'Two cards: a free page (₹0) and <b>one</b> green card <b>Patient Connect ₹1,500/month</b> (your own WhatsApp number and your own website). No separate WhatsApp Pro ₹1,000 and website ₹1,000 cards.')}

${sec('B · Register a new business on the new price list', `<p>Needs your own inbox for the email code. Stop before paying unless a test says pay. Use mobiles ${c('90003 10001')}, ${c('90003 10002')} … and emails ${c('yourname+pkg1@gmail.com')}, ${c('+pkg2')} … so each registration is new.</p>`)}
${test('B1', 'Package screen for a clinic', 'New business', [
  `Open ${c(SITE + '/business/register')}. Choose <b>Clinic</b> → Continue.`, 'Press <b>Autofill test data</b>; change the mobile to <code>90003 10001</code> and the email to your plus-tag email. Press <b>Verify email</b>, type the code from your inbox. Choose a category and a PIN (135001). Continue to step 3 (<b>Review &amp; pay</b>).'],
  'A section <b>"Choose your package"</b> with four cards: <b>Clinic ₹2,000/month</b> (selected), <b>Clinic Plus ₹3,500/month</b>, <b>Hospital ₹10,000/month</b>, <b>Patient Connect only ₹1,500/month</b>. A line saying WhatsApp on the Sehatsandhi number is included (200 free messages a month) and the extra doctor price. <b>No WhatsApp tick-box and no "WhatsApp Basic / Pro" choice.</b>')}
${test('B2', 'Terms and totals', 'New business', ['Same screen as B1, Clinic selected. Look at "How long would you like to pay for?".'],
  'Only <b>Monthly</b> and <b>Yearly</b> (no 6 months). Monthly ₹2,000. Yearly <b>₹18,000</b> and a note that it <b>includes your free first month</b>. In the review lines GST 18% is added: monthly ₹2,000 + ₹360 = <b>₹2,360</b>; yearly ₹18,000 + ₹3,240 = <b>₹21,240</b>.')}
${test('B3', 'Switching package changes the extras and the price', 'New business', [
  'Click <b>Clinic Plus</b>.', 'Look at the extras, then click <b>Clinic</b> again.'],
  'Clinic Plus: price <b>₹3,500</b> (+GST ₹630 = ₹4,130); extras shown: <b>Diagnostics + ₹1,500</b> and <b>Patient Connect + ₹1,500</b> (no Pharmacy: it is included). Back on Clinic: extras are <b>Pharmacy + ₹1,000</b> and <b>Patient Connect + ₹1,500</b> (no Diagnostics).')}
${test('B4', 'Extras add to the total', 'New business', [
  'On Clinic tick <b>Pharmacy</b>.', 'Switch to Clinic Plus: Pharmacy must disappear. Tick <b>Diagnostics</b>, then also <b>Patient Connect</b>.'],
  'Clinic + Pharmacy = <b>₹3,000</b> (₹3,540 with GST). Clinic Plus + Diagnostics = <b>₹5,000</b> (₹5,900). Clinic Plus + Diagnostics + Patient Connect = <b>₹6,500</b> (₹7,670) <b>and a box appears asking for the number for your own WhatsApp</b>. The yearly price is always 9 × the monthly price. No bundle discount anywhere.')}
${test('B5', 'Hospital', 'New business', [`Start another registration with <b>Hospital</b> (mobile ${c('90003 10002')}, email ${c('+pkg2')}) and reach step 3.`],
  '<b>Hospital ₹10,000</b> is already selected; yearly <b>₹90,000</b> (GST ₹16,200 → ₹106,200); extras: Diagnostics and Patient Connect.')}
${test('B6', 'Patient Connect only', 'New business', [`In B1/B5 step 3 click <b>Patient Connect only</b>.`],
  'Price <b>₹1,500/month</b> (₹1,770 with GST), no extras list, and the own-WhatsApp-number box is shown. Review row says <b>"Patient Connect"</b>, not "Marketing".')}
${test('B7', 'Lab and pharmacy sign-up', 'New business', [`Register a <b>Diagnostic Lab</b> (mobile ${c('90003 10003')}) choosing category <b>Pathology</b>; then another with <b>Diagnostic centre with pathology</b>; then a <b>Pharmacy / Medical Store</b>. Look at the price on step 3.`],
  'Pathology <b>₹1,500</b>; diagnostic centre with pathology <b>₹3,000</b>; pharmacy <b>₹1,500</b>. No package cards for these three.')}
${test('B8', 'Pay for a Clinic (test mode)', 'New business', [
  `Start a Clinic registration (mobile ${c('90003 10004')}, email ${c('+pkg4')}), choose <b>Clinic</b>, <b>Monthly</b>. The free-month box may show: ignore it and press the pay button instead (see C1 for the free month). Pay with Netbanking → Success.`],
  'Payment succeeds; dashboard opens with the listing <b>active</b>. A GST invoice is under <b>Bills</b>. On the <b>Today</b> tab a plan card shows <b>Paid ✓</b>, and WhatsApp shows <b>Basic — active</b> (no separate WhatsApp fee was charged). On the <b>Plan</b> tab: "Your plan — Clinic · ₹2,000/month + GST".')}
${test('B9', 'Failed payment', 'New business', ['Start another registration and in the payment window choose the option that fails (or close the window).'],
  'A clear message that the payment did not go through; you can try again; nothing is activated.')}

${sec('C · The free first month', '<p>The offer is switched <b>on</b> on staging. The sign-up shows "Start free month" instead of asking for payment first.</p>')}
${test('C1', 'Ask for the free month', 'New business', [
  `Register a Clinic (mobile ${c('90003 10005')}, email ${c('+pkg5')}) up to step 3.`, 'Look for the box <b>"Your first month is free"</b> and press <b>Start free month</b>.'],
  'A message that the team will check your details and approve your 30 free days, nothing charged now. The box says WhatsApp messaging and the social/website extra are not part of the free month.')}
${test('C2', 'Admin approves it', 'Admin', [
  `Sign in as the admin at ${c(SITE + '/ng-ctrl-2026')}.`, 'Open the <b>Pending</b> tab. At the top is the <b>Free first month</b> card. Find <b>QA Free Month Clinic</b> (and the request from C1) waiting. Press <b>Approve</b> on QA Free Month Clinic.'],
  'The request moves to <b>active for 30 days</b>, with an end date 30 days from today. No payment row is created.')}
${test('C3', 'Owner sees the free month', 'qa-freemonth@sehatsandhi.test', ['Sign in as the owner of QA Free Month Clinic (after C2). Look at the top of the dashboard and the <b>Today</b> tab.', 'Open the <b>WhatsApp</b> tab.'],
  'A green bar <b>"Free month: 30 days left"</b>. On Today a plan card: free month until the date, <b>not paid yet</b>; WhatsApp <b>"Locked in the free month"</b> with an Activate button. The WhatsApp tab asks to <b>activate your full plan</b> (with payment below), not a cheap WhatsApp-only price.')}
${test('C4', 'Pay monthly during the free month', 'qa-freemonth@sehatsandhi.test', ['Plan tab or the pay panel: leave <b>Monthly</b>. Look at the total line, then pay (test mode).'],
  'The line reads <b>"Due now (plan from &lt;the day the free month ends&gt;)"</b> and the text says you lose no free days. Clinic monthly ₹2,000 + GST ₹360 = <b>₹2,360</b>. After payment: <b>Paid ✓ — starts after your free days</b>; WhatsApp now works at once; the paid month runs from the end of the free month.')}
${test('C5', 'Pay yearly during the free month', 'New business from C1, after the admin approves it', [
  'Approve the request from C1 in the admin (same as C2). Sign in as that owner and open the pay panel; choose <b>Yearly</b>. Pay (test mode).'],
  'The line reads <b>"Due now (your year runs to &lt;date&gt;)"</b> where the date is <b>12 months after the day the free month started</b> (not 13). Clinic yearly ₹18,000 + GST ₹3,240 = <b>₹21,240</b>. After payment the plan end date equals that date.')}
${test('C6', 'Nothing is bought alone during the free month', 'A business in its free month, not yet paid', ['Open the <b>Plan</b> tab and try to add an extra (for example Patient Connect or Pharmacy).'],
  'Refused with a message that you are in your free month and must pay the full plan first.')}

${sec('D · The owner’s Plan tab on the new price list', '<p>Use the ready-made businesses. A paid change can be done once per business.</p>')}
${test('D1', 'Clinic package', 'qa-pkg-clinic@sehatsandhi.test', ['Sign in. Open the <b>Plan</b> tab.'],
  'Heading <b>"Your plan — Clinic · ₹2,000/month + GST"</b>. Line with doctors (2 included) and staff logins (3 included). Extras listed: <b>Pharmacy ₹1,000/month</b> and <b>Patient Connect ₹1,500/month</b>, each with an <b>Add</b> button (no Diagnostics). A section <b>"Need more? Move up"</b> offering <b>Clinic Plus ₹3,500</b> and <b>Hospital ₹10,000</b>.')}
${test('D2', 'Add an extra mid-term', 'qa-pkg-clinic@sehatsandhi.test', ['Press <b>Add</b> next to Pharmacy. Read the offer, then pay (test mode).'],
  'The offer says the plan goes up by <b>₹1,000/month</b>, the amount to pay for the days left with GST, and that it then renews with the plan. After payment Pharmacy shows <b>On</b>, a Pharmacy tab appears, the header reads <b>₹3,000/month</b>.')}
${test('D3', 'Move up to Clinic Plus', 'qa-pkg-clinic@sehatsandhi.test', ['Press <b>Move up</b> next to Clinic Plus. Read the offer, pay (test mode).'],
  'The offer says the plan goes up by the <b>difference</b> (₹500/month after D2, ₹1,500 if D2 was skipped). After payment the header reads <b>"Clinic Plus · ₹3,500/month"</b>; IPD, Pharmacy and a lab tab are now available; Pharmacy no longer appears as a paid extra.')}
${test('D4', 'Clinic Plus package', 'qa-pkg-plus@sehatsandhi.test', ['Sign in. Open the <b>Plan</b> tab.'],
  '<b>"Your plan — Clinic Plus · ₹3,500/month"</b>; 4 doctors included; beds shown as x of 10; staff logins x of 12. Extras: <b>Diagnostics ₹1,500</b> and <b>Patient Connect ₹1,500</b> (no Pharmacy). Move up offers only <b>Hospital ₹10,000</b>.')}
${test('D5', 'Hospital package', 'qa-pkg-hospital@sehatsandhi.test', ['Sign in. Open the <b>Plan</b> tab.'],
  '<b>"Your plan — Hospital · ₹10,000/month"</b>; 15 doctors included; beds x of 50; staff logins x of 40. Extras: Diagnostics and Patient Connect. <b>No "Move up" section.</b>')}
${test('D6', 'Patient Connect on its own', 'qa-pkg-connect@sehatsandhi.test', ['Sign in. Open the <b>Plan</b> tab.'],
  '<b>"Your plan — Patient Connect · ₹1,500/month"</b>. A card to add the <b>Clinic software</b> (Clinic package). No OPD tabs yet.')}

${sec('E · Pharmacy counter: the total is the bill', '<p>Bug fixed: the counter used to show a higher estimate than the bill, so split payments were refused.</p>')}
${test('E1', 'Exact total with two batches', 'qa-pharmacy@sehatsandhi.test', [
  'Open the pharmacy counter (new bill). Choose <b>Walk-in</b> customer, name "QA Walk-in", a 10-digit phone starting 9000.', 'Add <b>Dolo 650</b>, quantity <b>25</b> tablets. Look at the amount to pay.'],
  'It reads <b>"₹50.00 to pay"</b> with <b>no "About"</b>. (25 tablets come from the older batch at ₹2.00 each. The main batch is ₹2.24, so an estimate would have said ₹56.00.)')}
${test('E2', 'Split payment saves', 'qa-pharmacy@sehatsandhi.test', ['In E1 keep the bill. Change the payment into two lines: <b>UPI ₹30</b> and <b>Cash ₹20</b>. Save/print the bill.'],
  'The bill is <b>created</b> (no error). It shows <b>₹50.00</b> and two payments (UPI 30, cash 20). Dues: none.')}
${test('E3', 'Quantity across both batches', 'qa-pharmacy@sehatsandhi.test', ['New bill: <b>Dolo 650</b>, quantity <b>80</b> tablets.'],
  '<b>"₹161.00 to pay"</b> (75 tablets at ₹2.00 + 5 at ₹2.24, rounded). Pay ₹161 in one payment: saved.')}
${test('E4', 'With a discount', 'qa-pharmacy@sehatsandhi.test', ['New bill: <b>Dolo 650</b> × 25, discount <b>10%</b>, reason "QA".'],
  '<b>"₹45.00 to pay"</b>; a payment of ₹45 saves.')}

${sec('F · Labs: no OPD, prescription, referring doctor, visits', '<p>Use the pathology lab login. The lab has no patients yet: register them as part of F2.</p>')}
${test('F1', 'A lab has no OPD', 'qa-pathlab@sehatsandhi.test', ['Sign in. Look at the tabs. Then sign in as <b>qa-diagnostic@sehatsandhi.test</b> and look again.'],
  'No OPD queue, appointment tokens or consultation tabs on either lab. The <b>Lab</b> tab and the <b>Patients</b> tab are there, and the Patients tab <b>opens</b> (a search box and a Register button), it is not blank.')}
${test('F2', 'Order with a prescription and a referring doctor', 'qa-pathlab@sehatsandhi.test', [
  'Lab → <b>New order</b>. Register the patient: name "QA Lab Patient 1", mobile <code>90003 10101</code>, age 40.', 'Choose one test (for example CBC). In <b>Referred by (doctor)</b> type "Dr QA Referrer".', 'Two small boxes appear: doctor\'s WhatsApp number <code>98765 43210</code> and email <code>doc@example.com</code>. Tick <b>"The patient agrees…shared with the referring doctor"</b>.', 'Attach a photo or PDF as the <b>Doctor\'s prescription</b>. Create the order.'],
  'The order is created and its page shows <b>Prescription: Open 1</b> (the file opens), and a line <b>"Referring doctor: Dr QA Referrer · 9876543210 · doc@example.com"</b> with "The patient agreed. You can share the report with the doctor once it is signed."')}
${test('F3', 'Share the signed report with the doctor', 'qa-pathlab@sehatsandhi.test', [
  'Open the order from F2: mark <b>sample collected</b>, enter a result for the test, then <b>Approve &amp; send report</b>.', 'Look at the doctor line.', 'Press <b>Copy link</b>; paste it into a private window.'],
  'The doctor line now offers <b>WhatsApp · Email · Copy link</b>. After pressing one, <b>"Last shared &lt;time&gt;"</b> appears. The copied link opens the signed report without signing in. (WhatsApp/Email open your own app with a ready message; nothing is sent by Sehatsandhi.)')}
${test('F4', 'No agreement, no sharing', 'qa-pathlab@sehatsandhi.test', ['Make another order for the same patient with "Referred by" and a doctor number, but <b>leave the agreement unticked</b>.'],
  'The order says <b>"The patient has not agreed to this report being shared with the doctor"</b> and shows no share buttons.')}
${test('F5', 'A second order counts as a visit', 'qa-pathlab@sehatsandhi.test', ['Open <b>Patients</b> and search "QA Lab Patient".'],
  'After F2 and F4 the patient\'s row shows <b>"2 visits"</b> and "last" today (each order at a lab counts as one visit).')}
${test('F6', 'Returning customers and Not seen for 6 months', 'qa-pathlab@sehatsandhi.test', ['On <b>Patients</b> press <b>Returning customers</b>. Then press <b>Not seen for 6 months</b>.'],
  'Returning shows "QA Lab Patient 1" (2+ visits) with a count in the button. Not seen for 6 months shows <b>"Nobody has gone more than six months without a visit"</b>. Pressing a button again, or typing a search, goes back to the normal list. These two buttons appear on labs only, not on clinics.')}
${test('F7', 'A clinic does not get the lab buttons', 'qa-pkg-plus@sehatsandhi.test', ['Open the <b>Patients</b> tab.'], 'No "Returning customers / Not seen for 6 months" buttons.')}

${sec('G · Admin: change a price', '<p>Staging only. Put every value back afterwards.</p>')}
${test('G1', 'Packages & extras card', 'Admin', ['Open the <b>Billing</b> tab and scroll to the plans card. Find <b>"Packages &amp; extras (the simple price list)"</b>.'],
  'A table of Clinic / Clinic Plus / Hospital with doctors, staff, beds, ₹/month and ₹ per extra doctor; a second table of the extras (Patient Connect, Diagnostics, Pharmacy) with ₹/month and logins. The old plans table does not list the three new packages.')}
${test('G2', 'A price change shows at once', 'Admin', ['Change <b>Clinic Plus</b> to ₹3,600 → <b>Save prices</b>. Open the public pricing page and a new registration step 3.', 'Change it back to ₹3,500 and save.'],
  'The public page and the registration show <b>₹3,600</b> while it is changed, and ₹3,500 again afterwards.')}

${sec('H · Existing businesses stay on the old plans')}
${test('H1', 'An old customer is untouched', 'Phone 90000 00077', [`Sign in at ${c(SITE + '/business/login')} with phone <code>90000 00077</code> (the code is shown on screen). Open the <b>Plan</b> tab.`],
  'The old style: "Your plan — Multi-speciality · ₹…/month" with its add-ons. <b>No "Move up"</b>, no packages. Its price is the same as before the release.')}

<h2 class="keep">Bug report template and sign-off</h2>
<div class="box"><p><b>Test number</b> (for example F3) · <b>Login used</b> · <b>What you did</b> · <b>What you expected</b> · <b>What happened</b> · <b>Screenshot</b> · <b>Time</b>. One problem per report.</p>
<p>Tester name: <span class="line" style="display:inline-block;min-width:260px"></span> &nbsp; Date: <span class="line" style="display:inline-block;min-width:140px"></span> &nbsp; Passed ____ / Failed ____</p></div>
<footer>Sehatsandhi pricing release · staging test plan · ${DATE}</footer>
</div></body></html>`
writeFileSync(out, html)
console.log('written', out, '·', (html.match(/class="test"/g) ?? []).length, 'tests')
