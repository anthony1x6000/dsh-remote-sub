// Host/tool wiring for rw_mount: the LOCAL orchestrator serves one directory
// over a tailcat SFTP endpoint (spawned as a child process) and the REMOTE
// machine mounts it via sshfs. The tool is available from a LOCAL session,
// mounts are one-way, the bearer address never surfaces anywhere, and the
// plugin shutdown cleans up the local server and best-effort remote mount.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createHost, machine } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'

const ADDRESS = 'tcpGFwWCDTsU6FZSkuD945nlzx0Aq0w6veykwSAJJMQ7x2EjAZD2FrWCB8xr9JaSyBC0wt-zOqtoQZjET_ornHIcQVySb7VTg2ImFxWCCBp17UDWe3u5r7ISqsQauUh5eWMsl0g_Cq4XkYVUKzwGFpGQEt'
const PUBKEY = 'nodekey:6d93f3f1d25560205fa90cfe131c188c1191407a9c9358c95ab37e1a59866361'
const POSIX_ONLY = process.platform === 'win32' ? 'fake ssh/tailcat fixtures need /bin/sh' : false

function fakeMountTailcat(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-mount-tailcat-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bin = path.join(dir, 'tailcat')
  const logFile = path.join(dir, 'tailcat.log')
  // A long-lived stand-in for `tailcat serve --json`: logs argv, prints the
  // listen address as JSON, then blocks until killed.
  writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}
printf '%s\\n' '{"listenAddr":"${ADDRESS}"}'
exec sleep 300
`)
  chmodSync(bin, 0o755)
  return { bin, dir, logFile }
}

const localExec = (cwd, id = 'sess-local') => ({ agent: { id, session: { header: { cwd } } } })

/** Drive every tools/pre-execute listener like the host waterfall. */
async function preExecute(host, exec) {
  const listeners = host.listeners.get('tools/pre-execute') || []
  let i = 0
  const next = async () => {
    if (i >= listeners.length) return { kind: 'allow' }
    const listener = listeners[i++]
    return listener(exec, next)
  }
  return next()
}

async function invokeTool(host, name, args, exec) {
  const decision = await preExecute(host, { name, arguments: args, agent: exec.agent })
  if (decision.kind !== 'allow') {
    const error = new Error(decision.reason || 'denied')
    error.decision = decision
    throw error
  }
  return host.tool(name).execute(args, exec)
}

/** Reverse posixViaSh's `sh -c '<script>'` wrapper so assertions see the raw script. */
function unquotePosixCommand(cmd) {
  const s = String(cmd || '')
  const prefix = 'sh -c '
  if (!s.startsWith(prefix)) return s
  const q = s.slice(prefix.length)
  if (!q.startsWith("'") || !q.endsWith("'")) return s
  return q.slice(1, -1).replaceAll("'\\''", "'")
}

async function withMountHost(t, { onExec, recOverrides = {}, config = {}, audit = true } = {}) {
  const state = { mountFail: '' }
  const srv = await startFakeSsh({
    users: { root: { password: 'pw' } },
    fs: { '/srv': '' },
    cwd: '/srv',
    onExec: (cmd) => {
      if (onExec && onExec(cmd, state)) return onExec(cmd, state)
      if (cmd.includes('genkey --client') || cmd.includes('printpub')) return { code: 0, stdout: PUBKEY + '\n', stderr: '' }
      if (cmd.includes('sshfs')) {
        if (state.mountFail) return { code: 1, stdout: '', stderr: state.mountFail }
        return { code: 0, stdout: 'mounted /srv/mnt\n', stderr: '' }
      }
      if (cmd.includes('fusermount3')) return { code: 0, stdout: 'unmounted /srv/mnt\n', stderr: '' }
      if (cmd.includes('mountpoint')) return { code: 0, stdout: 'mounted /srv/mnt\n', stderr: '' }
      return undefined
    },
  })
  const tc = fakeMountTailcat(t)
  const rec = machine({
    id: 'm-ally', name: 'ally', host: '127.0.0.1', port: srv.port, username: 'root', password: 'pw',
    workspace: '/srv', hostKeyMode: 'off', credentialBackend: 'plain', backend: 'native',
    ...recOverrides,
  })
  const host = await createHost({
    machines: [rec], currentId: 'm-ally',
    config: {
      tailcatBinary: tc.bin, mountRemoteKey: 'mount-test', mountRemoteBinary: '',
      commandTimeoutMs: 3000, connectTimeoutMs: 1500, hostKeyMode: 'off', auditLog: audit,
      remoteSandbox: 'danger-full-access',
      ...config,
    },
  })
  const localDir = path.join(host.home, 'orchestrator-share')
  mkdirSync(localDir, { recursive: true })
  t.after(async () => {
    await host.dispose()
    await srv.close()
  })
  return { host, srv, tc, rec, localDir, state }
}

test('rw_mount mounts a LOCAL directory into a remote directory over tailcat and never exposes the bearer address', { skip: POSIX_ONLY }, async (t) => {
  const { host, srv, tc, localDir } = await withMountHost(t)
  const exec = localExec(localDir)
  const res = await invokeTool(host, 'rw_mount', { action: 'mount', source: localDir, target: '/srv/mnt' }, exec)
  assert.match(res.text, /Mounted /)
  assert.match(res.text, /\/srv\/mnt/)
  assert.match(res.text, /ally/)
  assert.match(res.text, /one-way/)
  assert.equal(res.text.includes(ADDRESS), false, 'mount output must not leak the address')
  assert.equal(JSON.stringify(res).includes('tcpGFwW'), false)
  // Local tailcat serve argv: flags precede the positional `files` service.
  const localLog = readFileSync(tc.logFile, 'utf8')
  assert.match(localLog, /serve --json --allow=nodekey:[0-9a-f]{64} --files=.*:rw files/)
  assert.equal(localLog.includes(ADDRESS), false, 'the listen address is stdout only, never argv/logged')
  assert.ok(localLog.includes(localDir), 'the local orchestrator directory is served')
  // Remote: key probe, private proxy/mount script, sshfs and the target mkdir.
  const scripts = srv.execLog.map(unquotePosixCommand)
  const ex = scripts.join('\n')
  assert.match(ex, /genkey --client --key=mount-test/)
  assert.match(ex, /--key=mount-test printpub/)
  assert.match(ex, /"\$sshfs_bin" 'virt@dummy:\/' '\/srv\/mnt' -o "ProxyCommand=\$HOME\/\.cache\/dsh-remote\/mount-[0-9a-f]+\/proxy\.sh,/)
  assert.match(ex, /mkdir -p '\/srv\/mnt'/)
  assert.match(ex, /mountpoint -q '\/srv\/mnt'/)
  // The address only appears inside the remote private proxy heredoc, never in
  // tool output, audit log, machine registry or status.
  const mountCmd = scripts.find((c) => c.includes('sshfs'))
  const markerAt = mountCmd.indexOf("<<'DSH_REMOTE_MOUNT_PROXY'")
  assert.ok(markerAt > 0, 'the private proxy heredoc must be present in the mount script')
  const beforeHeredoc = mountCmd.slice(0, markerAt)
  assert.equal(beforeHeredoc.includes(ADDRESS), false)
  const auditFile = path.join(host.root, 'audit.log')
  if (existsSync(auditFile)) {
    const auditText = readFileSync(auditFile, 'utf8')
    assert.equal(auditText.includes('tcpGFwW'), false, 'audit must be redacted')
    assert.match(auditText, /mount /)
  }
  assert.equal(JSON.stringify(host.readMachines()).includes('tcpGFwW'), false)

  // Status probes the remote mountpoint and lists the mount without the address.
  const status = await invokeTool(host, 'rw_mount', { action: 'status' }, exec)
  assert.match(status.text, /Mounts for ally/)
  assert.match(status.text, /\/srv\/mnt/)
  assert.match(status.text, /state=mounted/)
  assert.equal(status.text.includes(ADDRESS), false)
  assert.equal(JSON.stringify(status).includes('tcpGFwW'), false)
  // List also never carries the address.
  const list = await invokeTool(host, 'rw_mount', { action: 'list' }, exec)
  assert.match(list.text, /\/srv\/mnt/)
  assert.equal(list.text.includes(ADDRESS), false)

  // Same mount is idempotent (no second local server).
  const logLinesBefore = readFileSync(tc.logFile, 'utf8').trim().split('\n').length
  const again = await invokeTool(host, 'rw_mount', { action: 'mount', source: localDir, target: '/srv/mnt' }, exec)
  assert.match(again.text, /Mounted /)
  assert.equal(readFileSync(tc.logFile, 'utf8').trim().split('\n').length, logLinesBefore, 'idempotent mount does not spawn a second server')

  // Unmount stops the local server and runs the remote unmount script.
  const off = await invokeTool(host, 'rw_mount', { action: 'unmount', target: '/srv/mnt' }, exec)
  assert.match(off.text, /Unmounted \/srv\/mnt/)
  assert.match(scripts.join('\n'), /fusermount3 -u '\/srv\/mnt'/)
  const after = await invokeTool(host, 'rw_mount', { action: 'status' }, exec)
  assert.match(after.text, /No mounts for ally/)
})

test('rw_mount refuses the reverse direction (remote source) and steers to the dedicated remote tools', { skip: POSIX_ONLY }, async (t) => {
  const { host, srv, tc, localDir } = await withMountHost(t)
  const exec = localExec(localDir)
  for (const source of ['virt@ally:/srv/data', 'ally:/srv/data', 'ssh://ally/srv']) {
    await assert.rejects(
      invokeTool(host, 'rw_mount', { action: 'mount', source, target: '/srv/mnt' }, exec),
      (err) => /one-way|LOCAL/i.test(err.message)
        && /rw_read_file|rw_write_file|rw_exec/.test(err.message),
      `${source} must be refused as a remote source`,
    )
  }
  const refusedLog = existsSync(tc.logFile) ? readFileSync(tc.logFile, 'utf8') : ''
  assert.equal(refusedLog.match(/serve/g), null, 'no local server spawned for a refused direction')
  assert.equal(srv.execLog.some((c) => c.includes('sshfs')), false, 'no remote mount attempted')
  // A non-absolute remote target is rejected with a clear message.
  await assert.rejects(
    invokeTool(host, 'rw_mount', { action: 'mount', source: localDir, target: 'relative/mnt' }, exec),
    /absolute POSIX directory path/,
  )
  // An unknown action is a validation error.
  await assert.rejects(
    invokeTool(host, 'rw_mount', { action: 'bogus' }, exec),
    /action must be/,
  )
})

test('rw_mount failed mount cleans up the local server and the remote private directory', { skip: POSIX_ONLY }, async (t) => {
  const { host, srv, localDir, state } = await withMountHost(t)
  state.mountFail = `sshfs: cannot mount (address ${ADDRESS})`
  const exec = localExec(localDir)
  await assert.rejects(
    invokeTool(host, 'rw_mount', { action: 'mount', source: localDir, target: '/srv/mnt' }, exec),
    (err) => /mounting/i.test(err.message) && err.message.includes(ADDRESS) === false && /\[redacted\]/.test(err.message),
    'errors must be redacted of the bearer address',
  )
  assert.ok(srv.execLog.map(unquotePosixCommand).some((c) => c.includes('unmounted /srv/mnt')), 'best-effort remote cleanup ran after a failed mount')
  const status = await invokeTool(host, 'rw_mount', { action: 'status' }, exec)
  assert.match(status.text, /No mounts for ally/, 'no mount record after a failed mount')
})

test('rw_mount is a bootstrap tool visible to a LOCAL session', { skip: POSIX_ONLY }, async (t) => {
  const host = await createHost({
    config: {
      localTools: 'bootstrap',
      commandTimeoutMs: 1500, connectTimeoutMs: 1500, hostKeyMode: 'off', auditLog: false, remoteSandbox: 'danger-full-access',
    },
  })
  t.after(async () => { await host.dispose() })
  assert.ok(host.mod.LOCAL_BOOTSTRAP_TOOLS.includes('rw_mount'))
  assert.ok(host.tools.has('rw_mount'))
  // The guide names rw_mount and states the one-way rule.
  const { localSessionGuide } = await import('../lib/agent-ux.js')
  const guide = localSessionGuide()
  assert.match(guide, /rw_mount/)
  assert.match(guide, /one-way/)
  assert.match(guide, /reverse mount is not allowed/)
})

test('rw_mount obeys the remote sandbox: read-only denies, workspace-write allows, danger allows', { skip: POSIX_ONLY }, async (t) => {
  const { host, localDir } = await withMountHost(t, { config: { remoteSandbox: 'read-only' } })
  const exec = localExec(localDir)
  await assert.rejects(
    invokeTool(host, 'rw_mount', { action: 'mount', source: localDir, target: '/srv/mnt' }, exec),
    (err) => /\[sandbox: read-only\]/.test(err.message) && /read-only sessions may not open remote port forwards/.test(err.message),
  )
})

test('rw_mount workspace-write permits mounting and plugin shutdown unmounts cleanly', { skip: POSIX_ONLY }, async (t) => {
  const { host, srv, localDir } = await withMountHost(t, { config: { remoteSandbox: 'workspace-write' }, audit: false })
  const exec = localExec(localDir)
  const res = await invokeTool(host, 'rw_mount', { action: 'mount', source: localDir, target: '/srv/mnt' }, exec)
  assert.match(res.text, /Mounted /)
  // Disposing the host stops the local server and runs a best-effort remote unmount.
  await host.dispose()
  assert.ok(srv.execLog.map(unquotePosixCommand).some((c) => c.includes('unmounted /srv/mnt')), 'shutdown unmounts the remote target')
})
