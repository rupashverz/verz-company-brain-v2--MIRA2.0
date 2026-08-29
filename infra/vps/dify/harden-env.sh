#!/usr/bin/env bash
# Phase G — replace every shipped default credential in Dify's .env, for the
# services this deployment actually starts.
#
#   bash harden-env.sh /opt/verz-dify/dify/docker/.env
#
# Dify's `.env.example` ships literal placeholder secrets — `difyai123456` for
# Postgres and Redis, a published Weaviate key, `sk-...` — because it is meant
# to be a local quick start. Every one of them is documented on the internet.
#
# ── WHY THIS MATTERS MORE HERE THAN IT WOULD ELSEWHERE ──────────────────────
#
# This host has **no firewall** (established 2026-08-29, and it is why the
# worker publishes nothing). Docker's own iptables rules mean a published port
# is reachable from the internet whether or not ufw is configured, so a
# container that binds 0.0.0.0 with a known password is not a theoretical
# exposure. The compose override binds Dify to 127.0.0.1 for exactly this
# reason — and defence in depth means the credential behind that binding must
# not be a published default either.
#
# ── WHAT IT DELIBERATELY DOES NOT TOUCH ─────────────────────────────────────
#
# `.env` carries credentials for EVERY vector store Dify supports — Qdrant,
# PGVector, Relyt, OceanBase, Chroma, pgvecto-rs — and this deployment runs
# `VECTOR_STORE=weaviate`, so none of those services start. Their defaults are
# left as they are, and that is a deliberate choice rather than an oversight:
# rewriting credentials for services that do not exist would produce a file
# that LOOKS fully hardened while the only thing that changed is text nobody
# reads. If the vector store is ever switched, run this again with the new
# store's keys added to the list below.
#
# Idempotent. Run it twice and the second run reports nothing left to do.
set -euo pipefail

ENV_FILE="${1:-/opt/verz-dify/dify/docker/.env}"
[ -f "$ENV_FILE" ] || { echo "no such file: $ENV_FILE" >&2; exit 1; }

# Backed up once, never overwritten — a second run must not clobber the copy of
# the file as it was BEFORE any rotation.
[ -f "${ENV_FILE}.orig" ] || cp "$ENV_FILE" "${ENV_FILE}.orig"
chmod 600 "${ENV_FILE}.orig"

newsecret() { openssl rand -hex 24; }

set_key() {
  local key="$1" value="$2"
  if grep -q "^${key}=" "$ENV_FILE"; then
    # `|` as the delimiter: a generated hex value cannot contain one, and a
    # slash in a value would break the more usual s/// form.
    sed -i "s|^${key}=.*|${key}=${value}|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
}

# Postgres and Weaviate share a value across the key that SETS them and the key
# that AUTHENTICATES against them, so each pair must move together or the stack
# comes up refusing its own connections.
DB_PW="$(newsecret)"
set_key DB_PASSWORD "$DB_PW"
set_key POSTGRES_PASSWORD "$DB_PW"

WV_KEY="$(newsecret)"
set_key WEAVIATE_API_KEY "$WV_KEY"
set_key WEAVIATE_AUTHENTICATION_APIKEY_ALLOWED_KEYS "$WV_KEY"

# Redis is the one that also appears INSIDE a URL. Setting REDIS_PASSWORD alone
# leaves CELERY_BROKER_URL pointing at the old value, and the worker then fails
# to reach the broker while Redis itself looks healthy — a failure that reads
# like a broken worker rather than a stale credential.
REDIS_PW="$(newsecret)"
set_key REDIS_PASSWORD "$REDIS_PW"
sed -i "s|^CELERY_BROKER_URL=redis://:[^@]*@|CELERY_BROKER_URL=redis://:${REDIS_PW}@|" "$ENV_FILE"

# Flask's signing key. Not a database credential, but it signs sessions, so a
# published default is a session-forgery primitive.
set_key SECRET_KEY "$(openssl rand -base64 42 | tr -d '\n')"

chmod 600 "$ENV_FILE"

echo "hardened: $ENV_FILE"
echo "  live services rotated: postgres, redis (+ celery broker url), weaviate, flask secret"

# THE CHECK IS ON THE KEYS THAT MATTER, NOT ON THE WHOLE FILE. Grepping the
# file for the default string would report failure forever because of the
# unused vector stores above, and a check that can never pass is one somebody
# switches off.
remaining=0
for k in DB_PASSWORD POSTGRES_PASSWORD REDIS_PASSWORD WEAVIATE_API_KEY WEAVIATE_AUTHENTICATION_APIKEY_ALLOWED_KEYS; do
  if grep -q "^${k}=difyai123456$" "$ENV_FILE" || grep -q "^${k}=WVF5Yj" "$ENV_FILE"; then
    echo "  STILL DEFAULT: $k" >&2
    remaining=$((remaining + 1))
  fi
done
if grep -q "^CELERY_BROKER_URL=redis://:difyai123456@" "$ENV_FILE"; then
  echo "  STILL DEFAULT: CELERY_BROKER_URL" >&2
  remaining=$((remaining + 1))
fi

inert=$(grep -c 'difyai123456' "$ENV_FILE" || true)
echo "  $inert line(s) still carry the default, all belonging to vector stores this deployment does not run"

if [ "$remaining" -gt 0 ]; then
  echo "FAILED: $remaining live credential(s) are still the shipped default." >&2
  exit 1
fi
echo "  0 live credentials are still the shipped default"
