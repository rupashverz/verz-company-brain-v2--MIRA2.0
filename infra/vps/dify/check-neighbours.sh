#!/usr/bin/env bash
# Is the OTHER project on this box still whole?
#
#   ssh verz-vps 'bash -s' < infra/vps/dify/check-neighbours.sh
#
# 16.G.3.1 recorded "all 17 are still up, none unhealthy" when Dify was
# installed beside a different project of Rupash's on the same VPS. That was
# true and it was checked by eye. **The check could not be repeated**, and
# re-running it naively on 2026-08-30 reported `0 of 17 baseline containers
# running` on a box where all seventeen were fine.
#
# TWO REASONS, AND THE SECOND IS THE ONE THAT MATTERS.
#
#   1. `baseline-containers.txt` is `name|status`, not bare names. A literal
#      match against the whole line never matches anything.
#
#   2. **Coolify appends a deployment id to the container name, so the name
#      CHANGES on every redeploy.** Baseline held
#      `8jnztlrc7whxgjefbzul63y5-115330171616`; the same service is now
#      `8jnztlrc7whxgjefbzul63y5-133623494533`. Comparing full names reports a
#      healthy, freshly-deployed service as MISSING — and it does so in the
#      alarming direction, which is how a false alarm gets acted on.
#
# A "0 of 17" that means "my comparison is broken" reads exactly like "the
# neighbours are down". This repo has the same shape recorded three times over
# (the merge detector that lost its signal, the trigger checker's two false
# positives, the ratio errors) and the rule is the same: a detector that infers
# its answer from something incidental stops working when that thing changes.
#
# So this strips the `-<digits>` deployment suffix and compares SERVICE
# identity, which is what "is it still running" actually means.
set -euo pipefail

BASELINE=${BASELINE:-/opt/verz-dify/baseline-containers.txt}

if [[ ! -f "$BASELINE" ]]; then
  echo "MISSING BASELINE: $BASELINE"
  echo "Without it this says nothing -- absence is not a pass. Refusing to report success."
  exit 2
fi

# Dify's own services are the `docker-*` compose project; everything else was
# here first and is what this script is about.
strip_deploy_id() { sed -E 's/-[0-9]{6,}$//'; }

expected=$(cut -d'|' -f1 "$BASELINE" | strip_deploy_id | sort -u)
running=$(docker ps --format '{{.Names}}' | grep -v '^docker-' | strip_deploy_id | sort -u)
missing=$(comm -23 <(echo "$expected") <(echo "$running") || true)
appeared=$(comm -13 <(echo "$expected") <(echo "$running") || true)

echo "baseline services : $(echo "$expected" | grep -c . || true)"
echo "running now       : $(echo "$running" | grep -c . || true)"

unhealthy=$(docker ps --filter health=unhealthy --format '{{.Names}}' | grep -v '^docker-' || true)

if [[ -n "$missing" ]]; then
  echo "MISSING (was here before Dify, is not now):"
  echo "$missing" | sed 's/^/  /'
fi
# Reported, not silently ignored: a service that appeared is not necessarily a
# problem, but an unexplained new container on a shared box is worth a look.
if [[ -n "$appeared" ]]; then
  echo "NEW since the baseline (informational):"
  echo "$appeared" | sed 's/^/  /'
fi
if [[ -n "$unhealthy" ]]; then
  echo "UNHEALTHY:"
  echo "$unhealthy" | sed 's/^/  /'
fi

if [[ -z "$missing" && -z "$unhealthy" ]]; then
  echo "OK - every baseline service is running and none is unhealthy."
  exit 0
fi
exit 1
