// rw_mount — one-way remote directory mounting over tailcat.
//
// Direction is fixed by construction: the ORCHESTRATOR (this machine) serves a
// local directory over a tailcat SFTP endpoint and the REMOTE machine mounts
// it with sshfs. The reverse (pull) serves a remote directory over tailcat and
// mounts it locally with user-space sshfs; see mount-pull.test.js. These pure builders and the lifecycle manager are pinned here; the
// host/tool wiring is exercised through lib/main.js in mount-tool.test.js.

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_MOUNT_NAME_LEN, DEFAULT_LOCAL_BINARY, DEFAULT_REMOTE_BINARY,
  isRemoteLookingSource, mountSourceError, mountTargetError, normalizeMountName,
  buildLocalServeArgs, buildRemoteKeyScript, buildProxyScript, buildRemoteMountScript,
  buildRemoteUnmountScript, buildRemoteStatusScript, parseMountStatus,
  createMountManager, redactMountText,
} from '../lib/mount.js'

const PUBKEY = 'nodekey:6d93f3f1d25560205fa90cfe131c188c1191407a9c9358c95ab37e1a59866361'
const ADDRESS = 'tcpGFwWCDTsU6FZSkuD945nlzx0Aq0w6veykwSAJJMQ7x2EjAZD2FrWCB8xr9JaSyBC0wt-zOqtoQZjET_ornHIcQVySb7VTg2ImFxWCCBp17UDWe3u5r7ISqsQauUh5eWMsl0g_Cq4XkYVUKzwGFpGQEt'
const OTHER_NODEKEY = 'nodekey:' + 'ab'.repeat(32)

// ── direction guard ─────────────────────────────────────────────────────────

test('remote-looking sources are rejected and guided to the dedicated remote tools', () => {
  const bad = [
    'user@host:/path/to/dir',
    'host:/path/to/dir',
    'host:dir',
    '//host/share/path',
    '\\\\host\\share\\path',
    'ssh://user@host/path',
    'host.example.com:/srv',
  ]
  for (const source of bad) {
    assert.equal(isRemoteLookingSource(source), true, `${source} must look remote`)
    const err = mountSourceError(source)
    assert.ok(err, `mountSourceError(${source}) must reject`)
    assert.match(err.message, /orchestrator|local/i)
    assert.match(err.message, /rw_read_file|rw_write_file|rw_exec|rw_list_dir/, 'must name the dedicated remote tool calls')
    assert.doesNotMatch(err.message, /tcp[A-Za-z0-9_+/=-]{8,}/, 'must not leak a bearer address')
  }
  for (const source of ['/srv/data', '~/work/export', './out', 'relative/dir', 'C:\\work']) {
    assert.equal(isRemoteLookingSource(source), false, `${source} is a local source`)
    assert.equal(mountSourceError(source), null, `${source} must not be rejected as remote`)
  }
})

test('non-absolute targets are rejected with a clear message', () => {
  const empty = mountTargetError('')
  assert.ok(empty instanceof Error)
  assert.match(empty.message, /^rw_mount: target must be an absolute POSIX directory path/)
  assert.match(mountTargetError('   ').message, /absolute POSIX directory/)
  assert.match(mountTargetError('relative/path').message, /absolute POSIX directory/)
  assert.match(mountTargetError('~/mnt').message, /absolute POSIX directory/)
  assert.match(mountTargetError('C:\\Users\\x').message, /absolute POSIX directory/)
  assert.match(mountTargetError('/a/../b').message, /\.\./)
  assert.match(mountTargetError('/srv/../mnt').message, /\.\./)
  assert.equal(mountTargetError('/srv/shared'), null)
  assert.equal(mountTargetError('/srv/shared/'), null)
  assert.equal(mountTargetError('/'), null, 'the filesystem root is absolute')
})

test('mount names are restricted to a safe nonce alphabet', () => {
  assert.equal(normalizeMountName(''), '')
  assert.equal(normalizeMountName('my-export_1'), 'my-export_1')
  assert.equal(normalizeMountName('Bad Name!'), '')
  assert.equal(normalizeMountName('x'.repeat(MAX_MOUNT_NAME_LEN + 1)), '')
})

// ── builders ────────────────────────────────────────────────────────────────

test('local serve args put flags before positionals and map readOnly to :ro/:rw', () => {
  const rw = buildLocalServeArgs({ source: '/srv/data', remotePublicKey: PUBKEY, readOnly: false })
  assert.deepEqual(rw, ['serve', '--json', `--allow=${PUBKEY}`, '--files=/srv/data:rw', 'files'])
  const ro = buildLocalServeArgs({ source: '/srv/data', remotePublicKey: PUBKEY, readOnly: true })
  assert.deepEqual(ro, ['serve', '--json', `--allow=${PUBKEY}`, '--files=/srv/data:ro', 'files'])
  assert.throws(() => buildLocalServeArgs({ source: '/srv/data', remotePublicKey: 'nope' }), /nodekey:/)
})

test('remote key script is idempotent, tolerates an existing key, and validates the nodekey', () => {
  const { script, command } = buildRemoteKeyScript({ binary: '', key: 'mount-test' })
  assert.match(script, /umask 077/)
  assert.match(script, /bin="\$HOME\/\.local\/bin\/tailcat"/)
  assert.match(script, /"\$bin" genkey --client --key=mount-test/)
  assert.match(script, /already exists/)
  assert.match(script, /"\$bin" --key=mount-test printpub/)
  assert.ok(command.startsWith('sh -c '), 'POSIX script is wrapped through sh -c')
  const custom = buildRemoteKeyScript({ binary: '/opt/tc', key: '' })
  assert.match(custom.script, /bin='\/opt\/tc'/)
  assert.match(custom.script, /--key=client-default/, 'empty key defaults to tailcat client-default')
  assert.throws(() => buildRemoteKeyScript({ key: 'bad key; rm -rf /' }), /key/)
})

test('proxy script embeds the address in a private file (never on a command line or in output)', () => {
  const script = buildProxyScript({ binary: '/home/u/.local/bin/tailcat', key: 'client-default', address: ADDRESS, port: 22 })
  assert.match(script, /^#!\/bin\/sh\n/)
  assert.match(script, /umask 077/)
  assert.match(script, /exec '\/home\/u\/\.local\/bin\/tailcat' '--key=client-default' 'tcpGFwWCDTsU6FZSkuD945nlzx0Aq0w6veykwSAJJMQ7x2EjAZD2FrWCB8xr9JaSyBC0wt-zOqtoQZjET_ornHIcQVySb7VTg2ImFxWCCBp17UDWe3u5r7ISqsQauUh5eWMsl0g_Cq4XkYVUKzwGFpGQEt' '22'/)
  const noKey = buildProxyScript({ binary: 'tailcat', key: '', address: ADDRESS, port: 2222 })
  assert.match(noKey, /exec 'tailcat' 'tcpGFwWCDTsU6FZSkuD945nlzx0Aq0w6veykwSAJJMQ7x2EjAZD2FrWCB8xr9JaSyBC0wt-zOqtoQZjET_ornHIcQVySb7VTg2ImFxWCCBp17UDWe3u5r7ISqsQauUh5eWMsl0g_Cq4XkYVUKzwGFpGQEt' '2222'/)
  assert.throws(() => buildProxyScript({ binary: 'tailcat', address: 'not-an-address' }), /address/)
})

test('remote mount script writes the private proxy, creates the target, and mounts via sshfs', () => {
  const { script, dir, proxyPath } = buildRemoteMountScript({
    nonce: 'abc123', target: '/srv/mnt', address: ADDRESS, binary: 'tailcat', key: 'client-default', readOnly: false,
  })
  assert.equal(dir, '$HOME/.cache/dsh-remote/mount-abc123')
  assert.equal(proxyPath, '$HOME/.cache/dsh-remote/mount-abc123/proxy.sh')
  assert.match(script, /umask 077/)
  assert.match(script, /rm -rf "\$dir"/)
  assert.match(script, /mkdir -p "\$dir"/)
  assert.match(script, /mkdir -p '\/srv\/mnt'/)
  assert.match(script, /cat > "\$dir\/proxy.sh" <<'DSH_REMOTE_MOUNT_PROXY'/)
  assert.match(script, /chmod 700 "\$dir\/proxy.sh"/)
  // The proxy script body carries the address only inside the heredoc.
  const body = script.slice(script.indexOf("<<'DSH_REMOTE_MOUNT_PROXY'"))
  assert.ok(body.includes(ADDRESS))
  // sshfs invocation names the mounted target and the ProxyCommand script path.
  assert.match(script, /"\$sshfs_bin" 'virt@dummy:\/' '\/srv\/mnt' -o "ProxyCommand=\$HOME\/\.cache\/dsh-remote\/mount-abc123\/proxy\.sh,/)
  assert.match(script, /BatchMode=yes/)
  assert.match(script, /StrictHostKeyChecking=no/)
  assert.match(script, /UserKnownHostsFile=\/dev\/null/)
  assert.match(script, /LogLevel=ERROR/)
  assert.match(script, /reconnect/)
  assert.match(script, /idmap=user/)
  assert.match(script, /mountpoint -q '\/srv\/mnt'/, 'must verify the mountpoint after mounting')
  // No address outside the heredoc (not in echo output, not in argv printed).
  const outside = script.slice(0, script.indexOf("<<'DSH_REMOTE_MOUNT_PROXY'"))
  assert.equal(outside.includes(ADDRESS), false, 'the address must not appear before the private heredoc')
  // The success output never prints the address.
  const tail = script.slice(script.indexOf("<<'DSH_REMOTE_MOUNT_PROXY'") + 1)
  const afterMark = tail.slice(tail.indexOf('\nDSH_REMOTE_MOUNT_PROXY'))
  assert.equal(afterMark.includes(ADDRESS), false)
})

test('remote mount script bootstraps sshfs when it is absent and refuses clearly otherwise', () => {
  const { script } = buildRemoteMountScript({ nonce: 'n1', target: '/srv/mnt', address: ADDRESS })
  assert.match(script, /apt-get download sshfs/)
  assert.match(script, /dpkg-deb -x/)
  assert.match(script, /command -v sshfs/)
  assert.match(script, /\$HOME\/\.cache\/dsh-remote\/sshfs/)
  assert.match(script, /sshfs is not available on the remote machine/i)
  assert.match(script, /install sshfs|apt-get download sshfs/)
  assert.match(script, /direction="pull"/)
})

test('remote mount script installs sshfs with the available package manager, never prompting', () => {
  const { script } = buildRemoteMountScript({ nonce: 'n1', target: '/srv/mnt', address: ADDRESS })
  assert.match(script, /sudo -n true/)
  assert.match(script, /apt-get install -y sshfs/)
  assert.match(script, /dnf install -y fuse-sshfs/)
  assert.match(script, /apk add sshfs/)
  assert.match(script, /pacman -S --noconfirm sshfs/)
  assert.match(script, /zypper -n install sshfs/)
  assert.doesNotMatch(script, /sudo (?!-n)/, 'sudo must never prompt for a password')
  assert.ok(script.indexOf('install_sshfs') < script.indexOf('apt-get download sshfs'), 'real install runs before the download fallback')
})

test('remote mount script rejects a missing address with a builder error', () => {
  assert.throws(() => buildRemoteMountScript({ nonce: 'n1', target: '/srv/mnt', address: '' }), /address/)
})

test('unmount script unmounts with fusermount3 (umount fallback) and removes the private dir', () => {
  const { script, dir } = buildRemoteUnmountScript({ nonce: 'abc123', target: '/srv/mnt' })
  assert.equal(dir, '$HOME/.cache/dsh-remote/mount-abc123')
  assert.match(script, /fusermount3 -u '\/srv\/mnt'/)
  assert.match(script, /umount '\/srv\/mnt'/)
  assert.match(script, /rm -rf "\$dir"/)
  assert.match(script, /umask 077/)
  // Unmounting an already-unmounted target is not an error.
  assert.match(script, /not an error/i)
  const noNonce = buildRemoteUnmountScript({ target: '/srv/mnt' })
  assert.match(noNonce.script, /fusermount3 -u '\/srv\/mnt'/)
})

test('status script probes mountpoint and reports machine-readable state', () => {
  const { script } = buildRemoteStatusScript({ nonce: 'abc123', target: '/srv/mnt' })
  assert.match(script, /mountpoint -q '\/srv\/mnt'/)
  assert.match(script, /echo 'mounted/)
  const { script: multi } = buildRemoteStatusScript({ mounts: [{ nonce: 'a1', target: '/a' }, { nonce: 'b2', target: '/b' }] })
  assert.match(multi, /mountpoint -q '\/a'/)
  assert.match(multi, /mountpoint -q '\/b'/)
  const parsed = parseMountStatus('mounted /a\nnot-mounted /b\n', [{ id: 'a1', target: '/a' }, { id: 'b2', target: '/b' }])
  assert.equal(parsed.a1, true)
  assert.equal(parsed.b2, false)
  assert.deepEqual(parseMountStatus('', [{ id: 'a1', target: '/a' }, { id: 'b2', target: '/b' }]), { a1: false, b2: false })
})

// ── lifecycle manager ───────────────────────────────────────────────────────

function fakeManager(overrides = {}) {
  const calls = []
  const stateOverrides = overrides.state || {}
  const { state: _state, ...adapters } = overrides
  const state = {
    remotePubKey: PUBKEY,
    remoteMount: true,
    spawnError: null,
    ...stateOverrides,
  }
  const targetOf = (command) => (command.includes('/srv/mnt2') ? '/srv/mnt2' : '/srv/mnt')
  const spawned = []
  let nonceCount = 0
  const manager = createMountManager({
    localBinary: () => 'tailcat',
    localKey: () => '',
    remoteBinary: () => '',
    remoteKey: () => 'mount-test',
    spawnServe: ({ command, args, onAddress, onExit }) => {
      calls.push({ kind: 'spawn', command, args })
      if (state.spawnError) return { child: null, error: state.spawnError }
      setImmediate(() => onAddress(ADDRESS))
      const child = { killed: false, kill() { this.killed = true } }
      spawned.push({ args, child })
      return { child, error: null }
    },
    runRemote: async (command, meta) => {
      calls.push({ kind: 'remote', command, meta })
      if (command.includes('printpub')) return { code: 0, stdout: PUBKEY + '\n', stderr: '' }
      if (command.includes('sshfs') || command.includes('proxy.sh')) {
        return stateOverrides.remoteMountResult
          ? { ...stateOverrides.remoteMountResult }
          : { code: 0, stdout: `mounted ${targetOf(command)}\n`, stderr: '' }
      }
      if (command.includes('fusermount3')) {
        return stateOverrides.remoteUnmountResult
          ? { ...stateOverrides.remoteUnmountResult }
          : { code: 0, stdout: `unmounted ${targetOf(command)}\n`, stderr: '' }
      }
      if (command.includes('mountpoint')) {
        const tgt = targetOf(command)
        return { code: 0, stdout: `${state.remoteMount ? 'mounted' : 'not-mounted'} ${tgt}\n`, stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
    localSourceExists: () => true,
    localSourceIsDir: () => true,
    expandSource: (p) => p,
    nonce: () => (nonceCount++ === 0 ? 'n0nce' : `n0nce${nonceCount}`),
    ...adapters,
  })
  return { manager, calls, state, spawned }
}

test('mount validates the local source, resolves the remote nodekey, spawns the server and mounts', async () => {
  const { manager, calls } = fakeManager()
  const mount = await manager.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/data', target: '/srv/mnt', readOnly: false })
  assert.equal(mount.id, 'n0nce')
  assert.equal(mount.state, 'mounted')
  assert.equal(mount.source, '/srv/data')
  assert.equal(mount.target, '/srv/mnt')
  assert.equal(mount.readOnly, false)
  assert.equal(mount.label, 'ally')
  assert.equal(JSON.stringify(mount).includes(ADDRESS), false, 'descriptor must never carry the bearer address')
  const spawn = calls.find((c) => c.kind === 'spawn')
  assert.equal(spawn.command, 'tailcat')
  assert.deepEqual(spawn.args, ['serve', '--json', `--allow=${PUBKEY}`, '--files=/srv/data:rw', 'files'])
  const remote = calls.filter((c) => c.kind === 'remote')
  assert.ok(remote.length >= 2)
  assert.ok(remote.some((c) => c.command.includes('genkey --client')))
  assert.ok(remote.some((c) => c.command.includes('printpub')))
  assert.ok(remote.some((c) => c.command.includes('mkdir -p') && c.command.includes('/srv/mnt')))
  // The address only appears inside the private proxy heredoc of the mount script.
  const mountCmd = remote.find((c) => c.command.includes('sshfs'))
  assert.ok(mountCmd.command.includes(ADDRESS))
  // Status/list never leak the address.
  const list = manager.list()
  assert.equal(JSON.stringify(list).includes(ADDRESS), false)
  const status = await manager.status({ machineKey: 'm-1' })
  assert.equal(JSON.stringify(status).includes(ADDRESS), false)
  assert.equal(status.mounts[0].source, '/srv/data')
  assert.equal(status.mounts[0].target, '/srv/mnt')
  assert.equal(status.mounts[0].state, 'mounted')
})

test('mount rejects a remote-looking source without touching remote or spawning anything', async () => {
  const { manager, calls } = fakeManager()
  await assert.rejects(
    manager.mount({ machineKey: 'm-1', label: 'ally', source: 'virt@ally:/srv/data', target: '/srv/mnt' }),
    (err) => /orchestrator|local/i.test(err.message) && /rw_read_file|rw_write_file|rw_exec/.test(err.message),
  )
  assert.equal(calls.some((c) => c.kind === 'spawn'), false)
  assert.equal(calls.some((c) => c.kind === 'remote'), false)
  assert.equal(manager.list().length, 0)
})

test('mount rejects a missing local source and a non-absolute target', async () => {
  const { manager } = fakeManager({ localSourceExists: () => false })
  await assert.rejects(manager.mount({ machineKey: 'm-1', label: 'ally', source: '/nope', target: '/srv/mnt' }), /local source directory not found/i)
  const { manager: m2 } = fakeManager()
  await assert.rejects(m2.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/data', target: 'relative/mnt' }), /absolute POSIX/)
  await assert.rejects(m2.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/data', target: '/srv/mnt/../x' }), /\.\./)
})

test('mount is idempotent for the same machine/source/target and refuses a duplicate target', async () => {
  const { manager, calls } = fakeManager()
  const first = await manager.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/data', target: '/srv/mnt' })
  const spawnsBefore = calls.filter((c) => c.kind === 'spawn').length
  const again = await manager.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/data', target: '/srv/mnt' })
  assert.equal(again.id, first.id, 'the same mount is reused')
  assert.equal(calls.filter((c) => c.kind === 'spawn').length, spawnsBefore, 'no second server')
  await assert.rejects(manager.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/other', target: '/srv/mnt' }), /already mounted|already a mount/i)
})

test('unmount stops the local server and runs the remote unmount script', async () => {
  const { manager, calls, spawned } = fakeManager()
  const mount = await manager.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/data', target: '/srv/mnt' })
  const res = await manager.unmount({ machineKey: 'm-1', id: mount.id })
  assert.equal(res.mount.state, 'unmounted')
  assert.equal(spawned[0].child.killed, true)
  const unmountCall = calls.filter((c) => c.kind === 'remote').find((c) => c.command.includes('unmounted /srv/mnt'))
  assert.ok(unmountCall, 'remote unmount script ran')
  assert.equal(manager.list().length, 0)
  // Unmount by target as well.
  const m2 = await manager.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/data', target: '/srv/mnt' })
  const res2 = await manager.unmount({ machineKey: 'm-1', target: '/srv/mnt' })
  assert.equal(res2.mount.id, m2.id)
  // Unknown id / target reports a clear error.
  await assert.rejects(manager.unmount({ machineKey: 'm-1', target: '/no/such' }), /no mount/i)
})

test('mount failure kills the local server and cleans the remote proxy dir', async () => {
  // First attempt fails when the remote mount reports failure.
  const failed = fakeManager({ state: { remoteMountResult: { code: 1, stdout: '', stderr: 'sshfs: mount failed' } } })
  await assert.rejects(failed.manager.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/data', target: '/srv/mnt' }), /mount/i)
  assert.equal(failed.manager.list().length, 0, 'no mount record after a failed mount')
  const unmountCall = failed.calls.filter((c) => c.kind === 'remote').find((c) => c.command.includes('unmounted /srv/mnt'))
  assert.ok(unmountCall, 'best-effort remote cleanup ran after mount failure')
  const spawnEntry = failed.spawned[0]
  assert.equal(spawnEntry.child.killed, true, 'local server child killed after mount failure')
})

test('sshfs bootstrap failure surfaces a clear actionable error and cleans up', async () => {
  const { manager, calls } = fakeManager({ state: { remoteMountResult: { code: 127, stdout: '', stderr: 'sshfs is not available on the remote machine; install sshfs or make apt-get download sshfs work' } } })
  await assert.rejects(manager.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/data', target: '/srv/mnt' }), /sshfs is not available/i)
  assert.equal(calls.some((c) => c.kind === 'remote' && c.command.includes('unmounted /srv/mnt')), true)
})

test('a missing probe nodekey fails before spawning the server', async () => {
  const { manager, calls } = fakeManager({ runRemote: async (command) => {
    calls.push({ kind: 'remote', command })
    if (command.includes('genkey')) return { code: 0, stdout: '', stderr: '' }
    if (command.includes('printpub')) return { code: 0, stdout: 'not-a-nodekey\n', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  } })
  await assert.rejects(manager.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/data', target: '/srv/mnt' }), /nodekey/)
  assert.equal(calls.some((c) => c.kind === 'spawn'), false, 'no local server when the remote key cannot be resolved')
})

test('stopAll stops every local server and best-effort unmounts each remote mount', async () => {
  const { manager, calls, spawned } = fakeManager()
  await manager.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/data', target: '/srv/mnt' })
  await manager.mount({ machineKey: 'm-1', label: 'ally', source: '/srv/data2', target: '/srv/mnt2' })
  assert.equal(manager.list().length, 2)
  await manager.stopAll()
  assert.equal(manager.list().length, 0)
  assert.equal(spawned.every((s) => s.child?.killed), true)
  assert.equal(calls.filter((c) => c.kind === 'remote' && c.command.includes('fusermount3')).length >= 2, true)
})

test('descriptors and status text are redacted of the exact address and any tcp token', () => {
  assert.equal(redactMountText(`boom ${ADDRESS}`, ADDRESS).includes(ADDRESS), false)
  assert.equal(redactMountText('tcpabcdefghijklmnop').includes('tcpabcdefghijklmnop'), false)
})

test('mount source error never echoes a real bearer token from the rejected value', () => {
  const err = mountSourceError(`virt@ally:${ADDRESS}`)
  assert.ok(err)
  assert.equal(err.message.includes(ADDRESS), false)
})
