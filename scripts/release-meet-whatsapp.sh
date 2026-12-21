#!/usr/bin/env bash
# release-meet-whatsapp — the doctors' meet on WhatsApp (0378, 0379), to PROD, in order, stopping at the first problem:
#   1. apply 0378 + 0379 to PROD (prod already has everything up to 0377)
#   2. deploy whatsapp-inbound and wa-inbox-reply to PROD, built from the RELEASE branch (main + this one change), not from staging
# It does NOT push to main: that is the next, separate step (git push origin release-meet-whatsapp:main).
#
#   bash scripts/release-meet-whatsapp.sh
set -euo pipefail
cd "$(dirname "$0")/.."
REF=tbmlhawtnrvvnemcljma
REL=release-meet-whatsapp
WT="$(cd .. && pwd)/sehatsandhi-release-worktree"

git rev-parse --verify -q "$REL" >/dev/null || { echo "Branch $REL not found here."; exit 1; }
echo "Branch $REL = $(git rev-parse --short "$REL")"

echo; echo "── 1/2  Migrations on PROD ──"
for v in 0378_event_whatsapp_rsvp 0379_wa_inbox; do node scripts/apply-one.mjs "$v" prod; done

echo; echo "── 2/2  whatsapp-inbound and wa-inbox-reply on PROD, from $REL ──"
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
deploy whatsapp-inbound --no-verify-jwt      # the webhook: Meta calls it with no login
deploy wa-inbox-reply                        # an admin's reply from the dashboard: JWT checked
echo; echo "Done. Next: tell Claude to push the release to main (adds the admin WhatsApp inbox tab), then test on 70153 99355."
