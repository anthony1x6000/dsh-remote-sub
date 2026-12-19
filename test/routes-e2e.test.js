// End-to-end route tests against a REAL SSH connection (in-process fake server).
//
// Before this file, the fs surface — /ls and /fs mkdir — was exercised only through
// pure-logic helpers or not at all, because a real remote was required. Those
// routes are what the workspace picker calls, so "it compiled" was the only
// evidence they worked.
//
// Every assertion below is about user-visible behaviour: what the picker lists
// and whether it can create a remote directory.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { createHost, machine } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'

const TREE = {
  '/home/user/README.md': '# hello\n',
  '/home/user/src/index.js': 'export const x = 1\n',
  '/home/user/big.txt': 'x'.repeat(5000),
  '/home/user/bin.dat': Buffer.from([0x00, 0x01, 0x02, 0xff, 0x00]),
  '/home/user/docs/a.txt': 'a\n',
  '/home/user/docs/nested/b.txt': 'b\n',
}

/** Boot a host bound to a fake remote that has TREE, and make it the current machine. */
async function withRemote(config = {}, fn) {
  const srv = await startFakeSsh({ users: { root: { password: 'pw' } }, fs: TREE, cwd: '/home/user' })
  const rec = machine({ host: '127.0.0.1', port: srv.port, username: 'root', password: 'pw', workspace: '/home/user' })
  const host = await createHost({ machines: [rec], config })
  try {
    const cur = await host.call('/dsh-remote/current', { body: { id: rec.id } })
    assert.equal(cur.json.ok, true, 'binding the machine must succeed')
    await fn({ host, srv, rec })
  } finally {
    await host.dispose()
    await srv.close()
  }
}

const q = (p) => '?path=' + encodeURIComponent(p)

test('/status reports the bound machine and its workspace', async () => {
  await withRemote({}, async ({ host, srv }) => {
    const r = await host.call('/dsh-remote/status', { method: 'GET' })
    assert.equal(r.status, 200)
    assert.equal(r.json.host, '127.0.0.1')
    assert.equal(r.json.port, srv.port)
    assert.equal(r.json.username, 'root')
    assert.equal(r.json.workspace, '/home/user')
    assert.equal(r.json.activeSource, 'machine')
  })
})

test('/machines reports whether a machine is connected RIGHT NOW, not just a past latency', async () => {
  // The settings row used to show only `latencyMs` from the last probe — a historical
  // fact. `connected` is the live state: false before anything dialed, true once a
  // real command has gone through a pool bound to that machine.
  await withRemote({}, async ({ host, rec }) => {
    const before = await host.call('/dsh-remote/machines', { method: 'GET' })
    assert.equal(before.json.machines[0].connected, false, 'nothing has connected yet')

    const ls = await host.call('/dsh-remote/ls' + q('/home/user'), { method: 'GET' })
    assert.equal(ls.status, 200, `the listing must work: ${ls.raw.slice(0, 200)}`)

    const after = await host.call('/dsh-remote/machines', { method: 'GET' })
    const row = after.json.machines.find((m) => m.id === rec.id)
    assert.equal(row.connected, true, 'after a real command the machine is connected')
  })
})

test('/ls lists a directory with types and sizes, and reports a missing dir instead of failing', async () => {
  await withRemote({}, async ({ host }) => {
    const ok = await host.call('/dsh-remote/ls' + q('/home/user'), { method: 'GET' })
    assert.equal(ok.status, 200)
    const names = ok.json.items.map((i) => i.name).sort()
    assert.deepEqual(names, ['README.md', 'big.txt', 'bin.dat', 'docs', 'src'])
    const dir = ok.json.items.find((i) => i.name === 'docs')
    assert.equal(dir.type, 'dir')
    const file = ok.json.items.find((i) => i.name === 'README.md')
    assert.equal(file.type, 'file')
    assert.equal(file.size, 8)
    assert.equal(file.path, '/home/user/README.md', 'each item carries its full path for the UI')
    assert.equal(ok.json.missing, false)
    assert.equal(ok.json.platform, 'posix')

    const missing = await host.call('/dsh-remote/ls' + q('/home/user/nope'), { method: 'GET' })
    assert.equal(missing.status, 200, 'a missing directory is a normal answer, not a 500')
    assert.equal(missing.json.missing, true)
    assert.deepEqual(missing.json.items, [])
  })
})

test('/fs mkdir creates a remote directory and rejects unknown operations', async () => {
  await withRemote({}, async ({ host, srv }) => {
    const mk = await host.call('/dsh-remote/fs', { body: { op: 'mkdir', path: '/home/user/created' } })
    assert.equal(mk.json.ok, true, `mkdir failed: ${mk.json.error}`)
    assert.ok(srv.fs.has('/home/user/created'))

    const unknown = await host.call('/dsh-remote/fs', { body: { op: 'nonsense' } })
    assert.equal(unknown.status, 400)
    assert.match(String(unknown.json.error), /unknown op/)
  })
})

test('/home resolves the remote home directory through the shell', async () => {
  await withRemote({}, async ({ host, srv }) => {
    const r = await host.call('/dsh-remote/home', { body: {} })
    assert.equal(r.json.ok, true, `home failed: ${r.json.error}`)
    assert.equal(r.json.home, '/home/user', '`echo ~` is answered by the remote shell')
    assert.ok(srv.execLog.some((c) => /echo ~/.test(c)), 'the route must ask the remote, not guess')
  })
})

test('/workspace switches the bound workspace, and /status follows', async () => {
  await withRemote({}, async ({ host }) => {
    const w = await host.call('/dsh-remote/workspace', { body: { path: '/home/user/src' } })
    assert.equal(w.status, 200)
    const st = await host.call('/dsh-remote/status', { method: 'GET' })
    assert.equal(st.json.workspace, '/home/user/src')
  })
})

test('auditLog records file operations, and /audit returns them', async () => {
  await withRemote({ auditLog: true }, async ({ host }) => {
    await host.call('/dsh-remote/fs', { body: { op: 'mkdir', path: '/home/user/audited-dir' } })
    const a = await host.call('/dsh-remote/audit?limit=50', { method: 'GET' })
    assert.equal(a.json.ok, true)
    assert.equal(a.json.auditEnabled, true)
    assert.ok(a.json.lines.length > 0, 'a mkdir with auditLog on must produce an audit line')
    assert.ok(a.json.lines.some((l) => /audited-dir/.test(l)), `audit lines: ${JSON.stringify(a.json.lines).slice(0, 200)}`)
  })
})

test('/ssh-config lists the Host blocks of the configured ssh config file', async () => {
  // The suite points DSH_REMOTE_SSH_CONFIG at a temp file (test/setup-isolated.mjs),
  // so this asserts both the parser AND the isolation: the REAL ~/.ssh/config is
  // never read or written by a test run.
  const cfgPath = process.env.DSH_REMOTE_SSH_CONFIG
  assert.ok(cfgPath, 'the suite must isolate the ssh config file')
  mkdirSync(path.dirname(cfgPath), { recursive: true })
  writeFileSync(cfgPath, 'Host mybox\n  HostName 10.1.2.3\n  User someone\n  Port 2200\n', 'utf8')
  const host = await createHost()
  try {
    const r = await host.call('/dsh-remote/ssh-config', { method: 'GET' })
    assert.equal(r.json.ok, true)
    assert.equal(r.json.present, true)
    assert.equal(r.json.file, cfgPath, 'the route must read the file the suite isolated')
    const entry = r.json.entries.find((e) => e.host === 'mybox')
    assert.ok(entry, `entries: ${JSON.stringify(r.json.entries)}`)
    assert.equal(entry.hostName, '10.1.2.3')
    assert.equal(entry.port, 2200)
  } finally {
    await host.dispose()
    if (existsSync(cfgPath)) writeFileSync(cfgPath, '', 'utf8')
  }
})
