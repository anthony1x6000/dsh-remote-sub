// Pure agent-facing UX text builders and small helpers for dsh-remote.
//
// Everything here is deterministic and dependency-free so the guidance shown
// to agents/users can be unit-tested without a live host, SSH or model:
//
//   • firstUseRemoteGuide()      once-per-agent-thread remote guidance
//   • localSessionGuide()        exact ordered bootstrap steps for LOCAL sessions
//   • tailcatExpiryReminder()    renewal prompt one hour before tailcat expiry
//   • usernameQuestion()         AskUserQuestionItem for a missing SSH username
//   • extractUsernameAnswer()    safe username extraction from an answer batch
//   • formatDuration()           human readable duration
//   • createFirstUseTracker()    once-per-agent-key delivery tracker
//
// Security: guides never echo machine credentials or tailcat bearer addresses.
// Only a machine's display label and username (or host when no name is set)
// are ever formatted into text.

/** Marker that prefixes every first-use guide; also used for dedupe checks. */
export const FIRST_USE_MARKER = '[dsh-remote first-use]'

/** Supported `variant` values for firstUseRemoteGuide(). */
export const REMOTE_GUIDE_VARIANTS = ['local', 'remote', 'connect-failed-tailscale', 'username-missing']

/** Placeholder used when no exact Tailscale approval link was supplied. */
export const TAILSCALE_LINK_PLACEHOLDER = 'https://login.tailscale.com/a/<approval-link>'

/** Stateless detector for a Tailscale SSH check banner or approval URL. */
export const TAILSCALE_CHECK_RE = /Tailscale SSH requires an additional check|https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9._~-]+/i

/** Stable id echoed back in the answer batch for the username question. */
export const USERNAME_QUESTION_ID = 'remote_username'

const MAX_USERNAME_LENGTH = 128
const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const USERNAME_CHARS_RE = /^[A-Za-z0-9._\-@\\]+$/
const HOST_CHARS_RE = /^[A-Za-z0-9._:[\]@%-]+$/

/** Machine display label: name, else host, else a generic target phrase. */
function machineLabelOf(machine) {
  if (typeof machine === 'string') {
    const s = machine.trim()
    return s || 'the target machine'
  }
  if (machine && typeof machine === 'object') {
    for (const value of [machine.name, machine.host]) {
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  }
  return 'the target machine'
}

/** Saved SSH username for a machine description, or '' when absent. */
function machineUsernameOf(machine) {
  if (machine && typeof machine === 'object' && typeof machine.username === 'string') {
    return machine.username.trim()
  }
  return ''
}

/**
 * Exact ordered first steps for a LOCAL (unbound) session.
 * @param {string} [localTools] - the `localTools` config; 'all' hides nothing.
 * @returns {string}
 */
export function localSessionGuide(localTools) {
  const all = localTools === 'all'
  return [
    'LOCAL session — first steps for remote work:',
    all
      ? 'This session has no remote mirror, but every rw_* tool works here and acts on the active machine and its workspace.'
      : 'This session has no remote mirror, so only the setup tools are visible: rw_machines, rw_connect, rw_pick_workspace, rw_tailcat, rw_mount.',
    'Use tool calls (not shell commands). Never reach a machine with raw ssh/scp.',
    '1. rw_machines: list saved machines.',
    '2. rw_connect(machineId=...): if the machine has no saved username, ask the user/prompter which one to use, then save it.',
    '3. Tailscale check in the result: show the user the approval link once, ask them to approve, then retry rw_connect once.',
    '4. rw_pick_workspace(path=...): creates the local mirror and prints its path.',
    ...(all
      ? ['5. rw_exec, rw_sync and the other remote tools: run them in this session.']
      : [
          '5. rw_exec, rw_sync and the other remote tools stay hidden here. You cannot open a session: tell the user the mirror path and ask them to open a session there, or to set localTools to "all".',
          'ROUTES, best first; if one fails, try the next. Ask the user only after both fail. 1. REMOTE THREAD: rw_exec in a mirror-bound session. 2. MOUNT: rw_mount works here for files only. 3. DESKTOP: cu_* drives this machine, cu_*_remote_access the remote desktop.',
        ]),
    'MOUNT: rw_mount(action="mount", source=<local dir>, target=<remote dir>) shares a local directory one-way; rw_mount(direction="pull", source=<remote dir>, target=<local dir>) mounts a remote one here. Neither runs commands.',
    'Full how-to: skill dsh-remote-howto.',
  ].join('\n')
}

/**
 * Build the once-per-agent-thread remote first-use guide.
 *
 * Order of importance: Tailscale authentication fact, persistent Tailcat route,
 * 24-hour expiry and persistence across turns/sessions, username ask/save,
 * PRIMARY GOAL (exact Tailscale authentication link → wait approval → retry),
 * what NOT to probe, and tool-call (not shell) instruction.
 *
 * @param {object} [opts]
 * @param {'local'|'remote'|'connect-failed-tailscale'|'username-missing'} [opts.variant]
 * @param {{name?: string, host?: string, username?: string}|string} [opts.machine]
 * @param {string} [opts.link] - exact Tailscale authentication link, passed verbatim.
 * @returns {string}
 */
export function firstUseRemoteGuide({ machine, link, variant, localTools } = {}) {
  const v = variant === undefined || variant === null ? '' : String(variant)
  if (v !== '' && !REMOTE_GUIDE_VARIANTS.includes(v)) {
    throw new TypeError(`unknown first-use guide variant: ${v}`)
  }
  const label = machineLabelOf(machine)
  const username = machineUsernameOf(machine)
  const hasUsername = username !== ''
  // The supplied link is relayed verbatim; only an absent/blank link falls
  // back to the failure-text placeholder.
  const linkValue = typeof link === 'string' && link.trim() !== ''
    ? link
    : `${TAILSCALE_LINK_PLACEHOLDER} from the failure text`

  const lines = [`${FIRST_USE_MARKER} Remote workspace first-use guidance.`]
  if (v === 'local') {
    lines.push('This session is LOCAL — this is your first remote tool attempt.')
    lines.push('Follow the LOCAL session steps below; do not run rw_* helpers via bash.')
  } else if (v === 'remote') {
    lines.push('This session is bound to a remote workspace — this is your first remote tool call here.')
  } else if (v === 'connect-failed-tailscale') {
    lines.push('rw_connect failed with the expected Tailscale SSH check — this is normal on tailnet hosts, not a connection fault. The failure text carries the exact Tailscale authentication link.')
  } else if (v === 'username-missing' && !hasUsername) {
    lines.push('No saved SSH username for this machine, and userQuestions is unavailable.')
  }
  lines.push('Authentication is through Tailscale.')
  lines.push('Tailcat is the persistent SSH route.')
  lines.push('Tailcat expires in 24 hours; it persists across turns and sessions while held, so you avoid repeated Tailscale authentication.')
  if (hasUsername) {
    lines.push(`SSH username for ${label}: ${username} — already saved; skip asking, do not ask again.`)
  } else {
    const ask = v === 'username-missing'
      ? 'Ask the prompter directly which username to log in as and save it for this machine before continuing.'
      : 'Ask the user/prompter which username to log in as and save it for that machine before continuing.'
    lines.push(`SSH username for ${label}: none saved. ${ask}`)
  }
  const askSuffix = hasUsername ? '' : ' (Ask for the SSH username above first when none is saved.)'
  if (v === 'local' || v === 'remote') lines.push('If a call reports a Tailscale SSH check, the next line applies; otherwise continue without waiting for approval.')
  lines.push(`PRIMARY GOAL: return the exact Tailscale authentication link to the user verbatim — ${linkValue} — wait for approval, then retry the call.${askSuffix}`)
  if (v === 'connect-failed-tailscale') {
    lines.push('Give the exact link above to the user, wait for approval, then retry rw_connect — do not probe SSH, the LAN or tailnet yourself.')
  }
  lines.push('Do NOT probe SSH directly, LAN IPs, tailscale/tailnet CLI, login pages, or python.')
  lines.push('Do not give up when you see the Tailscale SSH check — it is expected.')
  lines.push('Use tool calls (rw_machines, rw_connect, rw_pick_workspace), not shell commands — never run rw_* helpers via bash.')
  if (v === 'local') {
    lines.push('', localSessionGuide(localTools))
  }
  return lines.join('\n')
}

/** ISO timestamp suffix for an expiry, or '' when absent/invalid. */
function expiresSuffixOf(expiresAt) {
  if (expiresAt === undefined || expiresAt === null || expiresAt === '') return ''
  const date = expiresAt instanceof Date ? expiresAt : new Date(expiresAt)
  if (Number.isNaN(date.getTime())) return ''
  return ` (expires at ${date.toISOString()})`
}

/** Concise remaining-time phrase for the expiry reminder. */
function tailcatRemainingPhrase(remainingSec) {
  if (remainingSec === undefined || remainingSec === null) return 'in about an hour'
  const sec = Number(remainingSec)
  if (!Number.isFinite(sec)) return 'in about an hour'
  if (sec <= 0) return 'now (it has expired)'
  if (sec >= 3600) return 'in about an hour'
  if (sec > 60) {
    const minutes = Math.max(1, Math.round(sec / 60))
    return `in about ${minutes} minute${minutes === 1 ? '' : 's'}`
  }
  const seconds = Math.max(1, Math.round(sec))
  return `in about ${seconds} second${seconds === 1 ? '' : 's'}`
}

/**
 * Concise renewal reminder for a session tailcat tunnel approaching expiry.
 *
 * @param {object} [opts]
 * @param {string} [opts.machineLabel]
 * @param {string|Date} [opts.expiresAt]
 * @param {number} [opts.remainingSec]
 * @returns {string}
 */
export function tailcatExpiryReminder({ machineLabel, expiresAt, remainingSec } = {}) {
  const label = typeof machineLabel === 'string' && machineLabel.trim()
    ? machineLabel.trim()
    : 'the remote machine'
  const phrase = tailcatRemainingPhrase(remainingSec)
  const suffix = expiresSuffixOf(expiresAt)
  return `The tailcat connection to ${label} expires ${phrase}${suffix}.`
    + ' Ask the user whether to renew; if they agree, renew with rw_tailcat(action="renew", seconds=...)'
    + ' — you may choose any duration and extend as long as desired.'
}

/** Validate a host for a username question, throwing TypeError when unsafe. */
function validateQuestionHost(host) {
  if (typeof host !== 'string') throw new TypeError('host must be a string')
  const trimmed = host.trim()
  if (trimmed === '') throw new TypeError('host is required')
  if (trimmed.length > 255) throw new TypeError('host is too long')
  if (trimmed.startsWith('-')) throw new TypeError('host must not start with -')
  if (!HOST_CHARS_RE.test(trimmed)) throw new TypeError('host contains unsupported characters')
  return trimmed
}

/** Display name for a machine in the username question. */
function questionTargetName(machineName) {
  if (typeof machineName !== 'string') return ''
  return machineName.trim().replace(/\s+/g, ' ')
}

/**
 * Build the AskUserQuestionItem used to ask which SSH username to save.
 * No option list is supplied: usernames are free-form answers.
 *
 * @param {object} opts
 * @param {string} opts.host - machine host/alias; validated.
 * @param {string} [opts.machineName] - optional friendly name shown instead of the host.
 * @returns {{id: string, header: string, question: string, detail: string}}
 */
export function usernameQuestion({ host, machineName } = {}) {
  const validHost = validateQuestionHost(host)
  const name = questionTargetName(machineName)
  const target = name || validHost
  const detail = name
    ? `SSH username for ${name} (${validHost}); saved for this machine and reused on later connections.`
    : `SSH username for ${validHost}; saved for this machine and reused on later connections.`
  return {
    id: USERNAME_QUESTION_ID,
    header: 'SSH username',
    question: `What username should I use to log in to ${target}?`,
    detail,
  }
}

/**
 * True when a value is an acceptable SSH username: non-empty after trimming,
 * at most 128 chars, not starting with `-`, no whitespace/control chars, and
 * limited to the portable username alphabet plus domain separators.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSafeUsername(value) {
  if (typeof value !== 'string') return false
  const candidate = value.trim()
  if (candidate === '' || candidate.length > MAX_USERNAME_LENGTH) return false
  if (candidate.startsWith('-')) return false
  return USERNAME_CHARS_RE.test(candidate)
}

/**
 * Extract the SSH username from an answer batch shaped like
 * `{ answers: [{ id, selected: string[], custom?: string }] }`.
 * Custom text wins when present and non-blank; otherwise the first selected
 * option is used. Malformed or unsafe answers return '' (never a guess).
 *
 * @param {unknown} answer
 * @returns {string}
 */
export function extractUsernameAnswer(answer) {
  if (!answer || typeof answer !== 'object' || !Array.isArray(answer.answers)) return ''
  const items = answer.answers
  let item = items.find((entry) => entry && typeof entry === 'object' && entry.id === USERNAME_QUESTION_ID)
  if (!item && items.length === 1 && items[0] && typeof items[0] === 'object') item = items[0]
  if (!item) return ''
  const custom = typeof item.custom === 'string' ? item.custom.trim() : ''
  if (custom !== '') return isSafeUsername(custom) ? custom : ''
  if (!Array.isArray(item.selected)) return ''
  const selected = typeof item.selected[0] === 'string' ? item.selected[0].trim() : ''
  if (selected === '') return ''
  return isSafeUsername(selected) ? selected : ''
}

/**
 * Human readable duration: '24 hours', '1 hour', '45 minutes', '1 minute',
 * '< 1 minute'. Zero, negatives and non-finite input return ''.
 *
 * @param {number} ms
 * @returns {string}
 */
export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
  if (ms < MINUTE_MS) return '< 1 minute'
  if (ms < HOUR_MS) {
    const minutes = Math.min(59, Math.round(ms / MINUTE_MS))
    return minutes === 1 ? '1 minute' : `${minutes} minutes`
  }
  const hours = Math.round(ms / HOUR_MS)
  return hours === 1 ? '1 hour' : `${hours} hours`
}

/** Normalize a tracker key to a non-empty string, or null when unusable. */
function trackerKeyOf(key) {
  if (typeof key === 'number') return Number.isFinite(key) ? String(key) : null
  if (typeof key === 'string') {
    const trimmed = key.trim()
    return trimmed === '' ? null : trimmed
  }
  return null
}

/**
 * Once-per-agent-thread delivery tracker keyed by an opaque string/number.
 * `shouldDeliver` only inspects; `markDelivered` records actual delivery.
 * Empty/unsafe keys never deliver and never throw.
 *
 * @returns {{shouldDeliver(key: string|number): boolean, markDelivered(key: string|number): void, reset(key?: string|number): void, has(key: string|number): boolean}}
 */
export function createFirstUseTracker() {
  const delivered = new Set()
  return {
    shouldDeliver(key) {
      const k = trackerKeyOf(key)
      return k !== null && !delivered.has(k)
    },
    markDelivered(key) {
      const k = trackerKeyOf(key)
      if (k !== null) delivered.add(k)
    },
    has(key) {
      const k = trackerKeyOf(key)
      return k !== null && delivered.has(k)
    },
    reset(key) {
      if (arguments.length === 0 || key === undefined) {
        delivered.clear()
        return
      }
      const k = trackerKeyOf(key)
      if (k !== null) delivered.delete(k)
    },
  }
}
