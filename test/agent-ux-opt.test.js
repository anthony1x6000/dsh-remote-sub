import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { buildSftpSurface } from '../lib/sftp-surface.js'
import { classifyError } from '../lib/errors.js'
import { createHost } from './harness/plugin-host.js'

test('sftp fastPut/fastGet have no timeout while metadata ops keep commandTimeoutMs', async () => {
  const sftp = new EventEmitter()
  sftp.fastPut = (_lp, _rp, _opts, cb) => { setTimeout(() => cb(null), 60) }
  sftp.fastGet = (_rp, _lp, _opts, cb) => { setTimeout(() => cb(null), 60) }
  sftp.stat = (_p, cb) => { setTimeout(() => cb(null, { size: 1 }), 60) }
  const surface = buildSftpSurface(sftp, { commandTimeoutMs: 25 })
  await surface.fastPut('/a', '/b')
  await surface.fastGet('/b', '/a')
  await assert.rejects(surface.stat('/a'), /timed out/)
})

test('no-credentials hint names the real SSH alias checkbox label', () => {
  const c = classifyError(new Error('no credentials'), { host: 'box' })
  assert.doesNotMatch(c.hint, /Host 名来自 ~\/\.ssh\/config/)
  assert.match(c.hint, /使用 SSH 别名/)
})

test('rw_connect resolves ambiguous machine name with id list and unknown ref with available machines', async (t) => {
  const host = await createHost({
    machines: [
      { id: 'm-dev-1', name: 'devbox', host: '10.0.0.1', username: 'alice', password: 'pw' },
      { id: 'm-dev-2', name: 'devbox-2', host: '10.0.0.2', username: 'alice', password: 'pw' },
    ],
  })
  t.after(async () => { await host.dispose() })

  const amb = await host.tool('rw_connect').execute({ machineId: 'dev' }, {}).then(() => null, (e) => e)
  assert.ok(amb)
  assert.match(amb.message, /m-dev-1/)
  assert.match(amb.message, /m-dev-2/)

  const miss = await host.tool('rw_connect').execute({ machineId: 'nope' }, {}).then(() => null, (e) => e)
  assert.ok(miss)
  assert.match(miss.message, /rw_machines/)
  assert.match(miss.message, /devbox/)
})

test('rw_machines empty-state hint uses English Remote workspace label', async (t) => {
  const host = await createHost({ machines: [] })
  t.after(async () => { await host.dispose() })
  const res = await host.tool('rw_machines').execute({}, {})
  assert.match(res.text, /Remote workspace/)
  assert.doesNotMatch(res.text, /远程工作区/)
})
