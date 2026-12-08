#!/usr/bin/env bash
# release-go — steps 2 and 3 of the 2026-12 release, in order, stopping at the first problem:
#   1. apply the 11 migrations to PROD
#   2. deploy the 8 functions to PROD, built from the RELEASE branch (not from staging)
# It does NOT push to main: that is the next, separate step.
#
#   bash scripts/release-go.sh
set -euo pipefail
cd "$(dirname "$0")/.."
REF=tbmlhawtnrvvnemcljma
REL=release-pricing-2026-12
WT="$(cd .. && pwd)/sehatsandhi-release-worktree"

git rev-parse --verify -q "$REL" >/dev/null || { echo "Branch $REL not found here."; exit 1; }
echo "Branch $REL = $(git rev-parse --short "$REL")"

echo; echo "── 1/2  Migrations on PROD ──"
for v in 0342_lab_order_detail_runs_as_caller 0345_free_first_month 0346_free_month_paid_at_once 0348_packages_pricing \
         0349_free_month_inside_yearly 0350_package_saved_at_payment 0351_package_guard_and_trial_package 0353_labs_have_no_opd \
         0354_lab_prescription_and_referrer 0355_lab_orders_count_as_visits 0356_lab_patient_segments; do
  node scripts/apply-one.mjs "$v" prod
done

echo; echo "── 2/2  Functions on PROD, from $REL ──"
set -a; . ./.env.supabase; set +a
rm -rf "$WT"; git worktree prune
git worktree add -f "$WT" "$REL" >/dev/null
trap 'cd "$OLDPWD" 2>/dev/null || true; git worktree remove --force "$WT" 2>/dev/null || true' EXIT
cd "$WT"
deploy() {   # deploy <function> [extra flags]; stops the whole script if it does not report "Deployed"
  local f="$1"; shift
  local out
  if ! out="$(npx -y supabase@latest functions deploy "$f" "$@" --project-ref "$REF" --use-api --yes 2>&1)" || ! grep -q "Deployed" <<<"$out"; then
    echo "$out" | tail -15; echo "FAILED to deploy $f — stopping."; exit 1
  fi
  echo "deployed $f"
}
for f in compute-price razorpay-order razorpay-webhook email-send; do deploy "$f" --no-verify-jwt; done
for f in plan-addon-order whatsapp-addon-order billing-notify wa-connect; do deploy "$f"; done
echo; echo "Done: migrations applied and 8 functions deployed. Next: tell Claude to push the release to main."
