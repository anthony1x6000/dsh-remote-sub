// Plugin-level wiring for the session-scoped tailcat tunnel: the first
// session-bound remote call starts a bounded tailcat server over the normal
// SSH connection, re-points the session's pool at the generated address with
// isolated OpenSSH arguments, and releases the tunnel when the last holder
// leaves. The generated bearer address must never surface in status, machine
// records, audit logs, tool results or errors.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createHost, machine } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'

const ADDRESS = 'tcpGFwWCDTsU6FZSkuD945nlzx0Aq0w6veykwSAJJMQ7x2EjAZD2FrWCB8xr9JaSyBC0wt-zOqtoQZjET_ornHIcQVySb7VTg2ImFxWCCBp17UDWe3u5r7ISqsQauUh5eWMsl0g_Cq4XkYVUKzwGFpGQEt'
const PUBKEY = 'nodekey:6d93f3f1d25560205fa90cfe131c188c1191407a9c9358c95ab37e1a59866361'
const POSIX_ONLY = process.platform === 'win32' ? 'fake ssh/tailcat fixtures need /bin/sh' : false

function fakeTailcat(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-tc-fake-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bin = path.join(dir, 'tailcat')
  const logFile = path.join(dir, 'tailcat.log')
  writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}
printf '%s\\n' ${JSON.stringify(PUBKEY)}
exit 0
`)
  chmodSync(bin, 0o755)
  return { bin, dir, logFile }
}

function fakeTunnelSsh(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-tc-ssh-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bin = path.join(dir, 'ssh')
  const logFile = path.join(dir, 'ssh.log')
  writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}
printf 'ok\\n'
exit 0
`)
  chmodSync(bin, 0o755)
  return { bin, logFile }
}

const sessionExec = (cwd, id = 'sess-1') => ({ agent: { id, session: { header: { cwd } } } })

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

async function emit(host, event, payload) {
  for (const listener of host.listeners.get(event) || []) await listener(payload)
}

async function withTunnelHost(t, { tailcatSession = true, onExec, jobs = null, audit = false, recOverrides = {} } = {}) {
  const state = { launchFail: false, launchResult: null }
  const srv = await startFakeSsh({
    users: { root: { password: 'pw' } },
    fs: { '/ws/a.txt': 'A' },
    cwd: '/ws',
    onExec: (cmd) => {
      if (onExec && onExec(cmd, state)) return onExec(cmd, state)
      if (cmd.includes('systemd-run --user --unit=dsh-remote-tailcat-')) {
        if (state.launchFail) return { code: 1, stdout: '', stderr: `tailcat panicked at ${ADDRESS}` }
        return { code: 0, stdout: state.launchResult || ADDRESS, stderr: '' }
      }
      if (cmd.includes('systemctl --user stop dsh-remote-tailcat-')) return { code: 0, stdout: '', stderr: '' }
      return undefined
    },
  })
  const tc = fakeTailcat(t)
  const tunnelSsh = fakeTunnelSsh(t)
  const rec = machine({
    id: 'm-tc', name: 'tc-box', host: '127.0.0.1', port: srv.port, username: 'root', password: 'pw',
    workspace: '/ws', hostKeyMode: 'off', credentialBackend: 'plain', tailcatSession, backend: 'native', sshBinary: tunnelSsh.bin,
    ...recOverrides,
  })
  const host = await createHost({
    machines: [rec], currentId: 'm-tc',
    services: jobs ? { jobs } : {},
    config: {
      tailcatBinary: tc.bin, tailcatKey: 'client-test', tailcatSessionMaxRuntimeSec: 60,
      commandTimeoutMs: 1500, connectTimeoutMs: 1500, hostKeyMode: 'off', auditLog: audit,
    },
  })
  // A session workspace inside this machine's mirror binds the tool calls.
  const mirror = path.join(host.root, '127.0.0.1-root-' + srv.port, 'ws')
  mkdirSync(mirror, { recursive: true })
  writeFileSync(path.join(mirror, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.1', port: srv.port, username: 'root', remotePath: '/ws',
  }))
  t.after(async () => {
    await host.dispose()
    await srv.close()
  })
  const launches = () => srv.execLog.filter((c) => c.includes('systemd-run --user --unit=dsh-remote-tailcat-'))
  const stops = () => srv.execLog.filter((c) => c.includes('systemctl --user stop dsh-remote-tailcat-'))
  return { host, srv, tc, tunnelSsh, rec, mirror, state, launches, stops }
}

test('a session-bound rw_* call starts the tunnel over the normal path and dials the generated address with isolated ssh args', { skip: POSIX_ONLY }, async (t) => {
  const { host, tc, tunnelSsh, mirror, launches } = await withTunnelHost(t, { audit: true })
  const exec = sessionExec(mirror, 'sess-a')
  const res = await invokeTool(host, 'rw_exec', { command: 'echo hi' }, exec)
  assert.match(res.text, /ok/, `rw_exec should answer through the tunnel stub: ${JSON.stringify(res)}`)
  assert.equal(launches().length, 1, 'tunnel must be launched exactly once, before the first command')
  assert.match(readFileSync(tc.logFile, 'utf8'), /genkey --client --key=client-test[\s\S]*--key=client-test printpub/)
  const sshLog = readFileSync(tunnelSsh.logFile, 'utf8')
  assert.match(sshLog, /-F \/dev\/null/, 'the tunnel dial must ignore ~/.ssh/config')
  assert.match(sshLog, /BatchMode=yes/)
  assert.match(sshLog, /PreferredAuthentications=none/)
  assert.match(sshLog, /StrictHostKeyChecking=no/)
  assert.match(sshLog, /UserKnownHostsFile=\/dev\/null/)
  assert.match(sshLog, /ProxyCommand='[^']*tailcat' '--key=client-test' 'tcp/)
  assert.doesNotMatch(sshLog, / -p /, 'the tunnel destination is port 22')
  assert.doesNotMatch(sshLog, / -l /, 'no user is passed to the isolated tunnel dial')
  // status and machine views may expose safe tunnel state but never the address
  const st = await host.call('/dsh-remote/status?sessionId=' + encodeURIComponent('sess-a'), { method: 'GET' })
  assert.equal(st.status, 200)
  assert.equal(st.json.tailcatSession.active, true)
  assert.equal(JSON.stringify(st.json).includes('tcpGFwW'), false)
  const list = await host.call('/dsh-remote/machines', { method: 'GET' })
  assert.equal(JSON.stringify(list.json).includes('tcpGFwW'), false)
  const row = list.json.machines.find((m) => m.id === 'm-tc')
  assert.equal(row.tailcatTunnel.active, true)
  assert.equal(row.tailcatTunnel.enabled, true)
  assert.equal(JSON.stringify(host.readMachines()).includes('tcpGFwW'), false)
  assert.equal(JSON.stringify(host.readMachines()).includes('tailcatTunnel'), false)
  const auditFile = path.join(host.root, 'audit.log')
  if (existsSync(auditFile)) assert.equal(readFileSync(auditFile, 'utf8').includes('tcpGFwW'), false)
})

test('rw_disconnect releases the tunnel for its holder and stops the remote unit', { skip: POSIX_ONLY }, async (t) => {
  const { host, mirror, stops } = await withTunnelHost(t)
  const exec = sessionExec(mirror, 'sess-b')
  await invokeTool(host, 'rw_exec', { command: 'echo hi' }, exec)
  assert.equal(stops().length, 0)
  const res = await host.tool('rw_disconnect').execute({}, exec)
  assert.match(res.text, /disconnected/)
  assert.equal(stops().length, 1, 'disconnect must stop the unit')
  assert.equal(stops()[0].includes('dsh-remote-tailcat-'), true)
  const status = await host.call('/dsh-remote/status?sessionId=' + encodeURIComponent('sess-b'), { method: 'GET' })
  assert.equal(status.json.tailcatSession.active, false)
})

test('two sessions share one tunnel and only the last holder stops it', { skip: POSIX_ONLY }, async (t) => {
  const { host, mirror, launches, stops } = await withTunnelHost(t)
  const a = sessionExec(mirror, 'sess-a')
  const b = sessionExec(mirror, 'sess-b')
  await invokeTool(host, 'rw_exec', { command: 'echo a' }, a)
  await invokeTool(host, 'rw_exec', { command: 'echo b' }, b)
  assert.equal(launches().length, 1, 'the second holder reuses the live tunnel')
  await host.tool('rw_disconnect').execute({}, a)
  assert.equal(stops().length, 0, 'a remaining holder keeps the unit running')
  await host.tool('rw_disconnect').execute({}, b)
  assert.equal(stops().length, 1)
})

test('agent idle keeps the tunnel across turns (24h persistence, no stop)', { skip: POSIX_ONLY }, async (t) => {
  const jobs = { list: () => [], events: { subscribe: () => () => {} } }
  const { host, mirror, stops } = await withTunnelHost(t, { jobs })
  const exec = sessionExec(mirror, 'sess-idle')
  await invokeTool(host, 'rw_exec', { command: 'echo hi' }, exec)
  jobs.list = () => [{ id: 'job-1', owner: 'sess-idle', status: 'running' }]
  await emit(host, 'agent/status', { agent: exec.agent, status: 'idle' })
  assert.equal(stops().length, 0, 'a live background job keeps the tunnel alive')
  jobs.list = () => [{ id: 'job-1', owner: 'sess-idle', status: 'completed' }]
  await emit(host, 'agent/status', { agent: exec.agent, status: 'idle' })
  assert.equal(stops().length, 0, 'idle must NOT stop the tunnel; it persists across turns for its lifetime')
})

test('agent disposal detaches the holder without stopping the persistent tunnel', { skip: POSIX_ONLY }, async (t) => {
  const { host, mirror, stops } = await withTunnelHost(t)
  const exec = sessionExec(mirror, 'sess-gone')
  await invokeTool(host, 'rw_exec', { command: 'echo hi' }, exec)
  await emit(host, 'agent/disposed', { agent: exec.agent })
  assert.equal(stops().length, 0, 'disposal forgets the holder; the 24h tunnel stays up')
})

test('plugin shutdown stops every active tunnel', { skip: POSIX_ONLY }, async (t) => {
  const { host, mirror, stops } = await withTunnelHost(t)
  const exec = sessionExec(mirror, 'sess-shutdown')
  await invokeTool(host, 'rw_exec', { command: 'echo hi' }, exec)
  await host.dispose()
  assert.equal(stops().length, 1, 'disposing the host must stop the unit')
})

test('a failed tunnel launch is denied with a redacted reason and can be retried', { skip: POSIX_ONLY }, async (t) => {
  const { host, mirror, state, launches, launches: _l } = await withTunnelHost(t)
  const exec = sessionExec(mirror, 'sess-fail')
  state.launchFail = true
  const denied = await preExecute(host, { name: 'rw_exec', arguments: { command: 'echo hi' }, agent: exec.agent })
  assert.equal(denied.kind, 'deny')
  assert.equal(String(denied.reason).includes('tcpGFwW'), false, 'a denied call must not leak the address')
  assert.match(denied.reason, /\[redacted\]/)
  state.launchFail = false
  const retry = await invokeTool(host, 'rw_exec', { command: 'echo hi' }, exec)
  assert.match(retry.text, /ok/)
  assert.equal(launches().length, 2, 'the first failed launch was cleaned up and the retry started a fresh one')
})

test('a static tailcat address takes precedence and never starts a session tunnel', { skip: POSIX_ONLY }, async (t) => {
  const { host, mirror, launches } = await withTunnelHost(t, { recOverrides: { tailcatAddress: ADDRESS } })
  const exec = sessionExec(mirror, 'sess-static')
  const decision = await preExecute(host, { name: 'rw_exec', arguments: { command: 'echo hi' }, agent: exec.agent })
  assert.equal(decision.kind, 'allow')
  assert.equal(launches().length, 0, 'a static tailcat machine uses its configured address, not a session server')
})

test('settings probes never start a session tunnel', { skip: POSIX_ONLY }, async (t) => {
  const { host, srv, launches } = await withTunnelHost(t)
  const probe = await host.call('/dsh-remote/test-connect', {
    method: 'POST',
    body: { id: 'm-tc', host: '127.0.0.1', port: srv.port, username: 'root', password: 'pw', tailcatSession: true },
  })
  assert.equal(probe.status, 200, `probe failed: ${probe.raw}`)
  assert.equal(launches().length, 0, 'testing connection must not start a session server')
})

test('rw_connect bootstraps the session tunnel for the active machine and disconnect stops it', { skip: POSIX_ONLY }, async (t) => {
  // No mirror: drive the active-machine path used right after rw_connect.
  const state = { launchFail: false }
  const srv = await startFakeSsh({
    users: { root: { password: 'pw' } }, fs: { '/ws': '' }, cwd: '/ws',
    onExec: (cmd) => {
      if (cmd.includes('systemd-run --user --unit=dsh-remote-tailcat-')) return { code: 0, stdout: ADDRESS, stderr: '' }
      if (cmd.includes('systemctl --user stop dsh-remote-tailcat-')) return { code: 0, stdout: '', stderr: '' }
      return undefined
    },
  })
  const tc = fakeTailcat(t)
  const tunnelSsh = fakeTunnelSsh(t)
  const host = await createHost({
    machines: [machine({
      id: 'm-active', name: 'active-box', host: '127.0.0.1', port: srv.port, username: 'root', password: 'pw',
      workspace: '/ws', hostKeyMode: 'off', credentialBackend: 'plain', tailcatSession: true, backend: 'native', sshBinary: tunnelSsh.bin,
    })],
    config: {
      tailcatBinary: tc.bin, tailcatKey: 'client-test', tailcatSessionMaxRuntimeSec: 60,
      commandTimeoutMs: 1500, connectTimeoutMs: 1500, hostKeyMode: 'off',
    },
  })
  t.after(async () => { await host.dispose(); await srv.close() })
  const exec = sessionExec(undefined, 'sess-active')
  const res = await host.tool('rw_connect').execute({ machineId: 'm-active' }, exec)
  assert.match(res.text, /pick a workspace/, `rw_connect failed: ${JSON.stringify(res)}`)
  assert.ok(srv.execLog.some((c) => c.includes('systemd-run --user --unit=dsh-remote-tailcat-')), 'rw_connect must bootstrap the tunnel')
  const status = await host.call('/dsh-remote/status', { method: 'GET' })
  assert.equal(status.json.tailcatSession.active, true)
  const disc = await host.tool('rw_disconnect').execute({}, exec)
  assert.match(disc.text, /disconnected/)
  assert.ok(srv.execLog.some((c) => c.includes('systemctl --user stop dsh-remote-tailcat-')))
  const after = await host.call('/dsh-remote/status', { method: 'GET' })
  assert.equal(after.json.tailcatSession.active, false)
})
