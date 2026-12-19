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

const DEFAULT_MAX_RUNTIME_SEC = 3600
const MAX_RUNTIME_SEC = 86400
const NODEKEY_RE = /^nodekey:[0-9a-f]{64}$/
const TAILCAT_ADDRESS_RE = /tcp[A-Za-z0-9_+/=-]{8,}/g
const NONCE_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/i
const REDACTED = '[redacted]'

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
  const runtime = Number.isInteger(Number(maxRuntimeSec)) && Number(maxRuntimeSec) >= 1 && Number(maxRuntimeSec) <= MAX_RUNTIME_SEC
    ? Number(maxRuntimeSec)
    : DEFAULT_MAX_RUNTIME_SEC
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
 * internal connect override. `release(holder, key)` stops the unit only when
 * the LAST holder leaves. `snapshot()` is the safe status view.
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
} = {}) {
  const baseNonce = assertNonce(nonce)
  const tunnels = new Map()

  const stateFor = (key) => {
    const k = String(key || '')
    if (!k) throw new Error('session tailcat needs a machine key')
    let state = tunnels.get(k)
    if (!state) {
      state = { machineKey: k, holders: new Set(), entry: null, starting: null, phase: 'idle', runRemote: null, stopRunner: null }
      tunnels.set(k, state)
    }
    return state
  }

  const run = async (state, fn, command) => {
    try {
      return await fn(command)
    } catch (error) {
      return { code: 1, stdout: '', stderr: String((error && error.message) || error) }
    }
  }

  const stopTunnel = async (state) => {
    const entry = state.entry
    if (!entry) return
    const runner = state.stopRunner || defaultRunStop || state.runRemote || defaultRunRemote
    state.entry = null
    state.phase = 'stopping'
    if (runner) {
      try {
        const stop = buildRemoteStop(entry.launch)
        const r = typeof runner === 'function'
          ? await runner(stop, { launch: entry.launch, machineKey: state.machineKey })
          : null
        void r
      } catch { /* best effort; RuntimeMaxSec bounds the remote */ }
    }
    state.phase = 'idle'
  }

  const start = (state, runRemote, options = {}) => {
    const machineNonce = `${baseNonce}-${shortKey(state.machineKey)}`
    const binary = String(options.binary || localBinary || 'tailcat')
    const key = String(options.key || localKey || '')
    const runtime = Number.isInteger(Number(options.maxRuntimeSec)) && Number(options.maxRuntimeSec) >= 1
      && Number(options.maxRuntimeSec) <= MAX_RUNTIME_SEC
      ? Number(options.maxRuntimeSec)
      : maxRuntimeSec
    const launchFor = async () => {
      const client = await ensureLocalClientKey(runLocal, { binary, key })
      const launch = buildRemoteLaunch({
        nonce: machineNonce,
        remoteBinary: String(options.remoteBinary || ''),
        localClientPublicKey: client.publicKey,
        maxRuntimeSec: runtime,
      })
      state.runRemote = runRemote
      state.stopRunner = defaultRunStop || runRemote
      const res = await runRemote(launch.command)
      const stdout = String((res && res.stdout) || '')
      const stderr = String((res && res.stderr) || '')
      const address = extractTailcatAddress(stdout) || extractTailcatAddress(stderr)
      if (!res || res.code !== 0 || !address) {
        state.entry = { launch }
        await stopTunnel(state)
        state.entry = null
        const detail = (res && res.code !== 0)
          ? `tailcat launch failed (exit ${res.code}): ${stderr || stdout || 'no output'}`
          : `tailcat launch returned no valid address: ${redactTailcatText(stdout || stderr, address)}`
        throw new Error(redactTailcatText(detail, address))
      }
      return { address, launch, binary: client.binary, key: client.key, publicKey: client.publicKey }
    }
    const promise = launchFor().catch((error) => {
      state.phase = 'idle'
      const known = state.entry && state.entry.launch
      void known
      throw error
    })
    state.phase = 'starting'
    state.starting = promise
    promise.then(
      (entry) => {
        if (state.starting === promise) {
          state.starting = null
          state.phase = 'active'
          state.entry = entry
        }
      },
      () => { if (state.starting === promise) state.starting = null },
    )
    return promise
  }

  return {
    async ensure(machineKey, { holder, runRemote = defaultRunRemote, binary, key, remoteBinary, maxRuntimeSec: machineRuntime } = {}) {
      const state = stateFor(machineKey)
      if (state.starting) {
        const entry = await state.starting
        state.entry = state.entry || entry
        if (holder != null) state.holders.add(String(holder))
        return { ...entry, unit: entry.launch.unit }
      }
      if (state.entry) {
        if (holder != null) state.holders.add(String(holder))
        return { ...state.entry, unit: state.entry.launch.unit }
      }
      if (typeof runRemote !== 'function') throw new Error('session tailcat has no remote command runner')
      const entry = await start(state, runRemote, { binary, key, remoteBinary, maxRuntimeSec: machineRuntime })
      state.entry = entry
      state.phase = 'active'
      state.starting = null
      if (holder != null) state.holders.add(String(holder))
      return { ...entry, unit: entry.launch.unit }
    },

    isActive(machineKey) {
      const state = tunnels.get(String(machineKey || ''))
      return !!(state && state.entry && state.phase === 'active')
    },

    tunnelFor(machineKey) {
      const state = tunnels.get(String(machineKey || ''))
      if (!state || !state.entry) return null
      return {
        machineKey: state.machineKey,
        address: state.entry.address,
        port: 22,
        binary: state.entry.binary,
        key: state.entry.key,
        publicKey: state.entry.publicKey,
        unit: state.entry.launch.unit,
      }
    },

    stateFor(machineKey) {
      const state = tunnels.get(String(machineKey || ''))
      if (!state) return { active: false, phase: 'idle', holders: 0 }
      return { active: !!state.entry && state.phase === 'active', phase: state.phase, holders: state.holders.size }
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
      if (holder != null) state.holders.delete(String(holder))
      if (state.holders.size > 0) return false
      await stopTunnel(state)
      if (state.starting === null && !state.entry) state.phase = 'idle'
      return true
    },

    async releaseHolder(holder) {
      const stopped = []
      for (const state of tunnels.values()) {
        if (state.starting) { try { await state.starting } catch { /* start failed; nothing to release */ } }
        if (!state.entry || !state.holders.has(String(holder))) continue
        state.holders.delete(String(holder))
        if (state.holders.size > 0) continue
        await stopTunnel(state)
        stopped.push(state.machineKey)
      }
      return stopped
    },

    async stopMachine(machineKey) {
      const state = tunnels.get(String(machineKey || ''))
      if (!state) return false
      if (state.starting) { try { await state.starting } catch { /* start failed; nothing to release */ } }
      if (!state.entry) return false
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
        if (!state.entry) continue
        state.holders.clear()
        await stopTunnel(state)
        stopped.push(state.machineKey)
      }
      return stopped
    },

    snapshot() {
      const machines = []
      for (const state of tunnels.values()) {
        if (!state.entry && state.phase === 'idle' && state.holders.size === 0) continue
        machines.push({ machineKey: state.machineKey, phase: state.phase, holders: state.holders.size })
      }
      return {
        active: machines.some((m) => m.phase === 'active'),
        machines,
      }
    },
  }
}
