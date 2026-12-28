// rw_upload / rw_download: SFTP transfers have no timeout, a dead channel
// fails fast instead of hanging, a dropped upload channel is retried once, and
// a failure says the remote file is incomplete.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { buildSftpSurface } from '../lib/sftp-surface.js'
import { putWithRetry } from '../lib/upload-file.js'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('fastPut and fastGet survive past commandTimeoutMs without progress', async () => {
  const channel = new EventEmitter()
  channel.fastPut = (_local, _remote, _opts, cb) => { setTimeout(() => cb(null), 60) }
  channel.fastGet = (_remote, _local, _opts, cb) => { setTimeout(() => cb(null), 60) }
  const surface = buildSftpSurface(channel, { commandTimeoutMs: 20, transferTimeoutMs: 10 })
  await surface.fastPut('/l', '/r')
  await surface.fastGet('/r', '/l')
})

test('a closed channel rejects an in-flight fastPut or fastGet instead of hanging', async () => {
  for (const op of ['fastPut', 'fastGet']) {
    for (const event of ['end', 'close', 'error']) {
      const channel = new EventEmitter()
      channel[op] = () => { queueMicrotask(() => channel.emit(event)) }
      const surface = buildSftpSurface(channel, { commandTimeoutMs: 5000 })
      await assert.rejects(() => surface[op]('/a', '/b'), /sftp channel closed/)
    }
  }
})

test('a slow upload that makes progress still completes', async () => {
  const channel = new EventEmitter()
  channel.fastPut = async (_local, _remote, _opts, cb) => {
    for (let i = 1; i <= 4; i++) await wait(15)
    cb(null)
  }
  await buildSftpSurface(channel, { commandTimeoutMs: 20 }).fastPut('/l', '/r')
})

const flaky = (failures, size) => {
  const state = { opened: 0, puts: 0 }
  return {
    state,
    open: async () => {
      state.opened++
      return {
        fastPut: async () => { if (state.puts++ < failures) throw new Error('sftp channel closed') },
        stat: async () => ({ size: state.puts > failures ? size : 3 }),
      }
    },
  }
}

test('a closed channel is reopened and the upload retried once', async () => {
  const { open, state } = flaky(1, 10)
  await putWithRetry(open, '/l', '/r', 10)
  assert.equal(state.opened, 2)
})

test('a second failure reports the partial file and stops', async () => {
  const { open, state } = flaky(5, 10)
  await assert.rejects(() => putWithRetry(open, '/l', '/r', 10), /incomplete.*3 of 10 bytes/s)
  assert.equal(state.puts, 2)
})

test('a permission error is not retried', async () => {
  let puts = 0
  const open = async () => ({ fastPut: async () => { puts++; throw new Error('Permission denied') }, stat: async () => null })
  await assert.rejects(() => putWithRetry(open, '/l', '/r', 10), /Permission denied/)
  assert.equal(puts, 1)
})
