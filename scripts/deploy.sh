#!/usr/bin/env bash
# Pull main and restart the systemd unit that serves this checkout.
set -euo pipefail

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
if command -v cargo >/dev/null 2>&1; then
  cargo build --manifest-path backend/Cargo.toml --release
elif [[ -x "$HOME/.cargo/bin/cargo" ]]; then
  "$HOME/.cargo/bin/cargo" build --manifest-path backend/Cargo.toml --release
fi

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

restart_unit
systemctl --no-pager status "$UNIT" | head -5
