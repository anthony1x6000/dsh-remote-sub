// A session with no mirror keeps the machine IT connected to: another session's
// rw_connect or rw_pick_workspace must never retarget its commands.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { createHost } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'

const session = (id, parentSession) => ({
  agent: { id: `agent-${id}`, session: { id, header: { cwd: '/local/repo', ...(parentSession ? { parentSession } : {}) } } },
})

async function withTwoMachines(fn) {
  const boot = (name) => startFakeSsh({
    users: { [name]: { password: 'pw' } },
    fs: { [`/srv/${name}/file.txt`]: name, [`/srv/${name}-two/file.txt`]: name },
    cwd: `/srv/${name}`,
    onExec: (cmd) => (/whoami-host/.test(cmd) ? { stdout: `HOST=${name}\n`, code: 0 } : null),
  })
  const [alpha, beta] = await Promise.all([boot('alpha'), boot('beta')])
  const record = (name, srv) => ({
    id: `m-${name}`, name, host: '127.0.0.1', port: srv.port, username: name, password: 'pw', workspace: `/srv/${name}`,
  })
  const host = await createHost({
    machines: [record('alpha', alpha), record('beta', beta), { id: 'm-dead', name: 'dead', host: '127.0.0.1', port: 1, username: 'dead', password: 'pw' }],
    config: { localTools: 'all', commandTimeoutMs: 5000, connectTimeoutMs: 5000 },
  })
  const run = (name, args, exec) => host.tool(name).execute(args, exec)
  const where = async (exec) => (await run('rw_exec', { command: 'whoami-host' }, exec)).text.match(/HOST=(\w+)/)?.[1]
  try {
    await fn({ host, run, where, alpha, beta })
  } finally {
    await host.dispose()
    await alpha.close()
    await beta.close()
  }
}

test('another session connecting elsewhere does not move this one', async () => {
  await withTwoMachines(async ({ run, where }) => {
    const a = session('a')
    const b = session('b')
    await run('rw_connect', { machineId: 'm-alpha' }, a)
    await run('rw_connect', { machineId: 'm-beta' }, b)
    assert.equal(await where(a), 'alpha')
    assert.equal(await where(b), 'beta')
    assert.match((await run('rw_info', {}, a)).text, /alpha@127\.0\.0\.1/)
  })
})

test('two sessions connecting at the same time each reach their own machine', async () => {
  await withTwoMachines(async ({ run, where }) => {
    const a = session('a')
    const b = session('b')
    const [ra, rb] = await Promise.all([
      run('rw_connect', { machineId: 'm-alpha' }, a),
      run('rw_connect', { machineId: 'm-beta' }, b),
    ])
    assert.match(ra.text, /as alpha/)
    assert.match(rb.text, /as beta/)
    assert.equal(await where(a), 'alpha')
    assert.equal(await where(b), 'beta')
  })
})

test('a session that never connected keeps the machine it first used', async () => {
  await withTwoMachines(async ({ run, where }) => {
    await run('rw_connect', { machineId: 'm-alpha' }, session('a'))
    const late = session('late')
    assert.equal(await where(late), 'alpha')
    await run('rw_connect', { machineId: 'm-beta' }, session('b'))
    assert.equal(await where(late), 'alpha')
  })
})

test('a subagent starts on its parent machine, and its own connect stays its own', async () => {
  await withTwoMachines(async ({ run, where }) => {
    const parent = session('parent')
    await run('rw_connect', { machineId: 'm-alpha' }, parent)
    await run('rw_connect', { machineId: 'm-beta' }, session('other'))
    const child = session('child', 'parent')
    assert.equal(await where(child), 'alpha')
    await run('rw_connect', { machineId: 'm-beta' }, child)
    assert.equal(await where(child), 'beta')
    assert.equal(await where(parent), 'alpha')
  })
})

test('a failed connect leaves the session where it was and says so', async () => {
  await withTwoMachines(async ({ run, where }) => {
    const a = session('a')
    await run('rw_connect', { machineId: 'm-alpha' }, a)
    const failed = await run('rw_connect', { machineId: 'm-dead' }, a).then((r) => r.text, (e) => e.message)
    assert.match(failed, /still (?:runs|targets).*alpha@127\.0\.0\.1/)
    assert.equal(await where(a), 'alpha')
  })
})

test('rw_pick_workspace moves only the calling session', async () => {
  await withTwoMachines(async ({ run }) => {
    const a = session('a')
    const b = session('b')
    await run('rw_connect', { machineId: 'm-alpha' }, a)
    await run('rw_connect', { machineId: 'm-alpha' }, b)
    const picked = await run('rw_pick_workspace', { path: '/srv/alpha-two' }, b)
    assert.doesNotMatch(picked.text, /still bound to/)
    assert.equal((await run('rw_exec', { command: 'whoami-host' }, a)).execution.cwd, '/srv/alpha')
    assert.equal((await run('rw_exec', { command: 'whoami-host' }, b)).execution.cwd, '/srv/alpha-two')
  })
})

test('the session machine survives a plugin restart', async () => {
  await withTwoMachines(async ({ host, run }) => {
    const a = session('a')
    await run('rw_connect', { machineId: 'm-alpha' }, a)
    await run('rw_connect', { machineId: 'm-beta' }, session('b'))
    const again = await import(`../lib/index.js?restart=${Math.random()}`)
    const tools = new Map()
    await again.apply({ ...host.ctx, tools: { register: (t) => tools.set(t.name, t) } }, host.config)
    const res = await tools.get('rw_exec').execute({ command: 'whoami-host' }, a)
    assert.match(res.text, /HOST=alpha/)
  })
})

test('command output names the machine and directory it ran in', async () => {
  await withTwoMachines(async ({ host, run }) => {
    const a = session('a')
    await run('rw_connect', { machineId: 'm-alpha' }, a)
    const value = await run('rw_exec', { command: 'whoami-host' }, a)
    const shown = host.tool('rw_exec').output.render({}, value)[0].text
    assert.match(shown, /^\[alpha@127\.0\.0\.1:\/srv\/alpha\]\n/)
  })
})

test('a missing workspace names the machine; an unreachable one is not called missing', async () => {
  await withTwoMachines(async ({ run, alpha }) => {
    const a = session('a')
    await run('rw_connect', { machineId: 'm-alpha' }, a)
    assert.match((await run('rw_pick_workspace', { path: '/srv/none' }, a)).text, /not a directory.*\/srv\/none.*alpha@127\.0\.0\.1/)
    await alpha.close()
    const down = await run('rw_pick_workspace', { path: '/srv/alpha-two' }, a).then((r) => r.text, (e) => e.message)
    assert.doesNotMatch(down, /not a directory/)
    assert.match(down, /alpha@127\.0\.0\.1/)
  })
})

test('a connected session gets no first-use guide again after a restart', async () => {
  await withTwoMachines(async ({ host, run }) => {
    const a = session('a')
    await run('rw_connect', { machineId: 'm-alpha' }, a)
    const delivered = []
    const agent = { ...a.agent, inbox: { prepend: (_when, message) => delivered.push(message) } }
    for (const hook of host.listeners.get('tools/pre-execute')) await hook({ name: 'rw_exec', agent }, async () => ({ kind: 'allow' }))
    assert.equal(delivered.length, 0)
  })
})

test('upload and exec accept the argument names agents reach for', async () => {
  await withTwoMachines(async ({ host, run, alpha }) => {
    const a = session('a')
    await run('rw_connect', { machineId: 'm-alpha' }, a)
    const local = path.join(host.home, 'up.txt')
    writeFileSync(local, 'payload')
    await run('rw_upload', { localPath: local, remotePath: '/srv/alpha/up.txt' }, a)
    assert.equal(alpha.fs.readText('/srv/alpha/up.txt'), 'payload')
    assert.match((await run('rw_download', { remotePath: '/srv/alpha/up.txt' }, a)).text, /downloaded 7 bytes/)
    const res = await run('rw_exec', { command: 'whoami-host', workdir: '/srv/alpha-two' }, a)
    assert.equal(res.execution.cwd, '/srv/alpha-two')
  })
})

test('a refused download destination says where downloads may go', async () => {
  await withTwoMachines(async ({ run }) => {
    const a = session('a')
    await run('rw_connect', { machineId: 'm-alpha' }, a)
    const err = await run('rw_download', { path: '/srv/alpha/file.txt', localPath: '/elsewhere/file.txt' }, a).then(() => null, (e) => e)
    assert.match(err.message, /omit localPath/i)
  })
})
