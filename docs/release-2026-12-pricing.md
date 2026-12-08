# Release 2026-12 — simple pricing, free month, lab changes, pharmacy total

Prepared 8 Dec 2026. Branch `release-pricing-2026-12` (15 commits on top of `main` 2d18bd1, fast-forwardable).
It is `staging` minus the unreleased EMI and Care Partner code (verified: the only differences from staging in
the touched files are those features). Builds clean (`tsc`, `vite build`).

## What it contains
- Free first month (0345, 0346) and the free month counted inside the yearly price (0349)
- Simple pricing: Clinic / Clinic Plus / Hospital + extras, labs and pharmacy store prices (0348, 0350, 0351)
- Labs: no OPD (0353), prescription + referring doctor share (0354), orders count as visits (0355), returning / lapsed lists (0356)
- 0342 lab_order_detail runs as the caller; bill footer without insurance; wa-connect no longer creates follow_up_reminder; razorpay-webhook ignores AImazing payments
- Already on prod: 0347 and 0352 (pharmacy totals)

## NOT in it (held on purpose)
EMI (0326-0330, 0344), Care Partner Program (0331-0343 except 0342), 0325 international quotes, and 0082/0085/0101.

## Steps (in this order)
1. Dry run — applies the 11 migrations to prod inside a transaction and ROLLS BACK:
   `node scripts/release-dry-run.mjs prod`
2. Apply the migrations to prod (stops at the first failure):
   `for v in 0342_lab_order_detail_runs_as_caller 0345_free_first_month 0346_free_month_paid_at_once 0348_packages_pricing 0349_free_month_inside_yearly 0350_package_saved_at_payment 0351_package_guard_and_trial_package 0353_labs_have_no_opd 0354_lab_prescription_and_referrer 0355_lab_orders_count_as_visits 0356_lab_patient_segments; do node scripts/apply-one.mjs $v prod || break; done`
3. Deploy the 8 functions to prod (ref tbmlhawtnrvvnemcljma). Keep each function's current JWT setting:
   no-verify: compute-price, razorpay-order, razorpay-webhook, email-send; verify (no flag): plan-addon-order, whatsapp-addon-order, billing-notify, wa-connect.
4. Push the release branch to `main` (Vercel builds production, about 2 minutes).
5. Checks (below).
6. Later, when ready: switch the free-month offer on (Admin → Free first month), after Meta approves plan_trial_ending / plan_trial_ended. Leave BILLING_NOTIFY_MODE unset until the queued notices have been looked at.

Between steps 2 and 4 (a few minutes) the live checkout prices new signups by the new price list while the old page still shows the old one. Do steps 2-4 together.

## Kill switch
Admin → Plans → "Switch off" (plan_settings.tiered_live = false) puts everybody back on the old single price.
New data is additive; the old quote is kept as sehat_plan_quote_legacy and every existing business is marked legacy.

## Checks
- /business shows Clinic ₹2,000, Clinic Plus ₹3,500, Hospital ₹10,000, extras, labs.
- Signup (business/register): package cards, extras, yearly row says it includes the free month.
- SN Eye (existing) still shows its old plan and price on its Plan tab.
- Pharmacy counter total matches the bill; a lab's order form has the prescription and doctor fields.
- Admin → Plans has the "Packages & extras" section.
