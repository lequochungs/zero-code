#!/usr/bin/env bash
# Pull main and restart the systemd unit that serves this checkout.
set -euo pipefail

# Ensure Cargo and Node are on PATH
export PATH="$HOME/.cargo/bin:$PATH"

# Default to the checkout this script lives in, so the repo carries no
# machine-specific or per-user paths.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${APP_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
UNIT="${UNIT:-zero-code}"

cd "$APP_DIR"
git fetch --prune origin main
git reset --hard origin/main
npm ci --include=dev --no-audit --no-fund
npm run build

restart_unit() {
  if sudo -n systemctl restart "$UNIT" 2>/dev/null; then
    return
  fi
  if systemctl restart "$UNIT" 2>/dev/null; then
    return
  fi

  # The unit runs as this user with Restart=always. If polkit cannot restart
  # it non-interactively, stop the main process and let systemd start it again.
  local old_pid new_pid state
  old_pid="$(systemctl show -p MainPID --value "$UNIT" 2>/dev/null || true)"
  if [[ ! "$old_pid" =~ ^[1-9][0-9]*$ ]]; then
    echo "Cannot restart $UNIT: no running MainPID." >&2
    return 1
  fi

  kill -TERM "$old_pid"
  for _ in $(seq 1 20); do
    sleep 1
    new_pid="$(systemctl show -p MainPID --value "$UNIT" 2>/dev/null || true)"
    state="$(systemctl is-active "$UNIT" 2>/dev/null || true)"
    if [[ "$state" == "active" && "$new_pid" =~ ^[1-9][0-9]*$ && "$new_pid" != "$old_pid" ]]; then
      return
    fi
  done

  echo "Cannot restart $UNIT after stopping MainPID $old_pid." >&2
  return 1
}

wait_for_backend() {
  local code
  for _ in $(seq 1 30); do
    code="$(
      curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
        --max-time 2 http://127.0.0.1:3030/ 2>/dev/null || true
    )"
    if [[ "$code" == "200" ]]; then
      return
    fi
    sleep 1
  done
  echo "Cannot reach $UNIT on port 3030 after restart (last HTTP $code)." >&2
  return 1
}

restart_unit
wait_for_backend
systemctl --no-pager status "$UNIT" | head -5
