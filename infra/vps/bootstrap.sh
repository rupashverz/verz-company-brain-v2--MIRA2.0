#!/usr/bin/env bash
#
# Provisions a fresh Ubuntu 24.04 server for the Verz Company Brain stack.
# Run as root (or with sudo) ON THE SERVER, from a clone of this repo:
#
#   git clone https://github.com/rupashverz/verz-company-brain.git /opt/verz-brain
#   cd /opt/verz-brain/infra/vps
#   cp .env.example .env && cp sync.env.example sync.env
#   # fill both in, then:
#   sudo ./bootstrap.sh
#
# Re-runnable: every step checks before acting. It installs and configures,
# it does not start anything — see the README for what to do next and why
# starting is a separate, deliberate step.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "run with sudo"

# ---------------------------------------------------------------------------
# Configuration must exist BEFORE anything else. Finding out that .env is
# missing after installing Docker wastes the operator's time; finding out
# after `docker compose up` half-started is worse.
# ---------------------------------------------------------------------------
say "Checking configuration"
[[ -f "$HERE/.env" ]]      || die "$HERE/.env is missing. cp .env.example .env and fill it in."
[[ -f "$HERE/sync.env" ]]  || die "$HERE/sync.env is missing. cp sync.env.example sync.env and fill it in."

# A blank value does not fail loudly — compose substitutes an empty string and
# the container comes up with, say, no encryption key. Every key in the
# example is required except the ones compose gives a default to.
OPTIONAL='^SYNC_STALE_HOURS_'
check_blanks() {
  local example="$1" actual="$2" label="$3" key value missing=()
  while IFS= read -r key; do
    [[ "$key" =~ $OPTIONAL ]] && continue
    value="$(grep -E "^${key}=" "$actual" | head -1 | cut -d= -f2-)"
    [[ -n "${value// /}" ]] || missing+=("$key")
    # [A-Z0-9_], not [A-Z_]. Written the narrow way first, this check silently
    # skipped every N8N_* key — including N8N_ENCRYPTION_KEY, the one whose
    # absence is hardest to diagnose later. The sync scripts' own .env.local
    # parser has the narrow pattern too; no key they read contains a digit
    # today, which is why sync.env.example says not to introduce one.
  done < <(grep -oE '^[A-Z0-9_]+=' "$example" | tr -d '=')
  [[ ${#missing[@]} -eq 0 ]] || die "blank or missing in ${label}: ${missing[*]}"
}
check_blanks "$HERE/.env.example" "$HERE/.env" ".env"
# LARK_* in sync.env is deliberately exempt: the Lark sync cannot run in a
# container yet (it authenticates as a user through lark-cli), and blocking
# provisioning on credentials nothing will use would be theatre. See the long
# note in sync.env.example.
OPTIONAL='^(SYNC_STALE_HOURS_|LARK_)'
check_blanks "$HERE/sync.env.example" "$HERE/sync.env" "sync.env"

chmod 600 "$HERE/.env" "$HERE/sync.env"
say "Configuration present, permissions tightened to 600"

# ---------------------------------------------------------------------------
say "Installing Docker Engine + Compose plugin"
if ! command -v docker >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
    | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
else
  echo "already installed: $(docker --version)"
fi

# ---------------------------------------------------------------------------
say "Checking memory, adding swap on a small box"
# The Alibaba free trial is 1 GB. n8n is Node (250-400 MB), Postgres sits
# alongside it, and the sync container briefly loads several thousand rows —
# comfortably over 1 GB at 02:15 every morning. Without swap the kernel's OOM
# killer picks a victim, and what it kills is usually n8n rather than the sync
# that caused the spike, so the symptom shows up hours later as "the digest
# stopped posting".
#
# Swap is not a substitute for RAM. It is what turns a hard kill into a slow
# minute. On a 4 GB+ box this step does nothing.
TOTAL_MB=$(free -m | awk '/^Mem:/{print $2}')
SWAP_MB=$(free -m | awk '/^Swap:/{print $2}')
if [[ "$TOTAL_MB" -lt 2048 && "$SWAP_MB" -lt 512 ]]; then
  if [[ ! -f /swapfile ]]; then
    echo "${TOTAL_MB} MB RAM and no swap — creating a 2 GB swapfile"
    fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
    # Prefer RAM heavily; swap here is an overflow valve, not working storage.
    sysctl -w vm.swappiness=10 >/dev/null
    grep -q '^vm.swappiness' /etc/sysctl.conf || echo 'vm.swappiness=10' >> /etc/sysctl.conf
  else
    echo "/swapfile already exists, enabling"
    swapon /swapfile 2>/dev/null || true
  fi
  free -h
else
  echo "${TOTAL_MB} MB RAM, ${SWAP_MB} MB swap — no change needed"
fi

say "Setting the clock to Singapore"
# Not cosmetic. The host crontab below is written in Singapore hours, and the
# expiry views compute "today" in Singapore (migration 0025) — a box on UTC
# would run the 02:00 sync at 10:00 local.
timedatectl set-timezone Asia/Singapore

# ---------------------------------------------------------------------------
say "Configuring the firewall"
# Only Caddy is exposed. Dify's own compose must bind to 127.0.0.1 (see
# README) so that even without ufw it is not reachable directly; this is the
# second layer, not the only one.
apt-get install -y -qq ufw
ufw --force reset >/dev/null
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp   comment 'ssh'
ufw allow 80/tcp   comment 'http (acme redirect)'
ufw allow 443/tcp  comment 'https'
ufw --force enable
ufw status verbose

# ---------------------------------------------------------------------------
say "Enabling unattended security upgrades"
apt-get install -y -qq unattended-upgrades
dpkg-reconfigure -f noninteractive unattended-upgrades

# ---------------------------------------------------------------------------
say "Building the sync image"
docker compose -f "$HERE/docker-compose.yml" --profile manual build brain-sync

# ---------------------------------------------------------------------------
say "Installing the sync schedule"
# Host cron rather than a scheduler inside a container: cron owns the logging
# and the failure mail, nothing long-lived holds a MySQL connection open, and
# the exact same line can be run by hand to test a sync.
#
# Written to /etc/cron.d rather than a user crontab so it is visible, version-
# comparable against crontab.example, and replaced cleanly on a re-run.
sed "s|__COMPOSE_DIR__|$HERE|g" "$HERE/crontab.example" > /etc/cron.d/verz-brain-sync
chmod 644 /etc/cron.d/verz-brain-sync
chown root:root /etc/cron.d/verz-brain-sync
echo "installed /etc/cron.d/verz-brain-sync:"
cat /etc/cron.d/verz-brain-sync

say "Rotating the sync log"
# Four weeks kept, compressed. Not a cron line that truncates: that throws
# away the record of a failure from an hour before it ran, which is the exact
# record anyone would want.
cat > /etc/logrotate.d/verz-brain-sync <<'ROTATE'
/var/log/verz-brain-sync.log {
    weekly
    rotate 4
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
}
ROTATE
chmod 644 /etc/logrotate.d/verz-brain-sync

# ---------------------------------------------------------------------------
say "Done. NOT started yet — on purpose."
cat <<'NEXT'

Nothing is running. Two things must be true before starting, and both fail
in ways that are slow to diagnose if you skip them:

  1. DNS. N8N_HOSTNAME and DIFY_HOSTNAME must already resolve to this
     server's public IP. Caddy asks Let's Encrypt for certificates the
     moment it starts; if the A records are not live, the challenge fails
     and Caddy retries on a backoff that looks like a hang.

     Check:  dig +short <your n8n hostname>

  2. The Laravel MySQL whitelist. Add this server's IP under cPanel →
     Remote MySQL, or the Laravel sync fails exactly as it did on GitHub's
     runners. This is the single reason this box exists.

     This server's IP:  curl -s ifconfig.me

Then:

     docker compose up -d
     docker compose logs -f caddy      # watch the certificate be issued

And run one sync by hand before trusting the schedule:

     docker compose run --rm brain-sync node scripts/sync-laravel.mjs

NEXT
