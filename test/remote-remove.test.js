import { test } from 'node:test'
import assert from 'node:assert/strict'
import { removeRemoteTree } from '../lib/remote-fs.js'
import { FakeFs, startFakeSsh } from './harness/fake-ssh.js'
import { createHost } from './harness/plugin-host.js'

const dir = '/project/tree'

function inMemorySftp(files, failures = {}) {
  const fs = new FakeFs(files)
  const calls = []
  const attrs = entry => ({ isDirectory: () => entry.type === 'dir' })
  const operation = (op, act) => async path => {
    calls.push([op, path])
    if (failures[path] === op) throw new Error('permission denied')
    return act(path)
  }
  const sftp = {
    lstat: operation('lstat', path => {
      const entry = fs.get(path)
      if (!entry) throw Object.assign(new Error('no such file'), { code: 2 })
      return attrs(entry)
    }),
    readdir: operation('readdir', path => fs.list(path).map(({ filename, entry }) => ({ filename, attrs: attrs(entry) }))),
    rmdir: operation('rmdir', path => fs.rmdir(path)),
    unlink: operation('unlink', path => fs.remove(path)),
  }
  return { fs, sftp, calls }
}

test('recursive remove completes at the exact entry limit, including nested directories and the root', async () => {
  const { fs, sftp, calls } = inMemorySftp({ '/project/tree/nested/file.txt': 'contents' })
  assert.deepEqual(await removeRemoteTree(sftp, dir, 3), { removed: 3, failed: 0, limited: false, error: null })
  assert.deepEqual(calls, [
    ['readdir', dir], ['readdir', dir + '/nested'], ['unlink', dir + '/nested/file.txt'],
    ['rmdir', dir + '/nested'], ['rmdir', dir],
  ])
  assert.equal(fs.has(dir), false)
})

test('recursive remove skips unfinished directories and siblings at the limit without counting failures', async () => {
  const { fs, sftp, calls } = inMemorySftp({
    '/project/tree/nested/first.txt': 'first',
    '/project/tree/nested/second.txt': 'second',
    '/project/tree/later.txt': 'later',
  })
  const result = await removeRemoteTree(sftp, dir, 3)
  assert.deepEqual(result, {
    removed: 1, failed: 0, limited: true,
    error: 'incomplete removal of /project/tree after removing 1 entry. reached the 3-entry limit',
  })
  assert.deepEqual(calls, [['readdir', dir], ['readdir', dir + '/nested'], ['unlink', dir + '/nested/first.txt']])
  assert.equal(fs.has(dir + '/nested/first.txt'), false)
  assert.equal(fs.has(dir + '/nested/second.txt'), true)
  assert.equal(fs.has(dir + '/later.txt'), true)
})

test('recursive remove counts SFTP failures once and still removes independent entries', async () => {
  const { fs, sftp, calls } = inMemorySftp({
    '/project/tree/blocked/file.txt': 'unreadable',
    '/project/tree/locked.txt': 'locked',
    '/project/tree/retained/file.txt': 'removable',
    '/project/tree/healthy.txt': 'removable',
  }, { '/project/tree/blocked': 'readdir', '/project/tree/locked.txt': 'unlink', '/project/tree/retained': 'rmdir' })
  const result = await removeRemoteTree(sftp, dir)
  assert.equal(result.removed, 2)
  assert.equal(result.failed, 3)
  assert.equal(result.limited, false)
  assert.match(result.error, /3 SFTP operation.*readdir.*permission denied/)
  assert.deepEqual(calls.filter(([op]) => op === 'rmdir'), [['rmdir', dir + '/retained']])
  assert.equal(fs.has(dir + '/healthy.txt'), false)
  assert.equal(fs.has(dir + '/retained'), true)
})

test('rw_remove reports and audits failed removal and successful retry separately', async t => {
  const fs = new FakeFs({ '/project/tree/nested/file.txt': 'removable' })
  const rmdir = fs.rmdir.bind(fs)
  fs.rmdir = path => {
    if (path === dir + '/nested') throw new Error('permission denied')
    return rmdir(path)
  }
  const srv = await startFakeSsh({ filesystem: fs, cwd: '/project' })
  t.after(() => srv.close())
  const host = await createHost({ config: { ...srv.machine({ workspace: '/project' }), auditLog: true } })
  t.after(() => host.dispose())
  const args = { path: dir, recursive: true }
  const result = await host.run('rw_remove', args)
  assert.equal(result.ok, false)
  assert.match(result.text, /incomplete removal.*after removing 1 entry.*rmdir.*nested/)
  assert.equal(fs.has(dir + '/nested/file.txt'), false)
  assert.equal(fs.has(dir + '/nested'), true)

  fs.rmdir = rmdir
  assert.deepEqual(await host.run('rw_remove', args), { ok: true, text: 'removed 2 entries under ' + dir })
  assert.equal(fs.has(dir), false)
  const audit = await host.call('/dsh-remote/audit', { method: 'GET' })
  const removal = audit.json.lines.filter(line => line.includes(' | remove | '))
  assert.deepEqual(removal.map(line => line.split(' | ').slice(2)), [
    ['remove', '1', result.text], ['remove', '0', 'remove -r ' + dir],
  ])
})
