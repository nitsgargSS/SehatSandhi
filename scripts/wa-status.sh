#!/usr/bin/env bash
# Where Sehatsandhi stands with Meta, in one read: every message template in
# each of our messaging accounts with its review status and category, and each
# number's display-name review, quality and messaging limit. Reads only;
# changes nothing. Prints no secret. Run it in your own Terminal (hidden input).
#
#   bash scripts/wa-status.sh                 our accounts
#   bash scripts/wa-status.sh <account id>…   also these (e.g. a clinic's own number's account)
set -euo pipefail

GRAPH="https://graph.facebook.com/v25.0"
ACCOUNTS=(
  "1461510652560252:MAIN (+91 70153 99355)"
  "1953329202322425:CLINICS (+91 79886 20804)"
  "3997937100511018:Sehatsandhi (old, holds 70153 99355)"
  "28511562831799665:Sehatsandhi Direct"
)
for a in "$@"; do ACCOUNTS+=("$a:extra"); done

echo "Paste each value and press Enter. Nothing you paste is shown."
read -r -s -p "1/2  Meta system user token (starts with EAA): " TOKEN; echo
read -r -s -p "2/2  Meta app secret: " SECRET; echo
TOKEN="$(printf '%s' "$TOKEN" | tr -d ' \r\n\t')"; SECRET="$(printf '%s' "$SECRET" | tr -d ' \r\n\t')"
PROOF="$(printf '%s' "$TOKEN" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $NF}')"
get() { curl -s -m 30 -G "$GRAPH/$1" --data-urlencode "access_token=$TOKEN" --data-urlencode "appsecret_proof=$PROOF" "${@:2}"; }

for entry in "${ACCOUNTS[@]}"; do
  id="${entry%%:*}"; label="${entry#*:}"
  echo; echo "══ $label — account $id ══"
  get "$id/phone_numbers" --data-urlencode "fields=display_phone_number,verified_name,name_status,quality_rating,messaging_limit_tier,status" | python3 -c "
import sys, json
d = json.load(sys.stdin)
if 'error' in d: print('  numbers: cannot read —', d['error'].get('message')); sys.exit()
for n in d.get('data', []):
    print(f\"  number {n.get('display_phone_number')}  name '{n.get('verified_name')}' {n.get('name_status','')}  quality {n.get('quality_rating','-')}  limit {n.get('messaging_limit_tier','-')}  {n.get('status','')}\")
if not d.get('data'): print('  no numbers')"
  get "$id/message_templates" --data-urlencode "fields=name,language,status,category,rejected_reason" --data-urlencode "limit=200" | python3 -c "
import sys, json
d = json.load(sys.stdin)
if 'error' in d: print('  templates: cannot read —', d['error'].get('message')); sys.exit()
rows = sorted(d.get('data', []), key=lambda t: (t['status'] != 'APPROVED', t['name']))
for t in rows:
    why = '' if t.get('rejected_reason') in (None, 'NONE') else '  reason: ' + t['rejected_reason']
    print(f\"  {t['status']:<9} {t['category']:<14} {t['name']} ({t['language']}){why}\")
if not rows: print('  no templates')
from collections import Counter
c = Counter(t['status'] for t in rows)
if rows: print('  — ' + ', '.join(f'{k} {v}' for k, v in c.items()))"
done
echo
echo "App Review and Access verification have no read API for this token: check"
echo "developers.facebook.com → Sehatsandhi Bot → App Review → Requests, and"
echo "business.facebook.com → Settings → Security Centre / Business info."
