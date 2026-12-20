// 审计日志必须能「打开日志文件」；同时钉住「远程 dsh 部署/体检」已被移除。
//
// Two requests from the user:
//   1. 去掉远程 dsh 部署和体检的能力 — the card, the rw_deploy_probe tool, the
//      rw_dsh_install tool and the whole web-attach route must all be GONE.
//   2. 审计日志要能打开日志文件 — the log lives on the machine running the DSH host, so
//      the BROWSER cannot open it: the host opens it and reports how that went, and the
//      path is always surfaced so a headless host still gives the user something.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { AUDIT_MAX_BYTES } from '../lib/audit.js'
import { createHost, machine } from './harness/plugin-host.js'

/** The audit route opens files on the HOST; keep the test from launching real apps. */
async function withHost(fn, config = {}) {
  const saved = process.env.DSH_REMOTE_NO_NATIVE_DIALOG
  // '1' = "no desktop here": the route must then answer with the path, not crash.
  process.env.DSH_REMOTE_NO_NATIVE_DIALOG = '1'
  const host = await createHost({ machines: [machine({ id: 'm-1', name: 'box', host: '10.0.0.5' })], config })
  try {
    await fn({ host })
  } finally {
    await host.dispose()
    if (saved === undefined) delete process.env.DSH_REMOTE_NO_NATIVE_DIALOG
    else process.env.DSH_REMOTE_NO_NATIVE_DIALOG = saved
  }
}

// ── 1. 部署/体检能力确实不存在了 ──────────────────────────────────────────

test('the deploy/health-check tool is no longer registered', async () => {
  const host = await createHost()
  try {
    assert.equal(host.tools.has('rw_deploy_probe'), false, 'rw_deploy_probe must be gone')
    // 23 tools remain: the core set + rw_environment + rw_tailcat + rw_mount.
    assert.equal(host.tools.size, 23, `expected 23 rw_* tools, got ${host.tools.size}: ${[...host.tools.keys()].join(', ')}`)
  } finally {
    await host.dispose()
  }
})

test('the removed web-attach route is no longer registered', async () => {
  const host = await createHost({ machines: [machine({ id: 'm-1' })] })
  try {
    assert.equal(host.routes.has('/dsh-remote/web-attach'), false, 'web-attach must be gone')
  } finally {
    await host.dispose()
  }
})

// ── 2. 审计日志：能打开文件，且路径始终可见 ────────────────────────────────

test('POST /audit creates the log file if missing and reports the path it tried to open', async () => {
  await withHost(async ({ host }) => {
    const file = path.join(host.root, 'audit.log')
    assert.equal(existsSync(file), false, 'no log exists yet')
    const r = await host.call('/dsh-remote/audit', { body: { action: 'open' } })
    assert.equal(r.rejected, null, 'opening must never reject')
    assert.equal(existsSync(file), true, 'a missing log is created so the button always has a target')
    // Headless host (DSH_REMOTE_NO_NATIVE_DIALOG=1): the open is refused WITH a reason
    // and the path, so the user can still get at the file.
    assert.equal(r.json.ok, false)
    assert.equal(r.status, 501)
    assert.equal(r.json.file, file, 'the path must be reported even when the open fails')
    assert.match(String(r.json.error), /路径|path/)
  })
})

test('an unknown audit action is refused, and the reason names the valid ones', async () => {
  await withHost(async ({ host }) => {
    const r = await host.call('/dsh-remote/audit', { body: { action: 'delete' } })
    assert.equal(r.status, 400)
    assert.equal(r.json.ok, false)
    assert.match(String(r.json.error), /open \| reveal/)
  })
})

test('GET /audit still lists the log lines and the file path the panel shows', async () => {
  await withHost(async ({ host }) => {
    // Drive an audited operation: it fails at the network layer (nothing listens),
    // but the attempt is what the audit log records.
    await host.call('/dsh-remote/fs', { body: { op: 'mkdir', path: '/tmp/x' } })
    const r = await host.call('/dsh-remote/audit?limit=10', { method: 'GET' })
    assert.equal(r.status, 200)
    assert.ok(r.json.file, 'the panel needs the path to show it next to 打开日志文件')
    assert.equal(r.json.file, path.join(host.root, 'audit.log'))
    assert.ok(Array.isArray(r.json.lines))
  })
})

test('audit is only written when the auditLog config is on (the open button never fakes entries)', async () => {
  await withHost(async ({ host }) => {
    const off = await host.call('/dsh-remote/audit?limit=5', { method: 'GET' })
    assert.equal(off.json.auditEnabled, false)
    assert.deepEqual(off.json.lines, [], 'with auditLog off nothing may be recorded')
  })
  await withHost(async ({ host }) => {
    const on = await host.call('/dsh-remote/audit?limit=5', { method: 'GET' })
    assert.equal(on.json.auditEnabled, true)
  }, { auditLog: true })
})

test('GET /audit lists the tail of a large log', async () => {
  await withHost(async ({ host }) => {
    const file = path.join(host.root, 'audit.log')
    const lines = Array.from({ length: 20000 }, (_, i) =>
      `${String(i).padStart(5, '0')} | 2026-11-28T00:00:00.000Z | root@box:22 | exec | 0 | echo line-${i}`)
    writeFileSync(file, lines.join('\n') + '\n', 'utf8')
    const r = await host.call('/dsh-remote/audit?limit=3', { method: 'GET' })
    assert.equal(r.status, 200)
    assert.deepEqual(r.json.lines, lines.slice(-3))
  }, { auditLog: true })
})

test('the append path rotates an oversized audit log to audit.log.1 and keeps the bytes', async () => {
  await withHost(async ({ host }) => {
    const file = path.join(host.root, 'audit.log')
    const rotated = file + '.1'
    const seed = 'z'.repeat(AUDIT_MAX_BYTES + 1)
    writeFileSync(file, seed, 'utf8')

    // Any audited attempt goes through the same append path. The in-process
    // connect API audits its failure and keeps the test offline.
    await host.api.connect({ machineId: 'm-1' }).catch(() => {})

    assert.equal(existsSync(rotated), true, 'the oversized log must be preserved as audit.log.1')
    assert.equal(readFileSync(rotated, 'utf8'), seed, 'older entries stay inspectable byte for byte')
    const fresh = readFileSync(file, 'utf8')
    assert.equal(fresh.split('\n').filter(Boolean).length, 1, 'the next append starts a fresh one-line log')
    assert.match(fresh, /\| connect \|/)

    const listed = await host.call('/dsh-remote/audit?limit=5', { method: 'GET' })
    assert.deepEqual(listed.json.lines, fresh.split('\n').filter(Boolean), 'the panel now reads the fresh log')
  }, { auditLog: true })
})
