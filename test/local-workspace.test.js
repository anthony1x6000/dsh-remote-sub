import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createHost } from './harness/plugin-host.js'
import { createLocalWorkspacePool, sameLocalPath } from '../lib/local-workspace.js'

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'dsh-local-workspace-'))
  const a = path.join(root, 'a'), b = path.join(root, 'b')
  await fs.mkdir(a); await fs.mkdir(b)
  await fs.writeFile(path.join(a, 'main.js'), 'first\r\nsecond\r\n')
  await fs.writeFile(path.join(b, 'private.txt'), 'other project')
  const sessions = { get: id => ({ a: { header: { cwd: a } }, b: { header: { cwd: b } } })[id] }
  const host = await createHost({ services: { sessions } })
  t.after(async () => { await host.dispose(); await fs.rm(root, { recursive: true, force: true }) })
  const get = (route, query = {}, id = 'a') => host.call('/dsh-remote/' + route + '?' + new URLSearchParams({ sessionId: id, workspace: 'local', ...query }), { method: 'GET' })
  const post = (route, body = {}, id = 'a') => host.call('/dsh-remote/' + route, { method: 'POST', body: { sessionId: id, workspace: 'local', ...body } })
  return { root, a, b, host, get, post }
}

test('local files use the recorded session root; unmarked remote routes fall back to the active machine', async t => {
  const { a, host, get } = await fixture(t)
  const context = await get('workspace-context')
  assert.equal(context.status, 200); assert.equal(context.json.kind, 'local'); assert.equal(context.json.root, a); assert.equal(context.json.host, '')
  const listed = await get('ls', { path: a })
  assert.equal(listed.status, 200); assert.ok(listed.json.items.some(f => f.name === 'main.js'))
  const posted = await host.call('/dsh-remote/ls', { body: { sessionId: 'a', workspace: 'local', path: a } })
  assert.equal(posted.status, 200); assert.ok(posted.json.items.some(f => f.name === 'main.js'))
  const unmarked = await host.call('/dsh-remote/ls?sessionId=a&path=' + encodeURIComponent(a), { method: 'GET' })
  assert.equal(unmarked.status, 409, `no active machine configured: ${unmarked.raw}`)
  assert.doesNotMatch(String(unmarked.json && unmarked.json.error), /this session is LOCAL/, unmarked.raw)
  assert.doesNotMatch(unmarked.raw, /main\.js/, 'unmarked remote routes must not serve the local workspace')
  const exec = { agent: { session: { header: { cwd: a } } } }
  await assert.rejects(() => host.tool('rw_read_file').execute({ path: 'main.js' }, exec), /rw_connect|rw_pick_workspace/)
  let forwarded = false
  for (const listener of host.listeners.get('tools/pre-execute') || []) {
    await listener({ ...exec, name: 'write', args: { path: 'main.js', content: 'native write' } }, () => { forwarded = true })
  }
  assert.equal(forwarded, true, 'native local Agent tools remain on the host path')
})

test('local /fs mkdir stays inside the session root and refuses cross-project, root and symlink escapes', async t => {
  const { a, b, get, post } = await fixture(t)
  const dir = path.join(a, 'new', 'nested')
  assert.equal((await post('fs', { op: 'mkdir', path: dir })).status, 200)
  assert.equal((await fs.stat(dir)).isDirectory(), true)
  assert.equal((await post('fs', { op: 'mkdir', path: path.join(b, 'private-dir') })).status, 403)
  assert.equal((await post('fs', { op: 'mkdir', path: a })).status, 403)
  assert.equal((await get('ls', { path: b })).status, 403)
  await fs.symlink(b, path.join(a, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal((await post('fs', { op: 'mkdir', path: path.join(a, 'escape', 'newdir') })).status, 403)
  const listed = await get('ls', { path: path.join(a, 'new') })
  assert.equal(listed.status, 200); assert.deepEqual(listed.json.items.map(f => f.name), ['nested'])
  assert.equal((await post('fs', { op: 'remove', path: path.join(a, 'new') })).status, 400)
  assert.equal((await fs.stat(path.join(a, 'new', 'nested'))).isDirectory(), true)
})

test('local workspace adapter roots every sftp operation in the session directory', async t => {
  const { a, b } = await fixture(t)
  const pool = await createLocalWorkspacePool(a)
  const disk = await pool.sftp()
  assert.equal((await disk.readFile(path.join(a, 'main.js'))).toString(), 'first\r\nsecond\r\n')
  assert.equal((await disk.stat(path.join(a, 'main.js'))).isFile(), true)
  assert.equal((await disk.lstat(path.join(a, 'main.js'))).isFile(), true)
  assert.equal(await disk.realpath(path.join(a, 'main.js')), await fs.realpath(path.join(a, 'main.js')))
  assert.equal((await disk.readPartial(path.join(a, 'main.js'), 2, 3)).toString(), 'rst')
  await assert.rejects(() => disk.readPartial(path.join(a, 'main.js'), 0, 5 * 1024 * 1024), /Invalid bounded read/)
  assert.ok((await disk.readdir(a)).some(entry => entry.filename === 'main.js'))

  const dir = path.join(a, 'new', 'nested'), file = path.join(dir, 'file.txt')
  await pool.mkdirTree(dir)
  await disk.writeFile(file, Buffer.from('new file'))
  assert.equal(await fs.readFile(file, 'utf8'), 'new file')
  await disk.setstat(file, { mode: 0o600 })
  if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600)
  const renamed = path.join(dir, 'renamed.txt')
  await disk.rename(file, renamed)
  await fs.writeFile(file, 'keep')
  await assert.rejects(() => disk.rename(file, renamed), error => error.code === 'EEXIST')
  assert.equal(await fs.readFile(file, 'utf8'), 'keep')
  await disk.renameOverwrite(file, renamed)
  assert.equal(await fs.readFile(renamed, 'utf8'), 'keep')
  await disk.unlink(renamed)

  await fs.symlink(b, path.join(dir, 'external'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(() => disk.readFile(path.join(dir, 'external', 'private.txt')), /outside/)
  await fs.symlink(b, path.join(a, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(() => pool.mkdirTree(path.join(a, 'escape', 'newdir')), /outside/)
  await pool.removeTree(path.join(a, 'new'))
  assert.equal(await fs.readFile(path.join(b, 'private.txt'), 'utf8'), 'other project')
  await assert.rejects(() => disk.readFile(path.join(a, 'missing.txt')), error => error.code === 'ENOENT')
  await assert.rejects(() => disk.mkdir(path.join(b, 'private-dir')), /outside/)

  const version = await pool.execFile('git', ['--version'], { timeoutMs: 5000 })
  assert.equal(version.code, 0); assert.match(version.stdout, /git version/)
  await assert.rejects(async () => pool.execFile('node', ['--version']), /Only read-only Git inspection/)
})

test('local adapter supports an aliased workspace root and rejects a root symlink retarget', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'dsh-local-alias-')); t.after(() => fs.rm(root, { recursive: true, force: true }))
  const project = path.join(root, 'project'), other = path.join(root, 'other'), alias = path.join(root, 'alias')
  await fs.mkdir(project); await fs.mkdir(other); await fs.writeFile(path.join(project, 'a.txt'), 'content')
  await fs.symlink(project, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const pool = await createLocalWorkspacePool(alias), disk = await pool.sftp()
  assert.equal((await disk.readFile(path.join(alias, 'a.txt'))).toString(), 'content')
  await fs.unlink(alias); await fs.symlink(other, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(() => disk.readFile(path.join(alias, 'a.txt')), /outside/)
})

test('local adapter refuses FIFOs instead of blocking the Web server', { skip: process.platform === 'win32' }, async t => {
  const { a } = await fixture(t)
  const pipe = path.join(a, 'dev.pipe')
  execFileSync('mkfifo', [pipe])
  const pool = await createLocalWorkspacePool(a), disk = await pool.sftp()
  await assert.rejects(() => disk.readFile(pipe), error => error.httpStatus === 415)
})

test('Windows workspace-root identity ignores case and separator differences', () => {
  assert.equal(sameLocalPath('C:\\Projects\\App', 'c:/projects/app', path.win32), true)
  assert.equal(sameLocalPath('C:\\Projects\\App', 'C:\\Projects\\App2', path.win32), false)
  assert.equal(sameLocalPath('/projects/app', '/projects/App', path.posix), false)
})
