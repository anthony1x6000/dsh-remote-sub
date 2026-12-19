// Session-scoped tailcat transport.
//
// A tailcat server is started on the remote host through its user systemd
// manager, handed a private local client public key, and bounded by
// RuntimeMaxSec so it cannot outlive the agent's work even if the plugin dies.
// The generated address is a bearer credential: it lives only in memory for
// the duration of a holder, never in machine records, status or logs.

import { createHash, randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { quotePosix } = require_('./posix-shell.cjs')

/** Initial launch lifetime (24h) and the cap for a single initial launch. */
export const DEFAULT_MAX_RUNTIME_SEC = 86400
export const MAX_RUNTIME_SEC = 86400
/** Renewal may extend a tunnel for up to ten years. */
export const MAX_RENEW_RUNTIME_SEC = 315360000
/** Warn this long before expiry (clamped to half the lifetime for short tunnels). */
export const WARNING_LEAD_SEC = 3600
/** Largest delay setTimeout accepts without overflowing. */
const TIMER_MAX_MS = 2147483647
const NODEKEY_RE = /^nodekey:[0-9a-f]{64}$/
const TAILCAT_ADDRESS_RE = /tcp[A-Za-z0-9_+/=-]{8,}/g
const NONCE_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/i
const REDACTED = '[redacted]'

/** Parse an integer runtime in `1..max`, or null when invalid. */
function parseRuntime(value, max) {
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 && n <= max ? n : null
}

function defaultSchedule(fn, ms) {
  const timer = setTimeout(fn, ms)
  if (timer && typeof timer.unref === 'function') timer.unref()
  return timer
}

/** Normalize the session-tailcat fields of a Config-like object. */
export function sessionTailcatFields(source = {}) {
  const s = source && typeof source === 'object' ? source : {}
  const runtime = Number(s.tailcatSessionMaxRuntimeSec)
  return {
    tailcatSession: !!s.tailcatSession,
    tailcatSessionRemoteBinary: typeof s.tailcatSessionRemoteBinary === 'string'
      ? s.tailcatSessionRemoteBinary.trim()
      : '',
    tailcatSessionMaxRuntimeSec: Number.isInteger(runtime) && runtime >= 1 && runtime <= MAX_RUNTIME_SEC
      ? runtime
      : DEFAULT_MAX_RUNTIME_SEC,
  }
}

/** Run a local argv through execFile and return { code, stdout, stderr }. */
export function createLocalRunner(execFileImpl = execFile) {
  return (argv) => new Promise((resolve) => {
    const [binary, ...args] = Array.isArray(argv) ? argv : [argv]
    execFileImpl(String(binary), args, { timeout: 20000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      let code = 0
      if (err) code = typeof err.code === 'number' ? err.code : 1
      resolve({
        code,
        stdout: stdout == null ? '' : String(stdout),
        stderr: stderr == null ? '' : String(stderr),
      })
    })
  })
}

/**
 * Ensure the LOCAL tailcat client key exists and return its public key.
 * An empty key name deliberately selects an explicit key (`client-default`)
 * instead of tailcat's implicit ephemeral printpub key.
 */
export async function ensureLocalClientKey(runLocal, { binary = 'tailcat', key = '' } = {}) {
  const bin = String(binary || 'tailcat').trim() || 'tailcat'
  const name = String(key || '').trim() || 'client-default'
  const gen = await runLocal([bin, 'genkey', '--client', `--key=${name}`])
  if (!gen || gen.code !== 0) {
    const text = `${(gen && gen.stderr) || ''}\n${(gen && gen.stdout) || ''}`
    if (!/already exists/i.test(text)) {
      throw new Error(`tailcat genkey failed: ${text.trim() || `exit ${gen && gen.code}`}`)
    }
  }
  const pub = await runLocal([bin, `--key=${name}`, 'printpub'])
  if (!pub || pub.code !== 0) {
    throw new Error(`tailcat printpub failed: ${(((pub && pub.stderr) || (pub && pub.stdout)) || '').trim() || `exit ${pub && pub.code}`}`)
  }
  const publicKey = String(pub.stdout || '').trim()
  if (!NODEKEY_RE.test(publicKey)) {
    throw new Error('tailcat printpub returned no nodekey public key')
  }
  return { binary: bin, key: name, publicKey }
}

function assertNonce(nonce) {
  const n = String(nonce || '')
  if (!NONCE_RE.test(n)) throw new Error(`unsafe tailcat session nonce: ${JSON.stringify(n)}`)
  return n
}

function assertPublicKey(publicKey) {
  const k = String(publicKey || '').trim()
  if (!NODEKEY_RE.test(k)) throw new Error('tailcat session launch needs a nodekey public key')
  return k
}

function sessionDir(nonce) {
  return `$HOME/.cache/dsh-remote/tailcat-${nonce}`
}

/**
 * Build the POSIX shell launch for a session tailcat server.
 *
 * The remote wrapper starts a detached user service with RuntimeMaxSec, has
 * the server write its listen address to a private FIFO, performs ONE bounded
 * blocking read, then removes the address file. Server stdout/stderr go to
 * private files inside the unit (never the journal).
 */
export function buildRemoteLaunch({ nonce, remoteBinary = '', localClientPublicKey, maxRuntimeSec = DEFAULT_MAX_RUNTIME_SEC } = {}) {
  const unitNonce = assertNonce(nonce)
  const unit = `dsh-remote-tailcat-${unitNonce}`
  const dir = sessionDir(unitNonce)
  // The builder accepts renewal lifetimes too; initial launches are capped in
  // the manager at MAX_RUNTIME_SEC.
  const runtime = parseRuntime(maxRuntimeSec, MAX_RENEW_RUNTIME_SEC) ?? DEFAULT_MAX_RUNTIME_SEC
  const pubkey = assertPublicKey(localClientPublicKey)
  const custom = String(remoteBinary || '').trim()
  const binaryLine = custom ? `bin=${quotePosix(custom)}` : 'bin="$HOME/.local/bin/tailcat"'
  const readTimeout = Math.min(20, runtime)
  const script = [
    'umask 077',
    `dir="${dir}"`,
    'rm -rf "$dir"',
    'mkdir -p "$dir/xdg" "$dir/log"',
    'mkfifo -m 600 "$dir/addr"',
    binaryLine,
    `systemd-run --user --unit=${unit} --collect --quiet --property=RuntimeMaxSec=${runtime} --property=StandardOutput=file:$dir/log/server.out --property=StandardError=file:$dir/log/server.err env XDG_CONFIG_HOME="$dir/xdg" TAILCAT_ADDR_FILE="$dir/addr" "$bin" serve --key=new --allow=${pubkey} --json no-auth-ssh >"$dir/log/launch.out" 2>"$dir/log/launch.err"`,
    `timeout ${readTimeout} cat "$dir/addr"`,
    'rc=$?',
    'rm -f "$dir/addr"',
    'exit $rc',
  ].join('\n')
  return {
    unit,
    dir,
    nonce: unitNonce,
    maxRuntimeSec: runtime,
    script,
    command: `sh -c ${quotePosix(script)}`,
  }
}

/** Build the best-effort stop script for a launch produced above. */
export function buildRemoteStop(launch) {
  if (!launch || !launch.unit) throw new Error('buildRemoteStop needs a launch descriptor')
  const unit = assertNonce(launch.nonce || String(launch.unit).replace(/^dsh-remote-tailcat-/, ''))
  const dir = launch.dir || sessionDir(unit)
  const script = [
    `dir="${dir}"`,
    `systemctl --user stop ${launch.unit} >/dev/null 2>&1 || true`,
    'rm -rf "$dir"',
  ].join('\n')
  return `sh -c ${quotePosix(script)}`
}

/** Parse a tailcat listen address from JSON or a banner line. */
export function extractTailcatAddress(text) {
  const s = String(text || '')
  if (!s) return ''
  const jsonMatch = s.match(/\{[\s\S]*\}/)
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0])
      const candidate = String((parsed && (parsed.listenAddr || parsed.address || parsed.listen)) || '')
      if (/^tcp[A-Za-z0-9_+/=-]{8,}$/.test(candidate)) return candidate
    } catch { /* not JSON; fall through to a token scan */ }
  }
  const m = s.match(/tcp[A-Za-z0-9_+/=-]{8,}/)
  return m ? m[0] : ''
}

/** Redact the exact address and every tcp token from text. */
export function redactTailcatText(text, address = '') {
  let s = String(text == null ? '' : text)
  const exact = String(address || '')
  if (exact) s = s.split(exact).join(REDACTED)
  return s.replace(TAILCAT_ADDRESS_RE, REDACTED)
}

function shortKey(key) {
  return createHash('sha256').update(String(key)).digest('hex').slice(0, 8)
}

/**
 * The holder/refcount manager for session tailcat tunnels.
 *
 * `ensure(key, { holder, runRemote })` coalesces concurrent starts for the same
 * machine and returns a descriptor containing the bearer address for the
 * internal connect override. A tunnel lives for `maxRuntimeSec` (24h default),
 * warns once at expiry minus up to one hour through `onWarning`, and expires
 * at `expiresAt` (or once `now() >= expiresAt`). `renew(key, opts)` stops the
 * current unit and launches a fresh one with a new nonce/address, preserving
 * holders and accepting any requested runtime up to ten years.
 *
 * Holders are advisory: `release`/`releaseHolder` stop the unit only when the
 * last holder leaves, while `forgetHolder` detaches a holder without stopping
 * the unit so later sessions reuse the live tunnel until it expires. Status
 * views (`stateFor`, `snapshot`) never carry the bearer address.
 */
export function createSessionTailcat({
  runLocal = createLocalRunner(),
  runRemote: defaultRunRemote,
  runStop: defaultRunStop,
  nonce = randomBytes(4).toString('hex'),
  maxRuntimeSec = DEFAULT_MAX_RUNTIME_SEC,
  localBinary = 'tailcat',
  localKey = '',
  readTimeoutMs = 40000,
  now = () => Date.now(),
  schedule = defaultSchedule,
  clearSchedule = (handle) => clearTimeout(handle),
  onWarning = null,
  warningLeadSec = WARNING_LEAD_SEC,
} = {}) {
  const baseNonce = assertNonce(nonce)
  const managerRuntime = parseRuntime(maxRuntimeSec, MAX_RUNTIME_SEC) ?? DEFAULT_MAX_RUNTIME_SEC
  const warnFn = typeof onWarning === 'function' ? onWarning : null
  const warnLeadSec = Number.isFinite(Number(warningLeadSec)) && Number(warningLeadSec) >= 0
    ? Number(warningLeadSec)
    : WARNING_LEAD_SEC
  const tunnels = new Map()

  const ensureState = (key) => {
    const k = String(key || '')
    if (!k) throw new Error('session tailcat needs a machine key')
    let state = tunnels.get(k)
    if (!state) {
      state = {
        machineKey: k,
        holders: new Set(),
        entry: null,
        starting: null,
        phase: 'idle',
        runRemote: null,
        stopRunner: null,
        generation: 0,
        launchSeq: 0,
        launchOptions: null,
        lastRuntimeSec: null,
        warnTimer: null,
        expiryTimer: null,
        expiredAt: null,
        expiredMaxRuntimeSec: null,
      }
      tunnels.set(k, state)
    }
    return state
  }

  const cancelTimers = (state) => {
    for (const kind of ['warnTimer', 'expiryTimer']) {
      const handle = state[kind]
      state[kind] = null
      if (handle != null) {
        try { clearSchedule(handle) } catch { /* timer already gone */ }
      }
    }
    state.generation += 1
  }

  /** Mark a still-live entry expired: clear timers, keep holders, no remote stop. */
  const markExpired = (state) => {
    const entry = state.entry
    if (!entry) return
    cancelTimers(state)
    state.entry = null
    state.expiredAt = entry.expiresAt
    state.expiredMaxRuntimeSec = entry.maxRuntimeSec
    state.phase = 'expired'
  }

  const stopTunnel = async (state) => {
    const entry = state.entry
    cancelTimers(state)
    state.expiredAt = null
    state.expiredMaxRuntimeSec = null
    if (!entry) return false
    state.entry = null
    state.phase = 'stopping'
    const runner = state.stopRunner || defaultRunStop || state.runRemote || defaultRunRemote
    if (typeof runner === 'function') {
      try {
        const stop = buildRemoteStop(entry.launch)
        await runner(stop, { launch: entry.launch, machineKey: state.machineKey })
      } catch { /* best effort; RuntimeMaxSec bounds the remote */ }
    }
    state.phase = 'idle'
    return true
  }

  /**
   * One chained timer step: wait in <=2^31-1ms chunks until `deadlineMs`.
   * Stale callbacks (generation mismatch or replaced entry) are inert, and
   * each chunk's callback is one-shot even if invoked again directly.
   */
  const armTimer = (state, generation, entry, deadlineMs, kind, onDue) => {
    const wait = Math.max(0, Math.min(deadlineMs - now(), TIMER_MAX_MS))
    let done = false
    state[kind] = schedule(() => {
      if (done) return
      if (state.generation !== generation || state.entry !== entry) { done = true; return }
      state[kind] = null
      if (now() < deadlineMs) {
        done = true
        armTimer(state, generation, entry, deadlineMs, kind, onDue)
        return
      }
      done = true
      onDue()
    }, wait)
  }

  /** Schedule the expiry warning (when a handler exists) and the expiry itself. */
  const scheduleEntry = (state, entry) => {
    const generation = ++state.generation
    const lifetimeMs = entry.maxRuntimeSec * 1000
    if (warnFn) {
      const delay = Math.max(0, lifetimeMs - Math.min(warnLeadSec * 1000, Math.floor(lifetimeMs / 2)))
      armTimer(state, generation, entry, entry.startedAt + delay, 'warnTimer', () => {
        if (state.entry !== entry) return
        const payload = {
          machineKey: state.machineKey,
          holders: [...state.holders],
          startedAt: entry.startedAt,
          expiresAt: entry.expiresAt,
          remainingSec: Math.max(0, Math.ceil((entry.expiresAt - now()) / 1000)),
          maxRuntimeSec: entry.maxRuntimeSec,
        }
        if (entry.label) payload.label = entry.label
        try { warnFn(payload) } catch { /* a bad listener must not break the tunnel */ }
      })
    }
    armTimer(state, generation, entry, entry.expiresAt, 'expiryTimer', () => {
      if (state.entry !== entry) return
      markExpired(state)
    })
  }

  /** Run a fresh launch and return its entry; cleans up and redacts on failure. */
  const launchFresh = async (state, runRemote, options, runtime) => {
    state.launchSeq += 1
    const hash = shortKey(state.machineKey)
    const suffix = state.launchSeq > 1 ? `-${state.launchSeq}` : ''
    const launchNonce = `${baseNonce}-${hash}${suffix}`
    const client = await ensureLocalClientKey(runLocal, { binary: options.binary, key: options.key })
    const launch = buildRemoteLaunch({
      nonce: launchNonce,
      remoteBinary: options.remoteBinary,
      localClientPublicKey: client.publicKey,
      maxRuntimeSec: runtime,
    })
    state.runRemote = runRemote
    state.stopRunner = defaultRunStop || runRemote
    let res
    try {
      res = await runRemote(launch.command)
    } catch (error) {
      state.entry = { launch }
      await stopTunnel(state)
      throw new Error(redactTailcatText(String((error && error.message) || error), ''))
    }
    const stdout = String((res && res.stdout) || '')
    const stderr = String((res && res.stderr) || '')
    const address = extractTailcatAddress(stdout) || extractTailcatAddress(stderr)
    if (!res || res.code !== 0 || !address) {
      state.entry = { launch }
      await stopTunnel(state)
      const detail = (res && res.code !== 0)
        ? `tailcat launch failed (exit ${res.code}): ${stderr || stdout || 'no output'}`
        : `tailcat launch returned no valid tailcat address: ${redactTailcatText(stdout || stderr, address)}`
      throw new Error(redactTailcatText(detail, address))
    }
    const startedAt = now()
    const launchOptions = { ...options }
    state.launchOptions = launchOptions
    state.lastRuntimeSec = runtime
    state.expiredAt = null
    state.expiredMaxRuntimeSec = null
    return {
      address,
      launch,
      binary: client.binary,
      key: client.key,
      publicKey: client.publicKey,
      remoteBinary: options.remoteBinary,
      maxRuntimeSec: runtime,
      startedAt,
      expiresAt: startedAt + runtime * 1000,
      label: options.label,
      launchOptions,
    }
  }

  /** Launch a fresh unit for `state`; resolves to the entry or throws. */
  const startFresh = (state, runRemote, options, runtime) => {
    state.phase = 'starting'
    const promise = launchFresh(state, runRemote, options, runtime)
    state.starting = promise
    promise.then(
      (entry) => {
        if (state.starting !== promise) return
        state.starting = null
        state.entry = entry
        state.phase = 'active'
        scheduleEntry(state, entry)
      },
      () => {
        if (state.starting !== promise) return
        state.starting = null
        state.entry = null
        state.phase = 'idle'
      },
    )
    return promise
  }

  const descriptor = (entry) => ({
    ...entry,
    unit: entry.launch.unit,
    remainingSec: Math.max(0, Math.ceil((entry.expiresAt - now()) / 1000)),
  })

  return {
    async ensure(machineKey, { holder, runRemote = defaultRunRemote, binary, key, remoteBinary, maxRuntimeSec: machineRuntime, label } = {}) {
      const state = ensureState(machineKey)
      if (state.starting) {
        const entry = await state.starting
        if (holder != null) state.holders.add(String(holder))
        return descriptor(entry)
      }
      if (state.entry && now() >= state.entry.expiresAt) markExpired(state)
      if (state.entry) {
        if (holder != null) state.holders.add(String(holder))
        return descriptor(state.entry)
      }
      if (typeof runRemote !== 'function') throw new Error('session tailcat has no remote command runner')
      const runtime = parseRuntime(machineRuntime, MAX_RUNTIME_SEC) ?? managerRuntime
      const options = {
        binary: String(binary || localBinary || 'tailcat'),
        key: String(key || localKey || ''),
        remoteBinary: String(remoteBinary || ''),
        label: typeof label === 'string' ? label.trim() : '',
      }
      const entry = await startFresh(state, runRemote, options, runtime)
      if (holder != null) state.holders.add(String(holder))
      return descriptor(entry)
    },

    /**
     * Renew the tunnel: stop the current unit (if any), launch a new one with a
     * new nonce/address and `requestedRuntimeSec` (1..10 years; defaults to the
     * previous entry's runtime or the manager default), preserving holders.
     * Works on an expired tunnel or with no live entry when connection options
     * are supplied. If launch fails the old entry is gone: holders stay and the
     * state returns to idle with a redacted error.
     */
    async renew(machineKey, { holder, runRemote, requestedRuntimeSec, maxRuntimeSec, binary, key, remoteBinary, label } = {}) {
      const state = ensureState(machineKey)
      const rawRuntime = requestedRuntimeSec !== undefined ? requestedRuntimeSec : maxRuntimeSec
      let explicitRuntime = null
      if (rawRuntime !== undefined) {
        explicitRuntime = parseRuntime(rawRuntime, MAX_RENEW_RUNTIME_SEC)
        if (explicitRuntime === null) {
          throw new Error(`invalid tailcat renewal runtime: expected an integer 1..${MAX_RENEW_RUNTIME_SEC}`)
        }
      }
      if (state.starting) { try { await state.starting } catch { /* previous start failed */ } }
      if (state.entry && now() >= state.entry.expiresAt) markExpired(state)
      const previous = state.entry
      const prevOptions = (previous && previous.launchOptions) || state.launchOptions || {
        binary: String(localBinary || 'tailcat'),
        key: String(localKey || ''),
        remoteBinary: '',
        label: '',
      }
      const runtime = explicitRuntime !== null
        ? explicitRuntime
        : (previous ? previous.maxRuntimeSec : (parseRuntime(state.lastRuntimeSec, MAX_RENEW_RUNTIME_SEC) ?? managerRuntime))
      const runner = (typeof runRemote === 'function' && runRemote) || state.runRemote || defaultRunRemote
      if (typeof runner !== 'function') throw new Error('session tailcat has no remote command runner')
      const options = {
        binary: String(binary || prevOptions.binary || localBinary || 'tailcat'),
        key: String(key || prevOptions.key || localKey || ''),
        remoteBinary: remoteBinary !== undefined ? String(remoteBinary || '') : String(prevOptions.remoteBinary || ''),
        label: label !== undefined ? String(label || '').trim() : String(prevOptions.label || ''),
      }
      if (previous) await stopTunnel(state)
      else cancelTimers(state)
      const entry = await startFresh(state, runner, options, runtime)
      if (holder != null) state.holders.add(String(holder))
      return descriptor(entry)
    },

    isActive(machineKey) {
      const state = tunnels.get(String(machineKey || ''))
      if (!state || !state.entry || state.phase !== 'active') return false
      if (now() >= state.entry.expiresAt) { markExpired(state); return false }
      return true
    },

    tunnelFor(machineKey) {
      const state = tunnels.get(String(machineKey || ''))
      if (!state || !state.entry || state.phase !== 'active') return null
      if (now() >= state.entry.expiresAt) { markExpired(state); return null }
      const entry = state.entry
      return {
        machineKey: state.machineKey,
        address: entry.address,
        port: 22,
        binary: entry.binary,
        key: entry.key,
        publicKey: entry.publicKey,
        unit: entry.launch.unit,
        startedAt: entry.startedAt,
        expiresAt: entry.expiresAt,
        remainingSec: Math.max(0, Math.ceil((entry.expiresAt - now()) / 1000)),
        maxRuntimeSec: entry.maxRuntimeSec,
      }
    },

    stateFor(machineKey) {
      const state = tunnels.get(String(machineKey || ''))
      if (!state) return { active: false, phase: 'idle', holders: 0, expiresAt: null, remainingSec: 0 }
      if (state.entry && now() >= state.entry.expiresAt) markExpired(state)
      if (!state.entry) {
        const phase = state.phase === 'starting' || state.phase === 'stopping'
          ? state.phase
          : (state.phase === 'expired' ? 'expired' : 'idle')
        return {
          active: false,
          phase,
          holders: state.holders.size,
          expiresAt: state.expiredAt ?? null,
          remainingSec: 0,
        }
      }
      const entry = state.entry
      return {
        active: state.phase === 'active',
        phase: state.phase === 'active' ? 'active' : state.phase,
        holders: state.holders.size,
        expiresAt: entry.expiresAt,
        remainingSec: Math.max(0, Math.ceil((entry.expiresAt - now()) / 1000)),
      }
    },

    holdersFor(machineKey) {
      const state = tunnels.get(String(machineKey || ''))
      return state ? [...state.holders] : []
    },

    /** Detach a holder from every tunnel without stopping any unit. */
    forgetHolder(holder) {
      const id = String(holder)
      const forgotten = []
      for (const state of tunnels.values()) {
        if (state.holders.delete(id)) forgotten.push(state.machineKey)
      }
      return forgotten
    },

    async release(holder, machineKey) {
      const state = tunnels.get(String(machineKey || ''))
      if (!state) return false
      if (state.starting) {
        try { await state.starting } catch { /* start failed; nothing to release */ }
      }
      if (state.phase === 'stopping') return false
      if (!state.entry) {
        if (holder != null) state.holders.delete(String(holder))
        return false
      }
      if (now() >= state.entry.expiresAt) {
        markExpired(state)
        if (holder != null) state.holders.delete(String(holder))
        return false
      }
      if (holder != null) state.holders.delete(String(holder))
      if (state.holders.size > 0) return false
      await stopTunnel(state)
      return true
    },

    async releaseHolder(holder) {
      const id = String(holder)
      const stopped = []
      for (const state of tunnels.values()) {
        if (state.starting) {
          try { await state.starting } catch { /* start failed; nothing to release */ }
        }
        if (!state.holders.has(id)) continue
        state.holders.delete(id)
        if (!state.entry) continue
        if (now() >= state.entry.expiresAt) { markExpired(state); continue }
        if (state.holders.size > 0) continue
        await stopTunnel(state)
        stopped.push(state.machineKey)
      }
      return stopped
    },

    async stopMachine(machineKey) {
      const state = tunnels.get(String(machineKey || ''))
      if (!state) return false
      if (state.starting) {
        try { await state.starting } catch { /* start failed; nothing to stop */ }
      }
      if (!state.entry) {
        cancelTimers(state)
        state.phase = 'idle'
        state.expiredAt = null
        state.expiredMaxRuntimeSec = null
        state.holders.clear()
        return false
      }
      state.holders.clear()
      await stopTunnel(state)
      return true
    },

    hasHolder(holder) {
      for (const state of tunnels.values()) {
        if (state.entry && state.holders.has(String(holder))) return true
      }
      return false
    },

    async stopAll() {
      const stopped = []
      for (const state of tunnels.values()) {
        if (state.starting) {
          try { await state.starting } catch { /* start failed; nothing to stop */ }
        }
        state.holders.clear()
        if (!state.entry) {
          cancelTimers(state)
          state.phase = 'idle'
          state.expiredAt = null
          state.expiredMaxRuntimeSec = null
          continue
        }
        await stopTunnel(state)
        stopped.push(state.machineKey)
      }
      return stopped
    },

    snapshot() {
      const machines = []
      for (const state of tunnels.values()) {
        if (state.entry && now() >= state.entry.expiresAt) markExpired(state)
        if (!state.entry) {
          if (state.phase === 'idle' && state.holders.size === 0) continue
          machines.push({
            machineKey: state.machineKey,
            phase: state.phase === 'starting' || state.phase === 'stopping'
              ? state.phase
              : (state.phase === 'expired' ? 'expired' : 'idle'),
            holders: state.holders.size,
            startedAt: null,
            expiresAt: state.expiredAt ?? null,
            remainingSec: 0,
            maxRuntimeSec: state.expiredMaxRuntimeSec ?? null,
          })
          continue
        }
        const entry = state.entry
        machines.push({
          machineKey: state.machineKey,
          phase: state.phase,
          holders: state.holders.size,
          startedAt: entry.startedAt,
          expiresAt: entry.expiresAt,
          remainingSec: Math.max(0, Math.ceil((entry.expiresAt - now()) / 1000)),
          maxRuntimeSec: entry.maxRuntimeSec,
        })
      }
      return {
        active: machines.some((m) => m.phase === 'active'),
        machines,
      }
    },
  }
}
