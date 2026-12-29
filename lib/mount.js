// rw_mount — one-way remote directory mounting over tailcat.
//
// The ORCHESTRATOR (this machine) serves one local directory over a tailcat
// SFTP endpoint (`tailcat serve --json files --files=<dir>:rw`), and the
// REMOTE machine mounts that endpoint with sshfs through a private ProxyCommand
// script. The direction is fixed by construction: the remote FUSE mount can
// only read/write the local directory the orchestrator chose to serve. There is
// no remote→local mount path; an agent that needs to act on remote files uses
// the dedicated remote tools (rw_read_file / rw_write_file / rw_exec / ...).
//
// Security: the tailcat listen address is a bearer credential. It is held only
// in the manager's in-memory record and inside the remote private proxy script
// (mode 700 under `$HOME/.cache/dsh-remote/mount-<id>/`); tool output, status,
// list, errors and audit lines are redacted of the exact address and of every
// `tcp...` token.

import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

const require_ = createRequire(import.meta.url)
const { quotePosix, posixViaSh } = require_('./posix-shell.cjs')

export const DEFAULT_LOCAL_BINARY = 'tailcat'
export const DEFAULT_REMOTE_BINARY = '$HOME/.local/bin/tailcat'
export const DEFAULT_REMOTE_KEY = 'client-default'
export const MAX_MOUNT_NAME_LEN = 40
export const DEFAULT_ADDRESS_TIMEOUT_MS = 20000

const NODEKEY_RE = /^nodekey:[0-9a-f]{64}$/
const NODEKEY_TOKEN_RE = /nodekey:[0-9a-f]{64}/
const ADDRESS_RE = /^tcp[A-Za-z0-9_+/=-]{8,}$/
const TAILCAT_ADDRESS_RE = /tcp[A-Za-z0-9_+/=-]{8,}/g
const NONCE_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/i
const KEY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
const PROXY_HEREDOC = 'DSH_REMOTE_MOUNT_PROXY'
const REDACTED = '[redacted]'

/** Redact the bearer address and any tcp token from user-visible text. */
export function redactMountText(text, address = '') {
  let s = String(text == null ? '' : text)
  const exact = String(address || '')
  if (exact) s = s.split(exact).join(REDACTED)
  return s.replace(TAILCAT_ADDRESS_RE, REDACTED)
}

/**
 * True when a `source` value names a REMOTE path (user@host:/path, host:/path,
 * //host/share, ssh://...) instead of a local orchestrator directory. The
 * mount is one-way: a remote source is refused and steered to the dedicated
 * remote tools.
 */
export function isRemoteLookingSource(source) {
  const s = String(source == null ? '' : source).trim()
  if (!s) return false
  if (/^ssh:\/\//i.test(s) || /^sftp:\/\//i.test(s) || /^scp:\/\//i.test(s)) return true
  if (/^\/\/[^/]+/.test(s)) return true
  if (/^\\\\[^\\]+/.test(s)) return true
  // `host:/path` or `user@host:/path` (but not a Windows drive path `C:\...`).
  if (/^(?:[^@/\\\s]+@)?[^@/\\\s:]+:\//.test(s)) return true
  if (/^(?:[^@/\\\s]+@)?[^@/\\\s:]+:~/.test(s)) return true
  // `host:relative` style (scp-like) only when it has no drive-letter or slash.
  if (/^(?:[^@/\\\s]+@)?[^@/\\\s:]+:[^/\\:]/.test(s) && !/^[A-Za-z]:[\\/]/.test(s)) return true
  return false
}

/** Error for a source argument spelled as a remote path, or null when local. */
export function mountSourceError(source) {
  if (!isRemoteLookingSource(source)) return null
  return new Error(
    'rw_mount: direction="push" (the default) needs a LOCAL source directory on this orchestrator, not a remote path. '
    + 'To mount a remote directory here, call rw_mount with direction="pull", source=<remote absolute dir>, target=<local dir>. '
    + 'To work on remote files without mounting, use rw_read_file / rw_write_file / rw_exec (or rw_list_dir / rw_stat / rw_edit / rw_download / rw_upload).',
  )
}

/** Validate a remote POSIX target directory; null when acceptable. */
export function mountTargetError(target) {
  const raw = typeof target === 'string' ? target : ''
  const trimmed = raw.trim()
  if (!trimmed) return new Error('rw_mount: target must be an absolute POSIX directory path (for example /srv/shared)')
  if (/^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('~') || trimmed.startsWith('//') || trimmed.startsWith('\\\\')) {
    return new Error('rw_mount: target must be an absolute POSIX directory path on the remote machine (for example /srv/shared)')
  }
  if (!trimmed.startsWith('/')) {
    return new Error('rw_mount: target must be an absolute POSIX directory path on the remote machine (for example /srv/shared)')
  }
  if (trimmed.split('/').includes('..')) return new Error('rw_mount: target must not contain ".." path segments')
  if (/[\0-\x1f\x7f]/.test(trimmed)) return new Error('rw_mount: target must not contain control characters or newlines')
  return null
}

/** Safe mount id (also used as the remote private directory suffix), or ''. */
export function normalizeMountName(value) {
  const s = String(value == null ? '' : value).trim()
  if (!s || s.length > MAX_MOUNT_NAME_LEN) return ''
  return NONCE_RE.test(s) ? s : ''
}

function assertAddress(address) {
  const a = String(address || '')
  if (!ADDRESS_RE.test(a)) throw new Error('rw_mount: invalid tailcat listen address (redacted)')
  return a
}

function assertKeyName(key) {
  const k = String(key || '')
  if (!KEY_NAME_RE.test(k) || k.includes('..')) throw new Error(`rw_mount: invalid tailcat key name: ${k}`)
  return k
}

function assertNodekey(pubkey) {
  const p = String(pubkey || '').trim()
  if (!NODEKEY_RE.test(p)) throw new Error('rw_mount: invalid tailcat public key (expected nodekey:<64 hex>)')
  return p
}

function remoteKeyName(key) {
  return String(key == null ? '' : key).trim() || DEFAULT_REMOTE_KEY
}

/**
 * Local tailcat server argv. Flags precede the positional service list because
 * tailcat parses `--key`/`--allow`/`--files` as server flags; `:ro`/`:rw`
 * selects the SFTP filesystem mode.
 */
export function buildLocalServeArgs({ source, remotePublicKey, readOnly = false } = {}) {
  const pubkey = assertNodekey(remotePublicKey)
  const src = String(source || '')
  if (!src) throw new Error('rw_mount: source is required')
  return [
    'serve',
    '--json',
    `--allow=${pubkey}`,
    `--files=${src}:${readOnly ? 'ro' : 'rw'}`,
    'files',
  ]
}

/**
 * Remote script that makes sure the mount client key exists and prints its
 * public nodekey. `genkey --client` prints an error to stderr but exits 1 when
 * the key already exists; that is tolerated and `printpub` is the authority.
 */
export function buildRemoteKeyScript({ binary = '', key = '' } = {}) {
  const name = assertKeyName(remoteKeyName(key))
  const custom = String(binary || '').trim()
  const binLine = custom ? `bin=${quotePosix(custom)}` : 'bin="$HOME/.local/bin/tailcat"'
  const script = [
    'umask 077',
    binLine,
    `out=$("$bin" genkey --client --key=${name} 2>&1)`,
    'rc=$?',
    'case "$out" in',
    '  *"already exists"*) ;;',
    '  *) if [ "$rc" -ne 0 ]; then printf \'%s\\n\' "$out" >&2; exit "$rc"; fi ;;',
    'esac',
    `pub=$("$bin" --key=${name} printpub 2>&1) || { printf '%s\\n' "$pub" >&2; exit 1; }`,
    `printf '%s\\n' "$pub"`,
  ].join('\n')
  return { script, command: posixViaSh(script), binary: custom || DEFAULT_REMOTE_BINARY, key: name }
}

/**
 * The private ProxyCommand script written on the remote. OpenSSH runs it via
 * its interpreter directly, so the address appears only inside this mode-700
 * file inside the mount's private directory.
 */
export function buildProxyScript({ binary = '', key = '', address, port = 22 } = {}) {
  const addr = assertAddress(address)
  const p = Number(port) || 22
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('rw_mount: invalid tailcat port')
  const name = String(key || '').trim()
  if (name) assertKeyName(name)
  const bin = String(binary || '').trim() || DEFAULT_REMOTE_BINARY
  const binToken = bin.startsWith('$HOME/') ? `"${bin}"` : quotePosix(bin)
  const argv = [binToken]
  if (name) argv.push(quotePosix(`--key=${name}`))
  argv.push(quotePosix(addr), quotePosix(String(p)))
  return ['#!/bin/sh', 'umask 077', `exec ${argv.join(' ')}`, ''].join('\n')
}

/**
 * Remote script that mounts the orchestrator directory at `target` via sshfs.
 * The address is written to the private proxy script through a heredoc; it
 * never appears in argv, echo output or stderr. sshfs is found on PATH or
 * extracted from a downloaded `sshfs` package into `$HOME/.cache/dsh-remote`.
 */
export function buildRemoteMountScript({
  nonce, target, address, binary = '', key = '', port = 22, readOnly = false,
} = {}) {
  const id = normalizeMountName(nonce)
  if (!id) throw new Error('rw_mount: invalid mount name for the remote private directory')
  const targetErr = mountTargetError(target)
  if (targetErr) throw targetErr
  const tgt = String(target).trim()
  const addr = assertAddress(address)
  const remoteBin = String(binary || '').trim() || DEFAULT_REMOTE_BINARY
  const name = remoteKeyName(key)
  const proxyBody = buildProxyScript({ binary: remoteBin, key: name, address: addr, port }).replace(/\n$/, '')
  const dir = `$HOME/.cache/dsh-remote/mount-${id}`
  const proxyPath = `${dir}/proxy.sh`
  const targetQ = quotePosix(tgt)
  const mountOpts = `BatchMode=yes,StrictHostKeyChecking=no,UserKnownHostsFile=/dev/null,LogLevel=ERROR,reconnect,idmap=user`
  const script = [
    'umask 077',
    `dir="${dir}"`,
    'rm -rf "$dir"',
    'mkdir -p "$dir"',
    `cat > "$dir/proxy.sh" <<'${PROXY_HEREDOC}'`,
    proxyBody,
    PROXY_HEREDOC,
    'chmod 700 "$dir/proxy.sh"',
    `if [ -e ${targetQ} ] && [ ! -d ${targetQ} ]; then echo ${quotePosix(`rw_mount: target ${tgt} exists and is not a directory`)} >&2; rm -rf "$dir"; exit 1; fi`,
    `mkdir -p ${targetQ} || { echo ${quotePosix(`rw_mount: could not create target ${tgt}`)} >&2; rm -rf "$dir"; exit 1; }`,
    `if mountpoint -q ${targetQ} 2>/dev/null; then echo ${quotePosix(`rw_mount: target ${tgt} is already mounted`)} >&2; rm -rf "$dir"; exit 1; fi`,
    'install_sshfs() {',
    '  if [ "$(id -u)" = 0 ]; then s=""; elif sudo -n true >/dev/null 2>&1; then s="sudo -n"; else return 1; fi',
    '  if command -v apt-get >/dev/null 2>&1; then $s apt-get install -y sshfs',
    '  elif command -v dnf >/dev/null 2>&1; then $s dnf install -y fuse-sshfs',
    '  elif command -v apk >/dev/null 2>&1; then $s apk add sshfs',
    '  elif command -v pacman >/dev/null 2>&1; then $s pacman -S --noconfirm sshfs',
    '  elif command -v zypper >/dev/null 2>&1; then $s zypper -n install sshfs',
    '  else return 1; fi',
    '}',
    'sshfs_bin="$(command -v sshfs 2>/dev/null || true)"',
    'if [ -z "$sshfs_bin" ]; then install_sshfs >/dev/null 2>&1 || true; sshfs_bin="$(command -v sshfs 2>/dev/null || true)"; fi',
    'if [ -z "$sshfs_bin" ]; then',
    '  cache="$HOME/.cache/dsh-remote/sshfs"',
    '  if [ ! -x "$cache/root/usr/bin/sshfs" ]; then',
    '    tmp="$cache-download-$$"',
    '    rm -rf "$tmp"',
    '    mkdir -p "$tmp"',
    '    if ( cd "$tmp" && apt-get download sshfs >/dev/null 2>&1 ); then',
    '      deb="$(ls "$tmp"/*.deb 2>/dev/null | head -n 1)"',
    '      if [ -n "$deb" ]; then dpkg-deb -x "$deb" "$cache/root" >/dev/null 2>&1 || true; fi',
    '    fi',
    '    rm -rf "$tmp"',
    '  fi',
    '  sshfs_bin="$cache/root/usr/bin/sshfs"',
    'fi',
    'if [ ! -x "$sshfs_bin" ]; then',
    `  echo ${quotePosix('rw_mount: sshfs is not available on the remote machine; install sshfs or make apt-get download sshfs work, or retry with direction="pull" to mount a remote directory locally via this machine\'s sshfs')} >&2`,
    '  rm -rf "$dir"',
    '  exit 1',
    'fi',
    `"$sshfs_bin" 'virt@dummy:/' ${targetQ} -o "ProxyCommand=${proxyPath},${mountOpts}"`,
    'rc=$?',
    'if [ "$rc" -ne 0 ]; then',
    `  echo ${quotePosix(`rw_mount: sshfs failed to mount ${tgt}`)} >&2`,
    `  fusermount3 -u ${targetQ} >/dev/null 2>&1 || true`,
    '  rm -rf "$dir"',
    '  exit "$rc"',
    'fi',
    `if ! mountpoint -q ${targetQ} 2>/dev/null; then`,
    `  echo ${quotePosix(`rw_mount: sshfs did not mount ${tgt}`)} >&2`,
    `  fusermount3 -u ${targetQ} >/dev/null 2>&1 || true`,
    '  rm -rf "$dir"',
    '  exit 1',
    'fi',
    `echo ${quotePosix(`mounted ${tgt}`)}`,
  ].join('\n')
  return { script, command: posixViaSh(script), dir, proxyPath, id, target: tgt, readOnly: !!readOnly }
}

/**
 * Remote script that serves `source` over tailcat so this orchestrator can pull
 * it. The server runs detached; a FIFO hands its listen address back through a
 * blocking read (no sleep, no polling). The address is printed once on stdout
 * as DSH_PULL_ADDR and is never written to a log.
 */
export function buildRemotePullServeScript({ nonce, source, localPubkey, binary = '', readOnly = false } = {}) {
  const id = normalizeMountName(nonce)
  if (!id) throw new Error('rw_mount: invalid mount name for the remote private directory')
  const src = String(source == null ? '' : source).trim()
  if (!src.startsWith('/') || /[\0-\x1f\x7f]/.test(src) || src.split('/').includes('..')) {
    throw new Error('rw_mount: pull source must be an absolute POSIX directory on the remote machine (for example /srv/data)')
  }
  const pub = assertNodekey(localPubkey)
  const bin = String(binary || '').trim() || DEFAULT_REMOTE_BINARY
  const binToken = bin.startsWith('$HOME/') ? `"${bin}"` : quotePosix(bin)
  const dir = `$HOME/.cache/dsh-remote/pull-${id}`
  const script = [
    'umask 077',
    `dir="${dir}"`,
    'rm -rf "$dir"',
    'mkdir -p "$dir"',
    `if [ ! -d ${quotePosix(src)} ]; then echo ${quotePosix(`rw_mount: remote source ${src} is not a directory`)} >&2; rm -rf "$dir"; exit 1; fi`,
    'mkfifo "$dir/out"',
    `nohup ${binToken} serve --json --allow=${pub} --files=${quotePosix(`${src}:${readOnly ? 'ro' : 'rw'}`)} files > "$dir/out" 2>&1 < /dev/null &`,
    'echo $! > "$dir/pid"',
    'addr=""',
    'while IFS= read -r line; do',
    '  addr="$(printf \'%s\\n\' "$line" | grep -o \'tcp[A-Za-z0-9_+/=-]\\{8,\\}\' | head -n1)"',
    '  [ -n "$addr" ] && break',
    'done < "$dir/out"',
    `if [ -z "$addr" ]; then kill "$(cat "$dir/pid")" 2>/dev/null; rm -rf "$dir"; echo ${quotePosix('rw_mount: remote tailcat server printed no listen address')} >&2; exit 1; fi`,
    'cat "$dir/out" > "$dir/serve.log" 2>/dev/null &',
    'printf \'DSH_PULL_ADDR=%s\\n\' "$addr"',
  ].join('\n')
  return { script, command: posixViaSh(script), dir, id }
}

/** Remote script that stops a pull server and removes its private directory. */
export function buildRemotePullStopScript({ nonce = '' } = {}) {
  const id = normalizeMountName(nonce)
  if (!id) throw new Error('rw_mount: invalid mount name for the remote private directory')
  const dir = `$HOME/.cache/dsh-remote/pull-${id}`
  const script = [
    `dir="${dir}"`,
    'if [ -f "$dir/pid" ]; then kill "$(cat "$dir/pid")" 2>/dev/null || true; fi',
    'rm -rf "$dir"',
    `echo ${quotePosix(`stopped pull-${id}`)}`,
  ].join('\n')
  return { script, command: posixViaSh(script), dir }
}

/** argv for the orchestrator's user-space sshfs: remote dir through the local tailcat proxy. */
export function buildPullSshfsArgs({ target, proxyPath, readOnly = false } = {}) {
  const tgt = String(target == null ? '' : target).trim()
  if (!tgt) throw new Error('rw_mount: target is required — the LOCAL directory to mount on')
  const opts = `ProxyCommand=${proxyPath},BatchMode=yes,StrictHostKeyChecking=no,UserKnownHostsFile=/dev/null,LogLevel=ERROR,reconnect,idmap=user`
  const args = ['dummy:/', tgt, '-o', opts]
  if (readOnly) args.push('-o', 'ro')
  return args
}

/** argv that detaches a local sshfs mount. */
export function buildLocalUnmountArgs({ target } = {}) {
  const tgt = String(target == null ? '' : target).trim()
  if (!tgt) throw new Error('rw_mount: target is required — the LOCAL directory to unmount')
  return ['-u', tgt]
}

/** Remote script that detaches `target` and removes the private mount dir. */
export function buildRemoteUnmountScript({ nonce = '', target } = {}) {
  const targetErr = mountTargetError(target)
  if (targetErr) throw targetErr
  const tgt = String(target).trim()
  const targetQ = quotePosix(tgt)
  const id = normalizeMountName(nonce)
  const dir = id ? `$HOME/.cache/dsh-remote/mount-${id}` : ''
  const lines = [
    'umask 077',
    id ? `dir="${dir}"` : 'dir=""',
    `if mountpoint -q ${targetQ} 2>/dev/null; then`,
    `  fusermount3 -u ${targetQ} >/dev/null 2>&1 || umount ${targetQ} >/dev/null 2>&1 || {`,
    `    echo ${quotePosix(`rw_mount: failed to unmount ${tgt}`)} >&2`,
    '    exit 1',
    '  }',
    'else',
    `  fusermount3 -u ${targetQ} >/dev/null 2>&1 || true # it is not an error when the target is already unmounted`,
    'fi',
    '[ -n "$dir" ] && rm -rf "$dir"',
    `echo ${quotePosix(`unmounted ${tgt}`)}`,
  ]
  const script = lines.join('\n')
  return { script, command: posixViaSh(script), dir, target: tgt }
}

/** Remote script that prints `mounted <target>` / `not-mounted <target>`. */
export function buildRemoteStatusScript({ mounts, target, id = '' } = {}) {
  const list = Array.isArray(mounts)
    ? mounts
    : (target ? [{ id, target }] : [])
  const lines = ['umask 077']
  for (const m of list) {
    const err = mountTargetError(m && m.target)
    if (err) throw err
    const tgt = String(m.target).trim()
    const targetQ = quotePosix(tgt)
    lines.push(`if mountpoint -q ${targetQ} 2>/dev/null; then echo ${quotePosix(`mounted ${tgt}`)}; else echo ${quotePosix(`not-mounted ${tgt}`)}; fi`)
  }
  const script = lines.join('\n')
  return { script, command: posixViaSh(script) }
}

/** Parse the status script output into `{ [mountId]: boolean }`. */
export function parseMountStatus(text, mounts = []) {
  const byTarget = new Map()
  for (const line of String(text || '').split('\n')) {
    const m = /^(mounted|not-mounted) (.*)$/.exec(line.trim())
    if (m) byTarget.set(m[2], m[1] === 'mounted')
  }
  const out = {}
  for (const m of Array.isArray(mounts) ? mounts : []) {
    const tgt = String((m && m.target) || '').trim()
    out[m.id] = byTarget.get(tgt) === true
  }
  return out
}

function expandLocalSource(source) {
  const raw = String(source == null ? '' : source).trim()
  if (!raw || raw === '~') return raw === '~' ? homedir() : raw
  if (raw.startsWith('~/')) return path.join(homedir(), raw.slice(2))
  return raw
}

function defaultNonce() {
  return randomBytes(6).toString('hex')
}

/**
 * Lifecycle manager for one-way mounts. Adapters are injected so the pure
 * behaviour is unit-testable and the main plugin supplies the real SSH/tailcat
 * implementations.
 *
 * @param {object} adapters
 * @param {() => string} [adapters.localBinary]
 * @param {() => Promise<string>} [adapters.ensureLocalBinary]
 * @param {() => string} [adapters.localKey]
 * @param {() => string} [adapters.remoteBinary]
 * @param {(opts: {machineKey: string, label: string, binary: string}) => Promise<string>} [adapters.ensureRemoteBinary]
 * @param {() => string} [adapters.remoteKey]
 * @param {(opts: {command: string, args: string[], onAddress: Function, onExit: Function}) => {child?: object, error?: Error}} adapters.spawnServe
 * @param {(command: string, meta: {machineKey: string, label: string}) => Promise<{code: number, stdout?: string, stderr?: string}>} adapters.runRemote
 * @param {(p: string) => boolean} [adapters.localSourceExists]
 * @param {(p: string) => boolean} [adapters.localSourceIsDir]
 * @param {(p: string) => string} [adapters.expandSource]
 * @param {() => string} [adapters.nonce]
 * @param {() => number} [adapters.now]
 * @param {number} [adapters.addressTimeoutMs]
 */
export function createMountManager(adapters = {}) {
  const localBinaryOf = typeof adapters.localBinary === 'function' ? adapters.localBinary : () => DEFAULT_LOCAL_BINARY
  const ensureLocalBinaryOf = typeof adapters.ensureLocalBinary === 'function' ? adapters.ensureLocalBinary : async () => localBinaryOf()
  const localKeyOf = typeof adapters.localKey === 'function' ? adapters.localKey : () => ''
  const remoteBinaryOf = typeof adapters.remoteBinary === 'function' ? adapters.remoteBinary : () => DEFAULT_REMOTE_BINARY
  const ensureRemoteBinaryOf = typeof adapters.ensureRemoteBinary === 'function' ? adapters.ensureRemoteBinary : async () => remoteBinaryOf()
  const remoteKeyOf = typeof adapters.remoteKey === 'function' ? adapters.remoteKey : () => DEFAULT_REMOTE_KEY
  const spawnServe = adapters.spawnServe
  const runRemote = adapters.runRemote
  const sourceExists = typeof adapters.localSourceExists === 'function' ? adapters.localSourceExists : (p) => existsSync(p)
  const sourceIsDir = typeof adapters.localSourceIsDir === 'function' ? adapters.localSourceIsDir : (p) => { try { return statSync(p).isDirectory() } catch { return false } }
  const expandSource = typeof adapters.expandSource === 'function' ? adapters.expandSource : expandLocalSource
  const localRun = adapters.localRun
  const writePrivateFile = adapters.writePrivateFile
  const localSshfsOf = typeof adapters.localSshfs === 'function' ? adapters.localSshfs : () => 'sshfs'
  const localProxyPathOf = typeof adapters.localProxyPath === 'function'
    ? adapters.localProxyPath
    : (id) => path.join(homedir(), '.cache', 'dsh-remote', `pull-${id}`, 'proxy.sh')
  const makeNonce = typeof adapters.nonce === 'function' ? adapters.nonce : defaultNonce
  const now = typeof adapters.now === 'function' ? adapters.now : () => Date.now()
  const addressTimeoutMs = Number(adapters.addressTimeoutMs) > 0 ? Number(adapters.addressTimeoutMs) : DEFAULT_ADDRESS_TIMEOUT_MS
  const mounts = new Map()

  const descriptor = (rec) => ({
    id: rec.id,
    machineKey: rec.machineKey,
    label: rec.label,
    direction: rec.direction || 'push',
    source: rec.source,
    target: rec.target,
    readOnly: rec.readOnly,
    state: rec.state,
    createdAt: rec.createdAt,
  })

  const fail = (message, address = '') => new Error(redactMountText(message, address))

  const killLocal = (rec) => {
    const child = rec && rec.child
    if (!child) return
    try { if (!child.killed) child.kill('SIGTERM') } catch { /* already gone */ }
    rec.child = null
  }

  const remoteCall = async (command, meta) => {
    if (typeof runRemote !== 'function') throw new Error('rw_mount: no remote command runner is configured')
    const res = await runRemote(command, meta)
    return {
      code: res && Number.isInteger(res.code) ? res.code : (res && res.code ? Number(res.code) : 1),
      stdout: String((res && res.stdout) || ''),
      stderr: String((res && res.stderr) || ''),
    }
  }

  const runUnmountRemote = async (rec, { required = false } = {}) => {
    try {
      const res = await remoteCall(buildRemoteUnmountScript({ nonce: rec.id, target: rec.target }).command, { machineKey: rec.machineKey, label: rec.label })
      if (required && res.code !== 0) {
        throw fail(`rw_mount: failed to unmount ${rec.target} on ${rec.label}: ${res.stderr || res.stdout || `exit ${res.code}`}`, rec.address)
      }
    } catch (error) {
      if (required) throw error
    }
  }

  const resolveRemotePublicKey = async ({ machineKey, label, binary = remoteBinaryOf() }) => {
    const keyScript = buildRemoteKeyScript({ binary, key: remoteKeyOf() })
    const res = await remoteCall(keyScript.command, { machineKey, label })
    const match = NODEKEY_TOKEN_RE.exec(res.stdout) || NODEKEY_TOKEN_RE.exec(res.stderr)
    if (res.code !== 0 || !match) {
      throw fail(`rw_mount: could not resolve the remote tailcat client public key on ${label} (expected a nodekey public key; check mountRemoteBinary / mountRemoteKey): ${res.stderr || res.stdout || `exit ${res.code}`}`)
    }
    return match[0]
  }

  const startLocalServer = async ({ command, args }) => {
    if (typeof spawnServe !== 'function') throw new Error('rw_mount: no local server spawner is configured')
    let resolveAddress
    let rejectAddress
    const addressReady = new Promise((resolve, reject) => { resolveAddress = resolve; rejectAddress = reject })
    let settled = false
    let child = null
    let timer = null
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      fn(value)
    }
    const onAddress = (address) => finish(resolveAddress, address)
    const onExit = (info) => finish(rejectAddress, fail(`rw_mount: local tailcat server exited before printing an address: ${(info && (info.reason || info.error)) || 'exited'}`))
    try {
      const spawned = spawnServe({ command, args, onAddress, onExit })
      if (spawned && spawned.error) throw spawned.error
      child = spawned && spawned.child
      timer = setTimeout(() => finish(rejectAddress, fail(`rw_mount: local tailcat server did not print a listen address within ${addressTimeoutMs}ms`)), addressTimeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
      const address = await addressReady
      if (!ADDRESS_RE.test(String(address || ''))) throw fail('rw_mount: local tailcat server returned an invalid listen address (redacted)')
      return { child, address: String(address) }
    } catch (error) {
      if (child) { try { if (!child.killed) child.kill('SIGTERM') } catch { /* gone */ } }
      throw error instanceof Error ? error : fail(String(error))
    }
  }

  const mount = async ({ machineKey, label, source, target, readOnly = false } = {}) => {
    const mk = String(machineKey || '')
    const machineLabelText = String(label || '').trim() || 'the remote machine'
    if (!mk) throw new Error('rw_mount: no target machine resolved — call rw_connect (or use a remote-bound session) first')
    const rawSource = String(source == null ? '' : source).trim()
    if (!rawSource) throw new Error('rw_mount: source is required — the LOCAL orchestrator directory to share')
    const sourceErr = mountSourceError(rawSource)
    if (sourceErr) throw sourceErr
    const expanded = String(expandSource(rawSource) || '')
    if (isRemoteLookingSource(expanded)) throw mountSourceError(expanded)
    if (!expanded) throw new Error('rw_mount: source is required — the LOCAL orchestrator directory to share')
    if (!sourceExists(expanded)) throw new Error(`rw_mount: local source directory not found: ${rawSource}`)
    if (!sourceIsDir(expanded)) throw new Error(`rw_mount: local source is not a directory: ${rawSource}`)
    const targetErr = mountTargetError(target)
    if (targetErr) throw targetErr
    const tgt = String(target).trim()

    for (const rec of mounts.values()) {
      if (rec.machineKey !== mk) continue
      if (rec.target === tgt && rec.source === expanded && rec.readOnly === !!readOnly) return descriptor(rec)
      if (rec.target === tgt) {
        throw new Error(`rw_mount: target ${tgt} is already a mount on ${machineLabelText} (source ${rec.source}); unmount it first`)
      }
      if (rec.source === expanded) {
        throw new Error(`rw_mount: local source ${rawSource} is already mounted at ${rec.target} on ${machineLabelText}; unmount it first`)
      }
    }

    const localBinary = String(await ensureLocalBinaryOf() || localBinaryOf() || DEFAULT_LOCAL_BINARY).trim()
    const remoteBinary = String(await ensureRemoteBinaryOf({ machineKey: mk, label: machineLabelText, binary: remoteBinaryOf() }) || remoteBinaryOf() || DEFAULT_REMOTE_BINARY).trim()
    const remotePublicKey = await resolveRemotePublicKey({ machineKey: mk, label: machineLabelText, binary: remoteBinary })

    let id = normalizeMountName(makeNonce())
    if (!id) throw new Error('rw_mount: could not generate a mount id')
    for (let attempt = 0; mounts.has(id); attempt++) {
      if (attempt >= 100) throw new Error('rw_mount: could not generate a unique mount id')
      id = normalizeMountName(makeNonce())
      if (!id) throw new Error('rw_mount: could not generate a mount id')
    }
    if (!id) throw new Error('rw_mount: could not generate a unique mount id')

    const localKey = String(localKeyOf() || '').trim()
    const serveArgs = buildLocalServeArgs({ source: expanded, remotePublicKey, readOnly: !!readOnly })
    // `--key` is a server-mode flag and must precede the positional services.
    const args = localKey ? ['serve', '--json', `--key=${localKey}`, ...serveArgs.slice(1)] : serveArgs
    const started = await startLocalServer({ command: localBinary, args })

    const rec = {
      id,
      machineKey: mk,
      label: machineLabelText,
      source: expanded,
      target: tgt,
      readOnly: !!readOnly,
      state: 'mounting',
      createdAt: now(),
      child: started.child,
      address: started.address,
    }

    try {
      const mountScript = buildRemoteMountScript({
        nonce: id,
        target: tgt,
        address: rec.address,
        binary: remoteBinary,
        key: remoteKeyOf(),
        port: 22,
        readOnly: !!readOnly,
      })
      const res = await remoteCall(mountScript.command, { machineKey: mk, label: machineLabelText })
      if (res.code !== 0 || !res.stdout.includes(`mounted ${tgt}`)) {
        throw fail(`rw_mount: mounting ${rawSource} at ${tgt} on ${machineLabelText} failed: ${res.stderr || res.stdout || `exit ${res.code}`}`, rec.address)
      }
    } catch (error) {
      killLocal(rec)
      await runUnmountRemote(rec, { required: false })
      const message = error instanceof Error ? error.message : String(error)
      throw fail(message.startsWith('rw_mount:') ? message : `rw_mount: mounting ${rawSource} at ${tgt} on ${machineLabelText} failed: ${message}`, rec.address)
    }
    rec.state = 'mounted'
    mounts.set(id, rec)
    return descriptor(rec)
  }

  /**
   * Pull: the REMOTE directory `source` is served by a remote tailcat server and
   * mounted on this orchestrator at the LOCAL directory `target`.
   */
  const pull = async ({ machineKey, label, source, target, readOnly = false } = {}) => {
    const mk = String(machineKey || '')
    const machineLabelText = String(label || '').trim() || 'the remote machine'
    if (!mk) throw new Error('rw_mount: no target machine resolved — call rw_connect (or use a remote-bound session) first')
    const src = String(source == null ? '' : source).trim()
    if (!src) throw new Error('rw_mount: source is required — the REMOTE directory to pull (absolute path on the remote machine)')
    const tgt = String(target == null ? '' : target).trim()
    if (!tgt || !path.isAbsolute(tgt)) throw new Error('rw_mount: target must be an absolute LOCAL directory path (for example /home/you/mnt/data)')
    for (const rec of mounts.values()) {
      if (rec.target === tgt) throw new Error(`rw_mount: local target ${tgt} is already a mount; unmount it first`)
    }
    if (typeof localRun !== 'function' || typeof writePrivateFile !== 'function') {
      throw new Error('rw_mount: local pull support is not configured')
    }

    const localBinary = String(await ensureLocalBinaryOf() || localBinaryOf() || DEFAULT_LOCAL_BINARY).trim()
    const remoteBinary = String(await ensureRemoteBinaryOf({ machineKey: mk, label: machineLabelText, binary: remoteBinaryOf() }) || remoteBinaryOf() || DEFAULT_REMOTE_BINARY).trim()
    const localKey = String(localKeyOf() || '').trim() || DEFAULT_REMOTE_KEY
    const keyRes = await localRun('sh', ['-c', buildRemoteKeyScript({ binary: localBinary, key: localKey }).script])
    const localPub = NODEKEY_TOKEN_RE.exec(keyRes.stdout) || NODEKEY_TOKEN_RE.exec(keyRes.stderr)
    if (keyRes.code !== 0 || !localPub) {
      throw fail(`rw_mount: could not resolve the local tailcat client public key (check mountLocalBinary / mountLocalKey): ${keyRes.stderr || keyRes.stdout || `exit ${keyRes.code}`}`)
    }

    let id = normalizeMountName(makeNonce())
    for (let attempt = 0; (!id || mounts.has(id)); attempt++) {
      if (attempt >= 100) throw new Error('rw_mount: could not generate a unique mount id')
      id = normalizeMountName(makeNonce())
    }

    const serve = buildRemotePullServeScript({ nonce: id, source: src, localPubkey: localPub[0], binary: remoteBinary, readOnly: !!readOnly })
    const stopRemote = () => remoteCall(buildRemotePullStopScript({ nonce: id }).command, { machineKey: mk, label: machineLabelText }).catch(() => null)
    const served = await remoteCall(serve.command, { machineKey: mk, label: machineLabelText })
    const addrMatch = /DSH_PULL_ADDR=(tcp[A-Za-z0-9_+/=-]{8,})/.exec(served.stdout)
    if (served.code !== 0 || !addrMatch) {
      throw fail(`rw_mount: could not start the remote tailcat server for ${src} on ${machineLabelText}: ${served.stderr || served.stdout || `exit ${served.code}`}`)
    }
    const address = addrMatch[1]

    const proxyPath = localProxyPathOf(id)
    writePrivateFile(proxyPath, buildProxyScript({ binary: localBinary, key: localKey, address, port: 22 }))
    const mountRes = await localRun(localSshfsOf(), buildPullSshfsArgs({ target: tgt, proxyPath, readOnly: !!readOnly }))
    if (mountRes.code !== 0) {
      await stopRemote()
      throw fail(`rw_mount: local sshfs could not mount ${src} at ${tgt}: ${mountRes.stderr || mountRes.stdout || `exit ${mountRes.code}`}`, address)
    }

    const rec = {
      id, machineKey: mk, label: machineLabelText, direction: 'pull', source: src, target: tgt,
      readOnly: !!readOnly, state: 'mounted', createdAt: now(), child: null, address, proxyPath,
    }
    mounts.set(id, rec)
    return descriptor(rec)
  }

  const findMount = ({ machineKey, id, target } = {}) => {
    const mk = String(machineKey || '')
    const wantId = normalizeMountName(id)
    const wantTarget = target == null ? '' : String(target).trim()
    for (const rec of mounts.values()) {
      if (mk && rec.machineKey !== mk) continue
      if (wantId && rec.id !== wantId) continue
      if (wantTarget && rec.target !== wantTarget) continue
      if (wantId || wantTarget) return rec
    }
    return null
  }

  const unmount = async ({ machineKey, id, target, label } = {}) => {
    const rec = findMount({ machineKey, id, target })
    if (!rec) {
      const which = String(target || id || 'requested').trim()
      throw new Error(`rw_mount: no mount found for ${which} on ${String(label || 'the machine')}`)
    }
    killLocal(rec)
    if (rec.direction === 'pull') {
      const detached = await localRun('fusermount3', buildLocalUnmountArgs({ target: rec.target }))
      if (detached.code !== 0) throw fail(`rw_mount: could not unmount local ${rec.target}: ${detached.stderr || detached.stdout || `exit ${detached.code}`}`, rec.address)
      await remoteCall(buildRemotePullStopScript({ nonce: rec.id }).command, { machineKey: rec.machineKey, label: rec.label }).catch(() => null)
    } else {
      await runUnmountRemote(rec, { required: true })
    }
    mounts.delete(rec.id)
    rec.state = 'unmounted'
    return { mount: descriptor(rec) }
  }

  const status = async ({ machineKey } = {}) => {
    const mk = String(machineKey || '')
    const records = [...mounts.values()].filter((r) => !mk || r.machineKey === mk)
    const pushes = records.filter((r) => r.direction !== 'pull')
    if (pushes.length && typeof runRemote === 'function') {
      try {
        const script = buildRemoteStatusScript({ mounts: pushes.map((r) => ({ id: r.id, target: r.target })) })
        const res = await remoteCall(script.command, { machineKey: pushes[0].machineKey, label: pushes[0].label })
        if (res.code === 0) {
          const probed = parseMountStatus(res.stdout, pushes.map((r) => ({ id: r.id, target: r.target })))
          for (const rec of pushes) {
            rec.state = probed[rec.id] ? 'mounted' : 'stale'
            if (!probed[rec.id]) killLocal(rec)
          }
        }
      } catch { /* best effort: keep the tracked state */ }
    }
    return { mounts: records.map(descriptor) }
  }

  const list = () => [...mounts.values()].map(descriptor)

  const stopAll = async () => {
    const records = [...mounts.values()]
    mounts.clear()
    for (const rec of records) {
      killLocal(rec)
      rec.state = 'unmounted'
      try {
        if (rec.direction === 'pull') {
          if (typeof localRun === 'function') await localRun('fusermount3', buildLocalUnmountArgs({ target: rec.target }))
          await remoteCall(buildRemotePullStopScript({ nonce: rec.id }).command, { machineKey: rec.machineKey, label: rec.label })
        } else {
          const script = buildRemoteUnmountScript({ nonce: rec.id, target: rec.target })
          await remoteCall(script.command, { machineKey: rec.machineKey, label: rec.label })
        }
      } catch { /* best effort on shutdown */ }
    }
    return records.length
  }

  return { mount, pull, unmount, status, list, stopAll }
}
