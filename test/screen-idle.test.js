// Default 10-minute idle screen-off applied on connect for KDE desktops.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_SCREEN_IDLE_TIMEOUT_SEC,
  normalizeScreenIdleTimeoutSec,
  screenIdleCommand,
  createScreenIdleEnsurer,
} from '../lib/screen-idle.js'
import { createHost } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'

test('defaults idle timeout to 600s and allows 0 to disable', () => {
  assert.equal(DEFAULT_SCREEN_IDLE_TIMEOUT_SEC, 600)
  assert.equal(normalizeScreenIdleTimeoutSec(undefined), 600)
  assert.equal(normalizeScreenIdleTimeoutSec(''), 600)
  assert.equal(normalizeScreenIdleTimeoutSec(-10), 600)
  assert.equal(normalizeScreenIdleTimeoutSec(120), 120)
  assert.equal(normalizeScreenIdleTimeoutSec(0), 0)
  assert.equal(normalizeScreenIdleTimeoutSec('0'), 0)
})

test('screenIdleCommand configures KDE PowerDevil across profiles and reloads over D-Bus', () => {
  assert.equal(screenIdleCommand(0), '')
  const cmd = screenIdleCommand(600)
  assert.match(cmd, /command -v kwriteconfig6/)
  for (const profile of ['AC', 'Battery', 'LowBattery']) {
    assert.ok(cmd.includes(`--group ${profile}`), `missing profile ${profile}`)
  }
  assert.match(cmd, /TurnOffDisplayWhenIdle true/)
  assert.match(cmd, /TurnOffDisplayIdleTimeoutSec 600/)
  assert.match(cmd, /DBUS_SESSION_BUS_ADDRESS/)
  assert.match(cmd, /reparseConfiguration/)
  assert.ok(!cmd.includes('\n'), 'keep command single-line for shell portability')
})

test('ensurer skips disabled/windows, caches successful host, and never throws', async () => {
  const calls = []
  const pool = {
    platform: 'posix',
    exec: async (cmd, opts) => {
      calls.push({ cmd, opts })
      return { code: 0, stdout: '', stderr: '' }
    },
  }
  const ensure = createScreenIdleEnsurer({ getTimeoutSec: () => 600, timeoutMs: 2500 })
  assert.equal(await ensure(pool, 'u@h:22'), true)
  assert.equal(await ensure(pool, 'u@h:22'), false)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].opts.timeoutMs, 2500)

  const winCalls = []
  assert.equal(await ensure({ platform: 'windows', exec: async (c) => winCalls.push(c) }, 'u@w:22'), false)
  assert.equal(winCalls.length, 0)

  const off = createScreenIdleEnsurer({ getTimeoutSec: () => 0 })
  assert.equal(await off(pool, 'u@other:22'), false)
  assert.equal(calls.length, 1)

  let attempts = 0
  const flaky = {
    platform: 'posix',
    exec: async () => {
      attempts++
      if (attempts === 1) throw new Error('transient')
      return { code: 0, stdout: '', stderr: '' }
    },
  }
  const retryable = createScreenIdleEnsurer({ getTimeoutSec: () => 600 })
  assert.equal(await retryable(flaky, 'u@flaky:22'), false)
  assert.equal(await retryable(flaky, 'u@flaky:22'), true)
  assert.equal(attempts, 2)
})

test('rw_connect applies default 600s screen-off once per machine after probe succeeds', async () => {
  const srv = await startFakeSsh({
    users: { root: { password: 'pw' } },
    onExec: (cmd) => (cmd.includes('TurnOffDisplayIdleTimeoutSec') ? { code: 0, stdout: '', stderr: '' } : undefined),
  })
  const host = await createHost({})
  try {
    const res1 = await host.run('rw_connect', { ...srv.machine(), save: false })
    assert.match(res1.text, /connected/i)
    const idleRuns = () => srv.execLog.filter((c) => c.includes('TurnOffDisplayIdleTimeoutSec 600'))
    assert.equal(idleRuns().length, 1, `expected screen-off setup on first connect: ${JSON.stringify(srv.execLog)}`)

    await host.run('rw_connect', { ...srv.machine(), save: false })
    assert.equal(idleRuns().length, 1, 'second connect to the same machine must not re-run setup')
  } finally {
    await host.dispose()
    await srv.close()
  }
})

test('rw_connect skips screen-off setup when screenIdleTimeoutSec is 0', async () => {
  const srv = await startFakeSsh({ users: { root: { password: 'pw' } } })
  const host = await createHost({ config: { screenIdleTimeoutSec: 0 } })
  try {
    await host.run('rw_connect', { ...srv.machine(), save: false })
    assert.equal(srv.execLog.some((c) => c.includes('TurnOffDisplayIdleTimeoutSec')), false)
  } finally {
    await host.dispose()
    await srv.close()
  }
})

test('POST /dsh-remote/connect applies default 600s screen-off after probe succeeds', async () => {
  const srv = await startFakeSsh({
    users: { root: { password: 'pw' } },
    onExec: (cmd) => (cmd.includes('TurnOffDisplayIdleTimeoutSec') ? { code: 0, stdout: '', stderr: '' } : undefined),
  })
  const host = await createHost({})
  try {
    const r = await host.call('/dsh-remote/connect', {
      body: { host: '127.0.0.1', port: srv.port, username: 'root', password: 'pw' },
    })
    assert.equal(r.status, 200)
    assert.equal(r.json.ok, true)
    assert.equal(srv.execLog.filter((c) => c.includes('TurnOffDisplayIdleTimeoutSec 600')).length, 1)
  } finally {
    await host.dispose()
    await srv.close()
  }
})
