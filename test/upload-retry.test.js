// rw_upload: a slow transfer that keeps moving is not a timeout, a dropped
// channel is retried once, and a failure says the remote file is incomplete.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSftpSurface } from '../lib/sftp-surface.js'
import { putWithRetry } from '../lib/upload-file.js'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('progress keeps a slow upload alive past the transfer timeout', async () => {
  const channel = {
    on() {},
    async fastPut(_local, _remote, opts, cb) {
      for (let i = 1; i <= 6; i++) { await wait(20); opts.step(i, 1, 6) }
      cb(null)
    },
  }
  await buildSftpSurface(channel, { commandTimeoutMs: 20, transferTimeoutMs: 60 }).fastPut('/l', '/r')
})

test('an upload with no progress still times out', async () => {
  const channel = { on() {}, fastPut() {} }
  await assert.rejects(
    () => buildSftpSurface(channel, { commandTimeoutMs: 20, transferTimeoutMs: 40 }).fastPut('/l', '/r'),
    /timed out/,
  )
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
