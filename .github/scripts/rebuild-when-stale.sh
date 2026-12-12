#!/usr/bin/env bash
# Has CocoScout changed since the live site was last built? If so, rebuild.
#
# CocoScout tells the site to rebuild through a webhook whenever a show
# changes or is canceled. This is the backup for a webhook that never came
# (Tim, 2026-12-10: a canceled Magic Toybox stayed on the site because no
# rebuild followed). It compares the fingerprint of CocoScout's list of shows
# as it is now with the one the live site was built from
# (/cocoscout-sync.json, "list"; see lib/cocoscout.js). When they differ it
# starts a Vercel build through the deploy hook in VERCEL_DEPLOY_HOOK_URL.
#
# Exits 0 when there is nothing to do or the rebuild was started, and 1 when
# the site is stale and no rebuild could be started, so GitHub emails about it.
set -euo pipefail

SITE="${SITE_URL:-https://www.starsandgarterstheater.com}"
LIST="${COCOSCOUT_LIST_URL:-https://cocoscout.com/tickets/embed/starsandgarters.json}"

list="$(mktemp)"
if ! curl -fsS --max-time 30 --retry 2 -A "site-build" "$LIST" -o "$list"; then
    echo "CocoScout's list couldn't be read. Nothing to compare; a build would stop anyway."
    exit 0
fi
# A page that isn't the list (an error page, a login) is not a change.
if ! python3 -c 'import json,sys; assert isinstance(json.load(open(sys.argv[1]))["shows"], list)' "$list" 2>/dev/null; then
    echo "CocoScout answered with something that isn't its list of shows. Leaving the site as it is."
    exit 0
fi
now="$(python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$list")"

if ! sync="$(curl -fsS --max-time 30 --retry 2 "$SITE/cocoscout-sync.json")"; then
    echo "The site's /cocoscout-sync.json couldn't be read. Leaving the site as it is."
    exit 0
fi
built="$(printf '%s' "$sync" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("list") or "")')"
when="$(printf '%s' "$sync" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("builtAt",""))')"

if [ "$now" = "$built" ]; then
    echo "Up to date: the site (built $when) has CocoScout's list as it is now."
    exit 0
fi

echo "Stale: CocoScout's list has changed since the site was built ($when)."
if [ -z "${VERCEL_DEPLOY_HOOK_URL:-}" ]; then
    echo "::error::The site is behind CocoScout and no rebuild could be started: the VERCEL_DEPLOY_HOOK_URL secret isn't set on this repository."
    exit 1
fi
if [ "${DRY_RUN:-}" = "1" ]; then
    echo "Dry run: a rebuild would be started here."
    exit 0
fi
if curl -fsS --max-time 30 -X POST "$VERCEL_DEPLOY_HOOK_URL" -o /dev/null; then
    echo "Rebuild started."
else
    echo "::error::The site is behind CocoScout and Vercel's deploy hook didn't accept the request."
    exit 1
fi
