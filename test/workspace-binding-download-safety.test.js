import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { requestSessionHint } from '../lib/binding.js'
import { mirrorDownloadTarget, assertDownloadHasNoSymlinks } from '../lib/mirror-paths.js'
import { createHost, machine } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'

test('query session hints decode once and JSON hints retain literal percent sequences', () => {
  for (const value of ['100%repo', '%2F', '中文%名字', 'C:\\work\\100%repo']) {
    const expected = { sessionId: value, local: value }
    assert.deepEqual(requestSessionHint({ url: '/?sessionId=' + encodeURIComponent(value) + '&local=' + encodeURIComponent(value) }), expected)
    assert.deepEqual(requestSessionHint({ url: '/' }, expected), expected)
  }
})

test('download targets use remote and local path grammars with separator-aware boundaries', () => {
  assert.equal(mirrorDownloadTarget('/mirror', '/project', '/project/src/中文%文件.js', path.posix), '/mirror/src/中文%文件.js')
  assert.equal(mirrorDownloadTarget('C:\\mirror', '/project', '/project/src/file.js', path.win32), 'C:\\mirror\\src\\file.js')
  assert.equal(mirrorDownloadTarget('/mirror', 'D:\\project', 'D:\\project\\src\\file.js', path.posix), '/mirror/src/file.js')
  assert.equal(mirrorDownloadTarget('C:\\mirror', 'D:\\project', 'd:/project/src/file.js', path.win32), 'C:\\mirror\\src\\file.js')
  for (const remote of ['/project-other/file', '/project/../victim', '/elsewhere/file', '/project']) {
    assert.throws(() => mirrorDownloadTarget('/mirror', '/project', remote, path.posix), error => error.httpStatus === 403)
  }
  assert.throws(() => mirrorDownloadTarget('C:\\mirror', 'D:\\project', 'E:\\file', path.win32), error => error.httpStatus === 403)
})

test('a symlinked MIRROR ROOT is a supported layout; a link BELOW it is still refused', (t) => {
  // Users relocate ~/.dsh (or one mirror) to another disk, and the plugin
  // picked that path — the root is not remote-controlled, so it may be a
  // symlink/junction. Only the segments below it are remote names, and those
  // must never traverse a link. Before the fix the root itself was lstat'd and
  // every rw_sync/download against a relocated mirror failed with the
  // "must be a regular file" message meant for a file.
  const base = mkdtempSync(path.join(tmpdir(), 'dsh-mirror-link-'))
  const real = path.join(base, 'real')
  const link = path.join(base, 'link')
  mkdirSync(real)
  try {
    try {
      symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      return t.skip('directory links are unavailable')
    }
    assert.doesNotThrow(() => assertDownloadHasNoSymlinks(link, path.join(link, 'a.txt')),
      'the mirror root itself may be a link')
    assert.doesNotThrow(() => assertDownloadHasNoSymlinks(link, path.join(link, 'sub', 'deep', 'b.txt')))

    const outside = path.join(base, 'outside')
    mkdirSync(outside)
    symlinkSync(outside, path.join(real, 'sub'), process.platform === 'win32' ? 'junction' : 'dir')
    assert.throws(
      () => assertDownloadHasNoSymlinks(link, path.join(link, 'sub', 'b.txt')),
      /symbolic link inside the workspace mirror/,
      'a link INSIDE the mirror must still be refused, and the message must name it',
    )
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('Windows downloads reject remote names that could redirect or alias local files', () => {
  for (const name of ['..\\..\\victim', 'src\\file', 'file:stream', 'NUL', 'COM1.txt', 'file.', 'file ', 'a?b']) {
    assert.throws(() => mirrorDownloadTarget('C:\\Users\\owner\\mirror', '/project', '/project/' + name, path.win32), error => error.httpStatus === 403, name)
  }
  for (const localPath of [path.posix, path.win32]) {
    assert.throws(() => mirrorDownloadTarget(localPath.resolve('/mirror'), '/project', '/project/.dsh-remote-meta.json', localPath), error => error.httpStatus === 403)
  }
  assert.throws(() => mirrorDownloadTarget('C:\\mirror', '/project', '/project/.DSH-REMOTE-META.JSON', path.win32), error => error.httpStatus === 403)
})

test('real SSH percent-named mirrors keep local-only listings on their own host', async t => {
  const srv = await startFakeSsh({ users: { root: { password: 'pw' } }, cwd: '/project', fs: { '/project/file': 'bound host' } })
  let host
  try {
    const own = machine({ host: '127.0.0.1', port: srv.port, username: 'root', password: 'pw', workspace: '/project' })
    // The active host deliberately cannot be contacted. Losing local context
    // must fail this test rather than accidentally using the same machine.
    const decoy = machine({ host: '127.0.0.2', port: 1, username: 'root', workspace: '/other' })
    host = await createHost({ machines: [own, decoy], currentId: decoy.id })
    const hostRoot = path.join(host.home, 'remote-workspaces', 'percent-host')
    for (const name of ['100%repo', '%2F', '中文%名字']) {
      const mirror = path.join(hostRoot, name)
      mkdirSync(mirror, { recursive: true })
      writeFileSync(path.join(mirror, '.dsh-remote-meta.json'), JSON.stringify({ host: own.host, port: own.port, username: own.username, remotePath: '/project' }))
      const local = '&local=' + encodeURIComponent(mirror)
      const ls = await host.call('/dsh-remote/ls?path=%2Fproject' + local, { method: 'GET' })
      assert.equal(ls.status, 200, ls.raw); assert.deepEqual(ls.json.items.map(item => item.name), ['file'])
    }
  } finally { await host?.dispose(); await srv.close() }
})
