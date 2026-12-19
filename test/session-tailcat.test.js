// Session-scoped tailcat transport: pure builders, key handling, redaction, the
// holder/refcount manager, and the restart-safety rules that keep a generated
// tunnel address out of logs and persisted machine records.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  createSessionTailcat,
  ensureLocalClientKey,
  extractTailcatAddress,
  redactTailcatText,
  buildRemoteLaunch,
  buildRemoteStop,
  sessionTailcatFields,
} from '../lib/session-tailcat.js'
import { tailcatFields, tailcatProxyCommand } from '../lib/tailcat.js'
import { applyMachine, resolveProbeCredentials, sanitizeMachine } from '../lib/registry.js'
import { baseSshArgs } from '../lib/openssh.js'
import { connectTargetFor } from '../lib/connect-target.js'
import { backendFor } from '../lib/backend-choice.js'

const ADDRESS = 'tcpGFwWCDTsU6FZSkuD945nlzx0Aq0w6veykwSAJJMQ7x2EjAZD2FrWCB8xr9JaSyBC0wt-zOqtoQZjET_ornHIcQVySb7VTg2ImFxWCCBp17UDWe3u5r7ISqsQauUh5eWMsl0g_Cq4XkYVUKzwGFpGQEt'
const ADDRESS2 = 'tcpSECOND_' + 'B'.repeat(32)
const ADDRESS3 = 'tcpTHIRD_' + 'C'.repeat(32)
const PUBKEY = 'nodekey:6d93f3f1d25560205fa90cfe131c188c1191407a9c9358c95ab37e1a59866361'

const result = (code, stdout = '', stderr = '') => ({ code, stdout, stderr })
const localRunner = (overrides = {}) => {
  const calls = []
  const run = async (args) => {
    calls.push(args.slice())
    if (args.includes('genkey')) return overrides.genkey || result(0, PUBKEY + '\n')
    if (args.includes('printpub')) return overrides.printpub || result(0, PUBKEY + '\n')
    return result(0)
  }
  return { calls, run }
}

/** Deterministic clock + scheduler: tests advance `now` and invoke captured timers. */
function fakeClock(start = 1_700_000_000_000) {
  let now = start
  const records = []
  const cleared = []
  const schedule = (fn, ms) => {
    assert.ok(Number.isFinite(ms), `schedule delay must be finite, got ${ms}`)
    assert.ok(ms >= 0 && ms <= 2147483647, `schedule delay must fit setTimeout: ${ms}`)
    const record = {
      id: records.length + 1, fn, ms, armedAt: now, dueAt: now + ms,
      cleared: false, fired: false,
    }
    records.push(record)
    return record
  }
  const clearSchedule = (handle) => {
    if (!handle) return
    handle.cleared = true
    cleared.push(handle)
  }
  const pending = () => records.filter((r) => !r.cleared && !r.fired)
  const fire = (record) => {
    assert.ok(!record.cleared, 'a cleared timer must never fire')
    assert.ok(!record.fired, 'a timer fires at most once')
    record.fired = true
    record.fn()
  }
  return {
    get now() { return now },
    set now(value) { now = value },
    advance(ms) { now += ms },
    schedule, clearSchedule, records, cleared, pending, fire,
  }
}

const runLaunchRemote = (address, calls = []) => async (cmd) => {
  calls.push(cmd)
  if (cmd.includes('systemd-run')) return result(0, address)
  return result(0)
}

test('session tailcat fields normalize defaults and booleans', () => {
  assert.deepEqual(sessionTailcatFields(null), { tailcatSession: false, tailcatSessionRemoteBinary: '', tailcatSessionMaxRuntimeSec: 86400 })
  assert.deepEqual(sessionTailcatFields({ tailcatSession: 1, tailcatSessionRemoteBinary: ' /x/tc ', tailcatSessionMaxRuntimeSec: 60 }), {
    tailcatSession: true, tailcatSessionRemoteBinary: '/x/tc', tailcatSessionMaxRuntimeSec: 60,
  })
  assert.equal(sessionTailcatFields({ tailcatSessionMaxRuntimeSec: 0 }).tailcatSessionMaxRuntimeSec, 86400)
  assert.equal(sessionTailcatFields({ tailcatSessionMaxRuntimeSec: 86401 }).tailcatSessionMaxRuntimeSec, 86400)
  assert.equal(sessionTailcatFields({ tailcatSessionMaxRuntimeSec: 999999 }).tailcatSessionMaxRuntimeSec, 86400)
  assert.equal(sessionTailcatFields({ tailcatSessionMaxRuntimeSec: 86400 }).tailcatSessionMaxRuntimeSec, 86400)
  // The static tailcatFields object shape is pinned by tailcat-transport tests.
  assert.deepEqual(tailcatFields({ tailcatSession: true }), { tailcatAddress: '', tailcatPort: 22, tailcatBinary: '', tailcatKey: '' })
})

test('ensureLocalClientKey always names an explicit client key, and genkey already-exists is idempotent', async () => {
  const local = localRunner({ genkey: result(1, '', 'key already exists; use --force to overwrite') })
  const out = await ensureLocalClientKey(local.run, { binary: '/opt/tc', key: '' })
  assert.deepEqual(out, { binary: '/opt/tc', key: 'client-default', publicKey: PUBKEY })
  assert.deepEqual(local.calls[0], ['/opt/tc', 'genkey', '--client', '--key=client-default'])
  // --key must precede the subcommand: tailcat rejects it after printpub.
  assert.deepEqual(local.calls[1], ['/opt/tc', '--key=client-default', 'printpub'])
})

test('ensureLocalClientKey rejects a non-nodekey printpub instead of using an ephemeral key', async () => {
  const local = localRunner({ printpub: result(0, 'not-a-key\n') })
  await assert.rejects(() => ensureLocalClientKey(local.run, { binary: 'tailcat', key: 'k' }), /nodekey/)
  const failing = localRunner({ printpub: result(1, '', 'no key named k') })
  await assert.rejects(() => ensureLocalClientKey(failing.run, { binary: 'tailcat', key: 'k' }), /printpub|no key named k/i)
})

test('buildRemoteLaunch keeps the address off the journal and out of argv, with a bounded server lifetime', () => {
  const launch = buildRemoteLaunch({
    nonce: 'abc123',
    remoteBinary: '',
    localClientPublicKey: PUBKEY,
    maxRuntimeSec: 120,
  })
  assert.equal(launch.unit, 'dsh-remote-tailcat-abc123')
  assert.match(launch.command, /^sh -c '/)
  assert.match(launch.command, /umask 077/)
  assert.match(launch.command, /dsh-remote-tailcat-abc123/)
  assert.match(launch.command, /systemd-run --user --unit=dsh-remote-tailcat-abc123 --collect --quiet --property=RuntimeMaxSec=120/)
  assert.match(launch.command, /--allow=nodekey:[0-9a-f]{64}/)
  assert.match(launch.command, /serve --key=new/)
  assert.match(launch.command, /--json no-auth-ssh/)
  assert.match(launch.command, /TAILCAT_ADDR_FILE=/)
  assert.match(launch.command, /mkfifo/)
  assert.match(launch.command, /XDG_CONFIG_HOME=/)
  assert.match(launch.command, /\$HOME\/\.local\/bin\/tailcat/)
  // stdout/stderr of the server go to private files, never the journal.
  assert.match(launch.command, />[^ ]+ 2>[^ ]+/)
  // tailcat serve treats `--` as ForceCommand and removes SFTP: never use it.
  assert.doesNotMatch(launch.command, /serve[^']*-- /)
  assert.match(launch.command, /timeout [0-9]+ cat /)
  // The address file is removed as soon as the address has been read.
  assert.match(launch.command, /rm -f "\$dir\/addr"/)

  const custom = buildRemoteLaunch({
    nonce: 'n2', remoteBinary: '/home/me/my tools/tailcat', localClientPublicKey: PUBKEY, maxRuntimeSec: 30,
  })
  assert.match(custom.command, /my tools\/tailcat/)
  assert.doesNotMatch(custom.command, /\$HOME\/\.local\/bin\/tailcat/)
})

test('buildRemoteLaunch rejects an unsafe nonce and buildRemoteStop names the same unit and private dir', () => {
  assert.throws(() => buildRemoteLaunch({ nonce: 'x; rm -rf /', remoteBinary: '', localClientPublicKey: PUBKEY, maxRuntimeSec: 60 }), /nonce/i)
  const launch = buildRemoteLaunch({ nonce: 'abc123', remoteBinary: '', localClientPublicKey: PUBKEY, maxRuntimeSec: 120 })
  const stop = buildRemoteStop(launch)
  assert.match(stop, /systemctl --user stop dsh-remote-tailcat-abc123/)
  assert.match(stop, /rm -rf "\$dir"/)
})

test('buildRemoteLaunch defaults to a 24h lifetime and accepts renewal lifetimes up to 10 years', () => {
  const def = buildRemoteLaunch({ nonce: 'def1', localClientPublicKey: PUBKEY })
  assert.equal(def.maxRuntimeSec, 86400)
  assert.match(def.command, /--property=RuntimeMaxSec=86400/)
  const long = buildRemoteLaunch({ nonce: 'long1', localClientPublicKey: PUBKEY, maxRuntimeSec: 315360000 })
  assert.equal(long.maxRuntimeSec, 315360000)
  assert.match(long.command, /--property=RuntimeMaxSec=315360000/)
  const invalid = buildRemoteLaunch({ nonce: 'long2', localClientPublicKey: PUBKEY, maxRuntimeSec: 315360001 })
  assert.equal(invalid.maxRuntimeSec, 86400, 'an out-of-range runtime falls back to the 24h default')
})

test('extractTailcatAddress parses JSON and banner text and rejects arbitrary strings', () => {
  assert.equal(extractTailcatAddress('{"listenAddr":"' + ADDRESS + '"}\n'), ADDRESS)
  assert.equal(extractTailcatAddress('banner: listening ' + ADDRESS + ' port 22\n'), ADDRESS)
  assert.equal(extractTailcatAddress('tcpSHORT'), '')
  assert.equal(extractTailcatAddress('nope'), '')
  assert.equal(extractTailcatAddress(''), '')
})

test('redactTailcatText removes the exact address and every tcp token', () => {
  const msg = `connect failed for ${ADDRESS} (also ${ADDRESS})`
  const redacted = redactTailcatText(msg, ADDRESS)
  assert.ok(!redacted.includes(ADDRESS))
  assert.ok(!redacted.includes('tcp'))
  assert.match(redacted, /\[redacted\]/)
  assert.ok(!redactTailcatText('banner tcpABCDEFGH1234 x', '').includes('tcpABCDEFGH1234'))
})

test('manager coalesces ensure, holds per holder, releases only when the last holder leaves, and never exposes the address in snapshots', async () => {
  const local = localRunner()
  let launchSeq = 0
  let resolveLaunch
  const remoteCalls = []
  const runRemote = async (cmd) => {
    remoteCalls.push(cmd)
    if (cmd.includes('systemd-run')) {
      launchSeq += 1
      if (launchSeq === 1) return await new Promise((resolve) => { resolveLaunch = () => resolve(result(0, ADDRESS)) })
      return result(0, ADDRESS)
    }
    return result(0)
  }
  const manager = createSessionTailcat({ runLocal: local.run, nonce: 'n1', maxRuntimeSec: 60 })
  const a = manager.ensure('m-1', { holder: 's1', runRemote })
  const b = manager.ensure('m-1', { holder: 's2', runRemote })
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  resolveLaunch()
  const [t1, t2] = await Promise.all([a, b])
  assert.equal(t1.address, ADDRESS)
  assert.equal(t2.address, ADDRESS)
  assert.equal(remoteCalls.filter((c) => c.includes('systemd-run')).length, 1, 'coalesced start')
  assert.equal(manager.isActive('m-1'), true)
  assert.equal(JSON.stringify(manager.snapshot()).includes(ADDRESS), false, 'snapshot must not carry the bearer address')
  assert.equal(JSON.stringify(manager.snapshot()).includes(ADDRESS), false, 'even the internal tunnel descriptor is fetched explicitly, never via snapshot')

  assert.equal(await manager.release('s1', 'm-1'), false, 'a remaining holder keeps the tunnel')
  assert.ok(remoteCalls.every((c) => !c.includes('systemctl')), 'no stop while a holder remains')
  assert.equal(manager.isActive('m-1'), true)
  assert.equal(await manager.release('s2', 'm-1'), true, 'last holder stops the tunnel')
  assert.ok(remoteCalls.some((c) => c.includes('systemctl --user stop dsh-remote-tailcat-')))
  assert.equal(manager.isActive('m-1'), false)
  await manager.stopAll()
})

test('manager start failure cleans up, redacts the address, allows retry, and stop is best effort', async () => {
  const local = localRunner()
  const remoteCalls = []
  let attempt = 0
  const runRemote = async (cmd) => {
    remoteCalls.push(cmd)
    if (cmd.includes('systemd-run')) {
      attempt += 1
      if (attempt === 1) return result(1, '', 'tailcat panicked at ' + ADDRESS)
      return result(0, ADDRESS)
    }
    if (cmd.includes('systemctl') && attempt === 1) return result(1, '', 'stop failed')
    return result(0)
  }
  const manager = createSessionTailcat({ runLocal: local.run, nonce: 'n2', maxRuntimeSec: 60 })
  const err = await manager.ensure('m-2', { holder: 's1', runRemote }).then(() => null, (e) => e)
  assert.ok(err)
  assert.equal(String(err.message).includes(ADDRESS), false, 'a thrown error must not leak the address')
  assert.match(String(err.message), /\[redacted\]/)
  assert.equal(manager.isActive('m-2'), false)
  assert.ok(remoteCalls.some((c) => c.includes('systemctl --user stop')), 'a failed start is cleaned up')
  const retry = await manager.ensure('m-2', { holder: 's1', runRemote })
  assert.equal(retry.address, ADDRESS)
  assert.equal(manager.isActive('m-2'), true)
  // A stop failure still clears the local tunnel; RuntimeMaxSec bounds the remote.
  const stopFails = async (cmd) => { remoteCalls.push(cmd); if (cmd.includes('systemctl')) return result(1, '', 'bus gone'); return result(0) }
  const entry = await manager.ensure('m-3', { holder: 's1', runRemote: async (cmd) => cmd.includes('systemd-run') ? result(0, ADDRESS) : stopFails(cmd) })
  assert.ok(entry.address)
  assert.equal(await manager.release('s1', 'm-3'), true)
  assert.equal(manager.isActive('m-3'), false)
  assert.equal(manager.isActive('m-2'), true, 'releasing s1 on m-3 does not drop m-2')
  await manager.stopAll()
})

test('manager rejects a launch that returns no valid tailcat address', async () => {
  const local = localRunner()
  const remoteCalls = []
  const runRemote = async (cmd) => { remoteCalls.push(cmd); return result(0, 'not-an-address') }
  const manager = createSessionTailcat({ runLocal: local.run, nonce: 'n3' })
  await assert.rejects(() => manager.ensure('m-4', { holder: 's1', runRemote }), /address/i)
  assert.equal(manager.isActive('m-4'), false)
  assert.ok(remoteCalls.some((c) => c.includes('systemctl --user stop')))
})

test('registry stores session fields, resets them per apply, and never persists a live tunnel marker', () => {
  const config = {}
  applyMachine(config, {
    host: 'tc-box', username: 'virt', backend: 'native',
    tailcatSession: true, tailcatSessionRemoteBinary: '/opt/tc', tailcatSessionMaxRuntimeSec: 90,
    tailcatTunnel: true, tailcatAddress: ADDRESS,
  })
  assert.equal(config.tailcatSession, true)
  assert.equal(config.tailcatSessionRemoteBinary, '/opt/tc')
  assert.equal(config.tailcatSessionMaxRuntimeSec, 90)
  assert.equal(config.tailcatTunnel, true)
  assert.equal(config.backend, 'openssh', 'a static address still pins openssh')
  // A session-only machine (no static address) does NOT pin openssh on the normal path.
  applyMachine(config, { host: 'plain', username: 'virt', backend: 'native', password: 'pw', tailcatSession: true })
  assert.equal(config.tailcatAddress, '')
  assert.equal(config.tailcatTunnel, false)
  assert.equal(config.backend, 'native')
  assert.equal(config.tailcatSession, true)
  // A bare record resets every session field.
  applyMachine(config, { host: 'bare', username: 'virt' })
  assert.equal(config.tailcatSession, false)
  assert.equal(config.tailcatSessionRemoteBinary, '')
  assert.equal(config.tailcatSessionMaxRuntimeSec, 86400)
  assert.equal(config.tailcatTunnel, false)
})

test('resolveProbeCredentials merges session fields and booleans from the form or stored record', () => {
  const stored = { tailcatSession: true, tailcatSessionRemoteBinary: '/stored/tc', tailcatSessionMaxRuntimeSec: 120 }
  const merged = resolveProbeCredentials({ host: 'box', tailcatSession: false, tailcatSessionRemoteBinary: '' }, stored)
  assert.equal(merged.tailcatSession, false, 'an explicit boolean form value wins')
  assert.equal(merged.tailcatSessionRemoteBinary, '/stored/tc', 'an empty form string keeps the stored value')
  assert.equal(merged.tailcatSessionMaxRuntimeSec, 120)
  const fromForm = resolveProbeCredentials({ tailcatSession: true, tailcatSessionRemoteBinary: ' /form/tc ', tailcatSessionMaxRuntimeSec: 60 }, stored)
  assert.equal(fromForm.tailcatSession, true)
  assert.equal(fromForm.tailcatSessionRemoteBinary, '/form/tc')
  assert.equal(fromForm.tailcatSessionMaxRuntimeSec, 60)
})

test('sanitizeMachine exposes safe session defaults and strips a live tunnel marker', () => {
  const out = sanitizeMachine({ id: 'm', host: 'h', tailcatSession: true, tailcatSessionRemoteBinary: '/x', tailcatSessionMaxRuntimeSec: 120, tailcatTunnel: true, tailcatAddress: ADDRESS })
  assert.equal(out.tailcatSession, true)
  assert.equal(out.tailcatSessionRemoteBinary, '/x')
  assert.equal(out.tailcatSessionMaxRuntimeSec, 120)
  assert.equal('tailcatTunnel' in out, false)
})

test('a live tunnel marker bypasses ssh-config alias dialing and pins the isolated OpenSSH arguments', () => {
  const eff = { host: 'alias-box', useSshConfig: true, backend: 'openssh', sshAlias: 'alias-box', tailcatTunnel: true, tailcatAddress: ADDRESS, tailcatPort: 22, tailcatBinary: '', tailcatKey: 'client-default' }
  assert.equal(connectTargetFor(eff).aliasNative, false)
  assert.equal(backendFor(eff, {}), 'openssh')
  const args = baseSshArgs({
    host: 'alias-box', port: 22, username: '', password: 'stale', privateKeyPath: '/tmp/key', passphrase: 'stale',
    useAgent: true, keyboardInteractive: true, hostKeyMode: 'verify', knownHostsFile: '/home/me/.ssh/known_hosts',
    proxy: { host: 'bastion', port: 22, username: 'jump' },
    backend: 'openssh', sshBinary: 'ssh',
    tailcatAddress: ADDRESS, tailcatPort: 22, tailcatBinary: '', tailcatKey: 'client-default', tailcatTunnel: true,
  })
  assert.ok(args.includes('-F') && args[args.indexOf('-F') + 1] === '/dev/null')
  assert.ok(args.includes('BatchMode=yes'))
  assert.ok(args.includes('PreferredAuthentications=none'))
  assert.ok(args.includes('PasswordAuthentication=no'))
  assert.ok(args.includes('KbdInteractiveAuthentication=no'))
  assert.ok(args.includes('PubkeyAuthentication=no'))
  assert.ok(args.includes('StrictHostKeyChecking=no'))
  assert.ok(args.includes('UserKnownHostsFile=/dev/null'))
  assert.ok(!args.includes('-i'), 'no private key on a tunnel dial')
  assert.ok(!args.includes('/tmp/key'))
  assert.ok(!args.includes('-p'), 'tunnel destination is port 22')
  assert.ok(!args.includes('-l'), 'no user on a tunnel dial')
  assert.ok(!args.includes('/home/me/.ssh/known_hosts'), 'no shared known_hosts')
  assert.ok(!args.some((a) => String(a).startsWith('ProxyJump=')))
  const proxy = args.filter((a) => String(a).startsWith('ProxyCommand='))
  assert.deepEqual(proxy, [`ProxyCommand='tailcat' '--key=client-default' '${ADDRESS}' '22'`])
  assert.equal(tailcatProxyCommand({ tailcatAddress: ADDRESS, tailcatKey: 'client-default' }), `'tailcat' '--key=client-default' '${ADDRESS}' '22'`)
  // A static tailcat machine still keeps its normal path (existing tests pin it).
  const staticArgs = baseSshArgs({ host: 'x', port: 2222, username: 'u', backend: 'openssh', tailcatAddress: ADDRESS })
  assert.ok(staticArgs.includes('-p') && staticArgs.includes('2222'))
  assert.ok(staticArgs.includes('-l') && staticArgs.includes('u'))
  assert.ok(staticArgs.includes('StrictHostKeyChecking=accept-new'))
})

test('manager defaults to a 24h lifetime and exposes expiry through tunnelFor, stateFor and snapshot', async () => {
  const clock = fakeClock()
  const local = localRunner()
  const manager = createSessionTailcat({
    runLocal: local.run, nonce: 'd1', now: () => clock.now,
    schedule: clock.schedule, clearSchedule: clock.clearSchedule, onWarning: () => {},
  })
  const entry = await manager.ensure('m-d', { holder: 's1', runRemote: runLaunchRemote(ADDRESS) })
  assert.equal(entry.maxRuntimeSec, 86400)
  assert.equal(entry.startedAt, clock.now)
  assert.equal(entry.expiresAt, clock.now + 86400 * 1000)
  assert.match(entry.launch.command, /RuntimeMaxSec=86400/)
  const view = manager.tunnelFor('m-d')
  assert.equal(view.address, ADDRESS)
  assert.equal(view.unit, entry.unit)
  assert.equal(view.startedAt, entry.startedAt)
  assert.equal(view.expiresAt, entry.expiresAt)
  assert.equal(view.remainingSec, 86400)
  assert.equal(view.maxRuntimeSec, 86400)
  assert.deepEqual(manager.stateFor('m-d'), {
    active: true, phase: 'active', holders: 1, expiresAt: entry.expiresAt, remainingSec: 86400,
  })
  const snap = manager.snapshot()
  assert.equal(snap.active, true)
  assert.deepEqual(snap.machines, [{
    machineKey: 'm-d', phase: 'active', holders: 1,
    startedAt: entry.startedAt, expiresAt: entry.expiresAt, remainingSec: 86400, maxRuntimeSec: 86400,
  }])
  assert.equal(JSON.stringify(snap).includes(ADDRESS), false, 'snapshot never carries the bearer address')
  clock.advance(3600 * 1000)
  assert.equal(manager.tunnelFor('m-d').remainingSec, 82800)
  assert.equal(manager.stateFor('m-d').remainingSec, 82800)
  await manager.stopAll()
  assert.deepEqual(manager.stateFor('m-d'), { active: false, phase: 'idle', holders: 0, expiresAt: null, remainingSec: 0 })
  assert.equal(manager.tunnelFor('m-d'), null)
  assert.equal(clock.pending().length, 0)
})

test('initial launch runtime validates 1..86400 and falls back to the 24h default', async () => {
  const clock = fakeClock()
  const runRemote = runLaunchRemote(ADDRESS)
  const manager = createSessionTailcat({
    runLocal: localRunner().run, nonce: 'i1', now: () => clock.now,
    schedule: clock.schedule, clearSchedule: clock.clearSchedule,
  })
  const over = await manager.ensure('m-i', { holder: 's1', runRemote, maxRuntimeSec: 90000 })
  assert.equal(over.maxRuntimeSec, 86400, 'an oversized initial runtime falls back to the default')
  assert.match(over.launch.command, /RuntimeMaxSec=86400/)
  const one = await manager.ensure('m-i-1', { holder: 's1', runRemote, maxRuntimeSec: 1 })
  assert.equal(one.maxRuntimeSec, 1)
  assert.match(one.launch.command, /RuntimeMaxSec=1/)
  await manager.stopAll()
  assert.equal(clock.pending().length, 0)
  const small = createSessionTailcat({
    runLocal: localRunner().run, nonce: 'i2', maxRuntimeSec: 60, now: () => clock.now,
    schedule: clock.schedule, clearSchedule: clock.clearSchedule,
  })
  const fallback = await small.ensure('m-i2', { holder: 's1', runRemote, maxRuntimeSec: 0 })
  assert.equal(fallback.maxRuntimeSec, 60)
  await small.stopAll()
  assert.equal(clock.pending().length, 0)
})

test('warning is scheduled 1h before expiry, at halfway for short lifetimes, fires once with holders and label', async () => {
  const cases = [
    [86400, 82800000, 3600],
    [5400, 2700000, 2700],
    [60, 30000, 30],
  ]
  for (const [index, [lifetime, warnDelay, remainingAtWarn]] of cases.entries()) {
    const clock = fakeClock()
    const warnings = []
    const manager = createSessionTailcat({
      runLocal: localRunner().run, nonce: `w-${index}`,
      ...(lifetime === 86400 ? {} : { maxRuntimeSec: lifetime }),
      now: () => clock.now, schedule: clock.schedule, clearSchedule: clock.clearSchedule,
      onWarning: (payload) => warnings.push(payload),
    })
    const entry = await manager.ensure('m-w', { holder: 's1', runRemote: runLaunchRemote(ADDRESS), label: 'box' })
    await manager.ensure('m-w', { holder: 's2', runRemote: runLaunchRemote(ADDRESS) })
    assert.equal(entry.maxRuntimeSec, lifetime)
    assert.match(entry.launch.command, new RegExp(`RuntimeMaxSec=${lifetime}`))
    const warnTimer = clock.records.find((r) => r.ms === warnDelay)
    const expiryTimer = clock.records.find((r) => r.ms === lifetime * 1000)
    assert.ok(warnTimer, `expected a warning timer after ${warnDelay}ms for a ${lifetime}s lifetime`)
    assert.ok(expiryTimer, `expected an expiry timer after ${lifetime * 1000}ms`)
    assert.equal(clock.pending().length, 2)
    clock.advance(warnDelay)
    assert.equal(manager.tunnelFor('m-w').remainingSec, remainingAtWarn)
    assert.equal(manager.stateFor('m-w').remainingSec, remainingAtWarn)
    clock.fire(warnTimer)
    assert.equal(warnings.length, 1)
    assert.deepEqual(warnings[0], {
      machineKey: 'm-w',
      holders: ['s1', 's2'],
      startedAt: entry.startedAt,
      expiresAt: entry.expiresAt,
      remainingSec: remainingAtWarn,
      maxRuntimeSec: lifetime,
      label: 'box',
    })
    assert.equal(JSON.stringify(warnings).includes(ADDRESS), false)
    warnTimer.fn()
    assert.equal(warnings.length, 1, 'the warning fires at most once per launch')
    assert.equal(manager.isActive('m-w'), true)
    await manager.stopAll()
    assert.equal(clock.pending().length, 0)
    assert.ok(expiryTimer.cleared)
  }
})

test('warnings are a safe no-op without an onWarning handler', async () => {
  const clock = fakeClock()
  const manager = createSessionTailcat({
    runLocal: localRunner().run, nonce: 'nw', maxRuntimeSec: 60, now: () => clock.now,
    schedule: clock.schedule, clearSchedule: clock.clearSchedule,
  })
  await manager.ensure('m-nw', { holder: 's1', runRemote: runLaunchRemote(ADDRESS) })
  assert.equal(clock.pending().length, 1, 'only the expiry timer is scheduled without a warning listener')
  clock.advance(30000)
  const expiryTimer = clock.pending()[0]
  clock.fire(expiryTimer)
  assert.equal(manager.isActive('m-nw'), true, 'an early expiry callback re-arms instead of expiring')
  assert.equal(clock.pending().length, 1)
  await manager.stopAll()
  assert.equal(clock.pending().length, 0)
})

test('renew stops the old unit, launches a new nonce/address, preserves holders and reschedules the warning', async () => {
  const clock = fakeClock()
  const addresses = [ADDRESS, ADDRESS2, ADDRESS3]
  let launches = 0
  const remoteCalls = []
  const runRemote = async (cmd) => {
    remoteCalls.push(cmd)
    if (cmd.includes('systemd-run')) {
      const address = addresses[Math.min(launches, addresses.length - 1)]
      launches += 1
      return result(0, address)
    }
    return result(0)
  }
  const warnings = []
  const manager = createSessionTailcat({
    runLocal: localRunner().run, nonce: 'r1', maxRuntimeSec: 86400,
    now: () => clock.now, schedule: clock.schedule, clearSchedule: clock.clearSchedule,
    onWarning: (payload) => warnings.push(payload),
  })
  const first = await manager.ensure('m-r', { holder: 's1', runRemote, label: 'rbox' })
  assert.match(first.unit, /^dsh-remote-tailcat-r1-[0-9a-f]{8}$/)
  await manager.ensure('m-r', { holder: 's2', runRemote })
  assert.equal(launches, 1, 'the second holder reuses the tunnel')
  const oldWarn = clock.records.find((r) => r.ms === 82800000)
  const oldExpiry = clock.records.find((r) => r.ms === 86400000)
  assert.ok(oldWarn && oldExpiry)
  clock.advance(23 * 3600 * 1000)
  const renewed = await manager.renew('m-r', { holder: 's2', runRemote, requestedRuntimeSec: 172800 })
  assert.notEqual(renewed.unit, first.unit)
  assert.match(renewed.unit, /^dsh-remote-tailcat-r1-[0-9a-f]{8}-2$/)
  assert.equal(renewed.address, ADDRESS2)
  assert.equal(renewed.maxRuntimeSec, 172800)
  assert.equal(renewed.startedAt, clock.now)
  assert.equal(renewed.expiresAt, clock.now + 172800 * 1000)
  assert.ok(remoteCalls.some((c) => c.includes(`systemctl --user stop ${first.unit}`)), 'the old unit is stopped')
  assert.ok(remoteCalls.some((c) => c.includes('systemd-run') && c.includes(renewed.unit) && c.includes('RuntimeMaxSec=172800')))
  assert.deepEqual(manager.holdersFor('m-r'), ['s1', 's2'])
  assert.equal(manager.isActive('m-r'), true)
  assert.equal(manager.tunnelFor('m-r').address, ADDRESS2)
  assert.equal(manager.tunnelFor('m-r').unit, renewed.unit)
  assert.equal(manager.tunnelFor('m-r').remainingSec, 172800)
  assert.equal(JSON.stringify(manager.snapshot()).includes(ADDRESS2), false)
  assert.ok(oldWarn.cleared, 'the old warning timer is cleared')
  assert.ok(oldExpiry.cleared, 'the old expiry timer is cleared')
  const newWarn = clock.pending().find((r) => r.ms === (172800 - 3600) * 1000)
  const newExpiry = clock.pending().find((r) => r.ms === 172800 * 1000)
  assert.ok(newWarn, 'the warning is rescheduled from the new expiry')
  assert.ok(newExpiry)
  oldWarn.fn()
  oldExpiry.fn()
  assert.equal(warnings.length, 0, 'stale timers are inert after renewal')
  assert.equal(manager.isActive('m-r'), true)
  clock.advance((172800 - 3600) * 1000)
  clock.fire(newWarn)
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0].expiresAt, renewed.expiresAt)
  assert.deepEqual(warnings[0].holders, ['s1', 's2'])
  assert.equal(warnings[0].remainingSec, 3600)
  await manager.stopAll()
  assert.equal(clock.pending().length, 0)
})

test('renew falls back to the previous runtime and inherits launch options and runner', async () => {
  const clock = fakeClock()
  const addresses = [ADDRESS, ADDRESS2, ADDRESS3]
  let launches = 0
  const remoteCalls = []
  const runRemote = async (cmd) => {
    remoteCalls.push(cmd)
    if (cmd.includes('systemd-run')) {
      const address = addresses[Math.min(launches, addresses.length - 1)]
      launches += 1
      return result(0, address)
    }
    return result(0)
  }
  const local = localRunner()
  const warnings = []
  const manager = createSessionTailcat({
    runLocal: local.run, nonce: 'rb', maxRuntimeSec: 60,
    now: () => clock.now, schedule: clock.schedule, clearSchedule: clock.clearSchedule,
    onWarning: (payload) => warnings.push(payload),
  })
  const first = await manager.ensure('m-rb', {
    holder: 's1', runRemote, binary: '/opt/custom-tc', key: 'k1', remoteBinary: '/remote/tc', label: 'rbox',
  })
  assert.equal(first.maxRuntimeSec, 60)
  assert.match(first.launch.command, /RuntimeMaxSec=60/)
  assert.match(first.launch.command, /\/remote\/tc/)
  assert.deepEqual(local.calls[0], ['/opt/custom-tc', 'genkey', '--client', '--key=k1'])
  assert.deepEqual(local.calls[1], ['/opt/custom-tc', '--key=k1', 'printpub'])
  const second = await manager.renew('m-rb', { requestedRuntimeSec: 120 })
  assert.equal(second.maxRuntimeSec, 120)
  assert.equal(second.address, ADDRESS2)
  assert.match(second.launch.command, /RuntimeMaxSec=120/)
  assert.match(second.launch.command, /\/remote\/tc/)
  assert.deepEqual(local.calls[2], ['/opt/custom-tc', 'genkey', '--client', '--key=k1'])
  assert.deepEqual(local.calls[3], ['/opt/custom-tc', '--key=k1', 'printpub'])
  assert.deepEqual(manager.holdersFor('m-rb'), ['s1'], 'a renewal without a holder keeps the existing holders')
  const third = await manager.renew('m-rb')
  assert.equal(third.maxRuntimeSec, 120, 'an omitted requestedRuntimeSec reuses the previous entry runtime')
  assert.equal(third.address, ADDRESS3)
  assert.match(third.unit, /-3$/)
  assert.match(third.launch.command, /\/remote\/tc/)
  assert.equal(launches, 3)
  const warnTimer = clock.pending().find((r) => r.ms === 60000)
  assert.ok(warnTimer)
  clock.advance(60000)
  clock.fire(warnTimer)
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0].label, 'rbox', 'the label is inherited across renewals')
  assert.equal(warnings[0].remainingSec, 60)
  assert.equal(warnings[0].expiresAt, third.expiresAt)
  await manager.stopAll()
  assert.equal(clock.pending().length, 0)
})

test('renew accepts up to 10 years and chains timer waits so no delay overflows setTimeout', async () => {
  const MAX_LIFETIME = 315360000
  const MAX_DELAY = 2147483647
  const clock = fakeClock()
  const addresses = [ADDRESS, ADDRESS2]
  let launches = 0
  const remoteCalls = []
  const runRemote = async (cmd) => {
    remoteCalls.push(cmd)
    if (cmd.includes('systemd-run')) {
      const address = addresses[Math.min(launches, addresses.length - 1)]
      launches += 1
      return result(0, address)
    }
    return result(0)
  }
  const warnings = []
  const manager = createSessionTailcat({
    runLocal: localRunner().run, nonce: 'y1', maxRuntimeSec: 60,
    now: () => clock.now, schedule: clock.schedule, clearSchedule: clock.clearSchedule,
    onWarning: (payload) => warnings.push(payload),
  })
  await manager.ensure('m-y', { holder: 's1', runRemote })
  const renewed = await manager.renew('m-y', { holder: 's1', runRemote, requestedRuntimeSec: MAX_LIFETIME })
  assert.equal(renewed.maxRuntimeSec, MAX_LIFETIME)
  assert.equal(renewed.expiresAt, renewed.startedAt + MAX_LIFETIME * 1000)
  assert.ok(remoteCalls.some((c) => c.includes('systemd-run') && c.includes('RuntimeMaxSec=315360000')))
  const scheduledAfterRenew = clock.records.filter((r) => !r.cleared && !r.fired)
  assert.equal(scheduledAfterRenew.length, 2)
  for (const timer of scheduledAfterRenew) {
    assert.equal(timer.ms, MAX_DELAY, 'a >25-day wait is split into a safe setTimeout chunk')
  }
  let steps = 0
  while (warnings.length === 0 && steps < 1000) {
    steps += 1
    const pending = clock.pending()
    assert.ok(pending.length > 0, 'expected a pending timer')
    const nextDue = Math.min(...pending.map((t) => t.dueAt))
    assert.ok(nextDue > clock.now, 'the next timer is in the future')
    clock.now = nextDue
    for (const timer of clock.pending().filter((t) => t.dueAt <= clock.now)) clock.fire(timer)
  }
  assert.equal(warnings.length, 1, 'the chained warning timer eventually fires')
  assert.ok(steps > 100, 'the 10-year wait is chained across many safe chunks')
  assert.equal(warnings[0].maxRuntimeSec, MAX_LIFETIME)
  assert.equal(warnings[0].remainingSec, 3600)
  assert.equal(warnings[0].expiresAt, renewed.expiresAt)
  for (const record of clock.records) assert.ok(record.ms <= MAX_DELAY)
  await manager.stopAll()
  assert.equal(clock.pending().length, 0)
})

test('renew rejects an out-of-range runtime before touching the live tunnel', async () => {
  const clock = fakeClock()
  const remoteCalls = []
  const manager = createSessionTailcat({
    runLocal: localRunner().run, nonce: 'iv', maxRuntimeSec: 60,
    now: () => clock.now, schedule: clock.schedule, clearSchedule: clock.clearSchedule,
    onWarning: () => {},
  })
  const runRemote = runLaunchRemote(ADDRESS, remoteCalls)
  await manager.ensure('m-iv', { holder: 's1', runRemote })
  assert.equal(clock.pending().length, 2)
  for (const bad of [0, -5, 1.5, 'abc', 315360001]) {
    await assert.rejects(
      () => manager.renew('m-iv', { holder: 's1', runRemote, requestedRuntimeSec: bad }),
      /runtime/i,
    )
  }
  assert.equal(manager.isActive('m-iv'), true)
  assert.equal(manager.tunnelFor('m-iv').address, ADDRESS)
  assert.equal(clock.pending().length, 2)
  assert.ok(remoteCalls.every((c) => !c.includes('systemctl')), 'an invalid renewal never stops the unit')
  await manager.stopAll()
  assert.equal(clock.pending().length, 0)
})

test('renewal launch failure stops the old unit, leaves state idle with holders preserved, and redacts the address', async () => {
  const clock = fakeClock()
  const remoteCalls = []
  let launches = 0
  const runRemote = async (cmd) => {
    remoteCalls.push(cmd)
    if (cmd.includes('systemd-run')) {
      launches += 1
      if (launches === 1) return result(0, ADDRESS)
      return result(1, '', 'relaunch panicked at ' + ADDRESS2)
    }
    return result(0)
  }
  const manager = createSessionTailcat({
    runLocal: localRunner().run, nonce: 'f1', maxRuntimeSec: 60,
    now: () => clock.now, schedule: clock.schedule, clearSchedule: clock.clearSchedule,
    onWarning: () => {},
  })
  await manager.ensure('m-f', { holder: 's1', runRemote })
  await manager.ensure('m-f', { holder: 's2', runRemote })
  const oldTimers = clock.pending()
  assert.equal(oldTimers.length, 2)
  const err = await manager.renew('m-f', { holder: 's2', runRemote, requestedRuntimeSec: 120 }).then(() => null, (e) => e)
  assert.ok(err)
  assert.equal(String(err.message).includes(ADDRESS), false, 'a renewal error must not leak the old address')
  assert.equal(String(err.message).includes(ADDRESS2), false, 'a renewal error must not leak the new address')
  assert.match(String(err.message), /\[redacted\]/)
  assert.equal(manager.isActive('m-f'), false)
  const st = manager.stateFor('m-f')
  assert.equal(st.active, false)
  assert.equal(st.phase, 'idle')
  assert.equal(st.remainingSec, 0)
  assert.deepEqual(manager.holdersFor('m-f'), ['s1', 's2'], 'holders survive a failed renewal')
  assert.equal(manager.tunnelFor('m-f'), null)
  assert.ok(remoteCalls.some((c) => c.includes('systemctl --user stop dsh-remote-tailcat-')), 'the old unit was stopped')
  assert.ok(oldTimers.every((t) => t.cleared), 'the old schedule is cleared')
  assert.equal(clock.pending().length, 0, 'no timer survives a failed renewal')
  const snap = manager.snapshot()
  assert.equal(snap.active, false)
  assert.equal(snap.machines[0].holders, 2)
  assert.equal(JSON.stringify(snap).includes(ADDRESS), false)
  assert.equal(JSON.stringify(snap).includes(ADDRESS2), false)
})

test('a rejected or timed-out renewal cleans up, preserves holders and returns a redacted error', async () => {
  const clock = fakeClock()
  const remoteCalls = []
  let launches = 0
  const runRemote = async (cmd) => {
    remoteCalls.push(cmd)
    if (cmd.includes('systemd-run')) {
      launches += 1
      if (launches === 1) return result(0, ADDRESS)
      throw new Error('remote command timed out talking to ' + ADDRESS2)
    }
    return result(0)
  }
  const manager = createSessionTailcat({
    runLocal: localRunner().run, nonce: 't1', maxRuntimeSec: 60,
    now: () => clock.now, schedule: clock.schedule, clearSchedule: clock.clearSchedule,
    onWarning: () => {},
  })
  await manager.ensure('m-t', { holder: 's1', runRemote })
  const err = await manager.renew('m-t', { holder: 's1', runRemote, requestedRuntimeSec: 120 }).then(() => null, (e) => e)
  assert.ok(err)
  assert.equal(String(err.message).includes(ADDRESS), false)
  assert.equal(String(err.message).includes(ADDRESS2), false)
  assert.match(String(err.message), /\[redacted\]/)
  assert.equal(manager.isActive('m-t'), false)
  assert.equal(manager.stateFor('m-t').phase, 'idle')
  assert.deepEqual(manager.holdersFor('m-t'), ['s1'])
  assert.equal(manager.tunnelFor('m-t'), null)
  assert.equal(clock.pending().length, 0)
  assert.ok(remoteCalls.some((c) => c.includes('systemctl --user stop')), 'the old unit and failed launch are cleaned up')
})

test('expiry timer and clock expiry mark the tunnel expired; ensure and renew relaunch fresh units', async () => {
  const clock = fakeClock()
  const addresses = [ADDRESS, ADDRESS2, ADDRESS3]
  let launches = 0
  const runRemote = async (cmd) => {
    if (cmd.includes('systemd-run')) {
      const address = addresses[Math.min(launches, addresses.length - 1)]
      launches += 1
      return result(0, address)
    }
    return result(0)
  }
  const manager = createSessionTailcat({
    runLocal: localRunner().run, nonce: 'e1', maxRuntimeSec: 60,
    now: () => clock.now, schedule: clock.schedule, clearSchedule: clock.clearSchedule,
    onWarning: () => {},
  })
  const first = await manager.ensure('m-e', { holder: 's1', runRemote })
  assert.match(first.unit, /^dsh-remote-tailcat-e1-[0-9a-f]{8}$/)
  const warningTimer = clock.records.find((r) => r.ms === 30000)
  const expiryTimer = clock.records.find((r) => r.ms === 60000)
  assert.ok(warningTimer && expiryTimer)
  clock.advance(60000)
  clock.fire(expiryTimer)
  assert.equal(manager.isActive('m-e'), false)
  assert.equal(manager.tunnelFor('m-e'), null)
  const expiredState = manager.stateFor('m-e')
  assert.equal(expiredState.active, false)
  assert.equal(expiredState.phase, 'expired')
  assert.equal(expiredState.expiresAt, first.expiresAt)
  assert.equal(expiredState.remainingSec, 0)
  assert.deepEqual(manager.holdersFor('m-e'), ['s1'], 'holders survive expiry')
  assert.ok(warningTimer.cleared, 'expiry clears the warning timer')
  assert.equal(clock.pending().length, 0)
  const expiredSnap = manager.snapshot()
  assert.equal(expiredSnap.active, false)
  assert.equal(expiredSnap.machines[0].phase, 'expired')
  assert.equal(expiredSnap.machines[0].expiresAt, first.expiresAt)
  assert.equal(expiredSnap.machines[0].remainingSec, 0)
  assert.equal(JSON.stringify(expiredSnap).includes(ADDRESS), false)
  // ensure on the expired entry stops/cleans nothing live and launches a fresh unit.
  const second = await manager.ensure('m-e', { holder: 's2', runRemote })
  assert.notEqual(second.unit, first.unit)
  assert.match(second.unit, /^dsh-remote-tailcat-e1-[0-9a-f]{8}-2$/)
  assert.equal(second.address, ADDRESS2)
  assert.equal(second.startedAt, clock.now)
  assert.equal(second.expiresAt, clock.now + 60000)
  assert.deepEqual(manager.holdersFor('m-e'), ['s1', 's2'])
  assert.equal(manager.isActive('m-e'), true)
  assert.equal(clock.pending().length, 2)
  // Clock-based expiry is visible through the accessors and clears the timers.
  clock.now = second.expiresAt
  assert.equal(manager.isActive('m-e'), false)
  assert.equal(manager.tunnelFor('m-e'), null)
  const lazyState = manager.stateFor('m-e')
  assert.equal(lazyState.phase, 'expired')
  assert.equal(lazyState.expiresAt, second.expiresAt)
  assert.equal(lazyState.remainingSec, 0)
  assert.equal(clock.pending().length, 0, 'lazy expiry clears pending timers')
  assert.deepEqual(manager.holdersFor('m-e'), ['s1', 's2'])
  // Renewal on an expired entry launches a fresh unit with the requested runtime.
  const launchesBefore = launches
  const third = await manager.renew('m-e', { holder: 's2', runRemote, requestedRuntimeSec: 120 })
  assert.equal(launches, launchesBefore + 1)
  assert.match(third.unit, /^dsh-remote-tailcat-e1-[0-9a-f]{8}-3$/)
  assert.equal(third.address, ADDRESS3)
  assert.equal(third.maxRuntimeSec, 120)
  assert.equal(third.expiresAt, clock.now + 120000)
  assert.match(third.launch.command, /RuntimeMaxSec=120/)
  assert.deepEqual(manager.holdersFor('m-e'), ['s1', 's2'])
  assert.equal(manager.stateFor('m-e').phase, 'active')
  assert.equal(manager.stateFor('m-e').remainingSec, 120)
  assert.equal(clock.pending().length, 2)
  await manager.stopAll()
  assert.equal(clock.pending().length, 0)
})

test('forgetHolder detaches a holder without stopping the unit and keeps the tunnel reusable', async () => {
  const clock = fakeClock()
  const remoteCalls = []
  const runRemote = runLaunchRemote(ADDRESS, remoteCalls)
  const manager = createSessionTailcat({
    runLocal: localRunner().run, nonce: 'p1', maxRuntimeSec: 60,
    now: () => clock.now, schedule: clock.schedule, clearSchedule: clock.clearSchedule,
    onWarning: () => {},
  })
  await manager.ensure('m-p', { holder: 's1', runRemote })
  await manager.ensure('m-p', { holder: 's2', runRemote })
  assert.deepEqual(manager.holdersFor('m-p'), ['s1', 's2'])
  assert.equal(remoteCalls.filter((c) => c.includes('systemd-run')).length, 1)
  assert.deepEqual(manager.forgetHolder('s1'), ['m-p'])
  assert.deepEqual(manager.holdersFor('m-p'), ['s2'])
  assert.equal(manager.hasHolder('s1'), false)
  assert.equal(manager.hasHolder('s2'), true)
  assert.equal(manager.isActive('m-p'), true)
  assert.equal(remoteCalls.some((c) => c.includes('systemctl')), false, 'forgetting a holder never stops the unit')
  assert.deepEqual(manager.forgetHolder('nobody'), [])
  assert.deepEqual(manager.forgetHolder('s2'), ['m-p'])
  assert.deepEqual(manager.holdersFor('m-p'), [])
  assert.equal(manager.isActive('m-p'), true, 'forgetting the last holder leaves the tunnel active')
  const snap = manager.snapshot()
  assert.equal(snap.machines.find((m) => m.machineKey === 'm-p').holders, 0)
  assert.equal(snap.machines.find((m) => m.machineKey === 'm-p').phase, 'active')
  // A later session on the same machine reuses the live unit instead of launching another.
  const reused = await manager.ensure('m-p', { holder: 's3', runRemote })
  assert.equal(reused.unit, manager.tunnelFor('m-p').unit)
  assert.equal(remoteCalls.filter((c) => c.includes('systemd-run')).length, 1)
  assert.deepEqual(manager.holdersFor('m-p'), ['s3'])
  await manager.stopAll()
  assert.equal(clock.pending().length, 0)
  assert.ok(remoteCalls.some((c) => c.includes('systemctl --user stop')))
})

test('release, releaseHolder, stopMachine and stopAll clear warning and expiry timers', async () => {
  const modes = ['release', 'releaseHolder', 'stopMachine', 'stopAll']
  for (const [index, mode] of modes.entries()) {
    const clock = fakeClock()
    const runRemote = runLaunchRemote(ADDRESS)
    const manager = createSessionTailcat({
      runLocal: localRunner().run, nonce: `s-${index}`, maxRuntimeSec: 60,
      now: () => clock.now, schedule: clock.schedule, clearSchedule: clock.clearSchedule,
      onWarning: () => {},
    })
    await manager.ensure('m-s', { holder: 's1', runRemote })
    assert.equal(clock.pending().length, 2, `${mode}: warning and expiry timers are scheduled`)
    if (mode === 'release') assert.equal(await manager.release('s1', 'm-s'), true)
    if (mode === 'releaseHolder') assert.deepEqual(await manager.releaseHolder('s1'), ['m-s'])
    if (mode === 'stopMachine') assert.equal(await manager.stopMachine('m-s'), true)
    if (mode === 'stopAll') assert.deepEqual(await manager.stopAll(), ['m-s'])
    assert.equal(manager.isActive('m-s'), false, `${mode}: tunnel is inactive`)
    assert.equal(manager.stateFor('m-s').phase, 'idle', `${mode}: phase returns to idle`)
    assert.equal(clock.pending().length, 0, `${mode}: no phantom timers remain`)
    assert.equal(clock.cleared.length, 2, `${mode}: both timers were cleared`)
  }
})
