// Default idle screen-off applied once per host on connect (KDE Plasma 6).

export const DEFAULT_SCREEN_IDLE_TIMEOUT_SEC = 600
const IDLE_PROFILES = ['AC', 'Battery', 'LowBattery']

export function normalizeScreenIdleTimeoutSec(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_SCREEN_IDLE_TIMEOUT_SEC
  const n = Number(value)
  if (n === 0) return 0
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_SCREEN_IDLE_TIMEOUT_SEC
}

/** Single-line POSIX shell command that enables KDE PowerDevil screen-off. */
export function screenIdleCommand(timeoutSec = DEFAULT_SCREEN_IDLE_TIMEOUT_SEC) {
  const sec = normalizeScreenIdleTimeoutSec(timeoutSec)
  if (sec <= 0) return ''
  const writes = IDLE_PROFILES.flatMap((profile) => [
    `kwriteconfig6 --file powerdevilrc --group ${profile} --group Display --key TurnOffDisplayWhenIdle true`,
    `kwriteconfig6 --file powerdevilrc --group ${profile} --group Display --key TurnOffDisplayIdleTimeoutSec ${sec}`,
  ]).join(' && ')
  // SSH shells often lack XDG_RUNTIME_DIR/DBUS_SESSION_BUS_ADDRESS, so default them before reloading PowerDevil.
  return `if command -v kwriteconfig6 >/dev/null 2>&1; then ${writes} && export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" DBUS_SESSION_BUS_ADDRESS="\${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/$(id -u)/bus}" && if command -v qdbus6 >/dev/null 2>&1; then qdbus6 org.kde.Solid.PowerManagement /org/kde/Solid/PowerManagement reparseConfiguration >/dev/null 2>&1 || true; elif command -v busctl >/dev/null 2>&1; then busctl --user call org.kde.Solid.PowerManagement /org/kde/Solid/PowerManagement org.kde.Solid.PowerManagement reparseConfiguration >/dev/null 2>&1 || true; fi || true; fi`
}

/** Best-effort ensurer: runs once per machine key per lifetime and never throws. */
export function createScreenIdleEnsurer({ getTimeoutSec = () => DEFAULT_SCREEN_IDLE_TIMEOUT_SEC, timeoutMs = 5000 } = {}) {
  const applied = new Set()
  return async function ensureScreenIdle(targetPool, key) {
    const cmd = screenIdleCommand(getTimeoutSec())
    if (!cmd || !targetPool || targetPool.platform === 'windows') return false
    if (key && applied.has(key)) return false
    try {
      const res = await targetPool.exec(cmd, { timeoutMs })
      if (res && res.code === 0) {
        if (key) applied.add(key)
        return true
      }
      return false
    } catch {
      return false
    }
  }
}
