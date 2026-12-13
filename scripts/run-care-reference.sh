#!/bin/zsh
# Runs ABDM's "Reference environment" (CARE with the ABDM plugin and demo data) locally, as the
# sbxai portal (Reference page) describes. Asks for the sandbox client id and secret; the secret is
# typed hidden and never written to a file or to your shell history.
#   Run in your OWN Terminal (not through Claude):   bash scripts/run-care-reference.sh
# Needs Docker Desktop running. First run builds for about 10 minutes. Stop with:
#   docker compose -p care-reference down
set -e
if ! docker info >/dev/null 2>&1; then echo "Docker is not running. Open Docker Desktop, wait for it to start, then run this again."; exit 1; fi
if lsof -nP -iTCP:4400 -sTCP:LISTEN >/dev/null 2>&1; then echo "Port 4400 is already in use. Stop whatever uses it, then run this again."; exit 1; fi
echo "Callback reminder: CARE may replace the callback address in the sbxai portal."
echo "Ours is https://xmsycnlztqmyvtcyxkmg.supabase.co/functions/v1/abdm-gateway : check it after this run."
echo
read "ABDM_CLIENT_ID?Sandbox client id (shown on the portal Reference page): "
read -s "ABDM_CLIENT_SECRET?Sandbox client secret (hidden): "; echo
export ABDM_CLIENT_ID ABDM_CLIENT_SECRET
docker compose -f 'https://github.com/ohcnetwork/care_create.git#reference:reference/compose.yaml' up --build --wait --yes && open http://localhost:4400
unset ABDM_CLIENT_SECRET
echo "CARE is at http://localhost:4400  (sign in: admin / admin)"
