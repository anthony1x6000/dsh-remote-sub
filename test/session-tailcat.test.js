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

test('session tailcat fields normalize defaults and booleans', () => {
  assert.deepEqual(sessionTailcatFields(null), { tailcatSession: false, tailcatSessionRemoteBinary: '', tailcatSessionMaxRuntimeSec: 3600 })
  assert.deepEqual(sessionTailcatFields({ tailcatSession: 1, tailcatSessionRemoteBinary: ' /x/tc ', tailcatSessionMaxRuntimeSec: 60 }), {
    tailcatSession: true, tailcatSessionRemoteBinary: '/x/tc', tailcatSessionMaxRuntimeSec: 60,
  })
  assert.equal(sessionTailcatFields({ tailcatSessionMaxRuntimeSec: 0 }).tailcatSessionMaxRuntimeSec, 3600)
  assert.equal(sessionTailcatFields({ tailcatSessionMaxRuntimeSec: 999999 }).tailcatSessionMaxRuntimeSec, 3600)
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
  assert.equal(config.tailcatSessionMaxRuntimeSec, 3600)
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
