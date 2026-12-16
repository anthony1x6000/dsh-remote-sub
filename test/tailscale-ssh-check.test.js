// Tailscale SSH in "check" mode is an EXPECTED re-authentication step: `ssh`
// prints "# Tailscale SSH requires an additional check." plus a
// https://login.tailscale.com/a/... link to stderr and then WAITS for the user
// to approve it in a browser. The openssh backend used to treat that as a
// generic timeout: rw_connect's post-dial probe dropped stderr on TIMEOUT, and
// the SFTP open waited the full commandTimeoutMs before surfacing the banner.
// Agents then reported a vague timeout instead of the approval link the user
// has to open.
//
// These tests pin the contract: detect the banner early, fail fast with the
// exact link, classify it as auth (never transient/retried), keep the link in
// rw_connect's failure text, and tell remote agents in their system prompt
// that the check is expected and the link must always reach the user.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { tailscaleCheckUrl, isTailscaleCheckText, tailscaleCheckDetail } from '../lib/tailscale-check.js'
import { classifyError, friendlyMessage } from '../lib/errors.js'
import { connectFailureText } from '../lib/connect-summary.js'
import { SystemOpenSshPool, transientConnectFailure } from '../lib/openssh.js'
import { formatExecResult } from '../lib/exec-job.js'
import { createHost } from './harness/plugin-host.js'

const CHECK_URL = 'https://login.tailscale.com/a/abc123'
const CHECK_TEXT = '# Tailscale SSH requires an additional check.\n# To authenticate, visit: ' + CHECK_URL
const POSIX_ONLY = process.platform === 'win32' ? 'the fake ssh fixture needs a POSIX /bin/sh' : false

const baseConfig = (over = {}) => ({
  host: 'ally',
  port: 22,
  username: 'virt',
  password: '',
  privateKeyPath: '',
  passphrase: '',
  workspace: '',
  useAgent: false,
  keyboardInteractive: false,
  hostKeyMode: 'off',
  connectTimeoutMs: 8000,
  commandTimeoutMs: 8000,
  maxOutputChars: 20000,
  backend: 'openssh',
  sshBinary: '/bin/sh',
  ...over,
})

/** A fake `ssh` that answers every invocation with the check banner and hangs
 *  exactly like Tailscale SSH does while waiting for the browser approval. */
function fakeCheckSsh(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-ts-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bin = path.join(dir, 'ssh')
  writeFileSync(
    bin,
    "#!/bin/sh\nprintf '%s\\n' '# Tailscale SSH requires an additional check.' '# To authenticate, visit: https://login.tailscale.com/a/abc123' >&2\nexec sleep 30\n",
  )
  chmodSync(bin, 0o755)
  return bin
}

test('helper: extracts the approval link and describes the expected step', () => {
  assert.equal(tailscaleCheckUrl(CHECK_TEXT), CHECK_URL)
  assert.equal(tailscaleCheckUrl('no link here'), '')
  assert.equal(isTailscaleCheckText(CHECK_TEXT), true)
  assert.equal(isTailscaleCheckText('Permission denied (publickey)'), false)
  const withLink = tailscaleCheckDetail(CHECK_TEXT, { host: 'ally' })
  assert.match(withLink, /expected/i)
  assert.ok(withLink.includes(CHECK_URL), 'the exact link must be in the detail')
  const noLink = tailscaleCheckDetail('# Tailscale SSH requires an additional check.', { host: 'ally' })
  assert.match(noLink, /expected/i)
  assert.match(noLink, /ssh ally/, 'without a link, say how to obtain one')
})

test('classifyError: a Tailscale check is an expected auth step, not a timeout', () => {
  const c = classifyError(new Error('sftp session to ally timed out: ' + CHECK_TEXT))
  assert.equal(c.category, 'auth')
  assert.ok(c.hint.includes(CHECK_URL), 'the hint carries the exact approval link')
  assert.match(c.hint, /预期|expected/)
  assert.match(c.hint, /Tailscale SSH/)
})

test('friendlyMessage: keeps the link and is idempotent', () => {
  const once = friendlyMessage(new Error('sftp session to ally timed out: ' + CHECK_TEXT), { host: 'ally', port: 22 })
  assert.ok(once.includes(CHECK_URL))
  const twice = friendlyMessage(new Error(once), { host: 'ally', port: 22 })
  assert.equal(twice, once, 'a classified message passes through unchanged')
})

test('transientConnectFailure: a Tailscale check is deterministic and never retried', () => {
  assert.equal(
    transientConnectFailure({ code: 255, signal: null, stdout: '', stderr: CHECK_TEXT }),
    false,
  )
})

test('connectFailureText: keeps the link even on a TIMEOUT result that carried stderr', () => {
  const timedOutWithLink = connectFailureText(
    { code: -1, signal: 'TIMEOUT', stdout: '', stderr: CHECK_TEXT },
    { host: 'ally', timeoutMs: 8000 },
  )
  assert.ok(timedOutWithLink.includes(CHECK_URL), 'the approval link must survive the old TIMEOUT shape')
  assert.match(timedOutWithLink, /Tailscale SSH/)
  assert.doesNotMatch(timedOutWithLink, /timed out after 8000ms/, 'the check is not reported as a timeout')

  const explicit = connectFailureText(
    { code: -1, signal: 'TAILSCALE_SSH_CHECK', stdout: '', stderr: CHECK_TEXT },
    { host: 'ally', timeoutMs: 8000 },
  )
  assert.ok(explicit.includes(CHECK_URL))
})

test('formatExecResult: names the check instead of a bare exit -1', () => {
  const text = formatExecResult(
    { code: -1, signal: 'TAILSCALE_SSH_CHECK', stdout: '', stderr: CHECK_TEXT },
    { timeoutMs: 8000 },
  )
  assert.ok(text.includes(CHECK_URL), 'the raw banner/link is still shown')
  assert.match(text, /Tailscale SSH check/i)
  assert.doesNotMatch(text, /\[exit code: -1\]/)
})

test('openssh probe: _runSsh fails fast with the link instead of waiting out the timeout', { skip: POSIX_ONLY }, async (t) => {
  const bin = fakeCheckSsh(t)
  const pool = new SystemOpenSshPool(baseConfig({ sshBinary: bin }))
  t.after(() => pool.close())
  const started = Date.now()
  const res = await pool._runSsh(['--', 'ally', 'echo ok'], { timeoutMs: 8000 })
  assert.equal(res.signal, 'TAILSCALE_SSH_CHECK')
  assert.ok(res.stderr.includes(CHECK_URL), 'stderr carries the exact link')
  assert.ok(Date.now() - started < 4000, 'must not wait for the 8s timeout')
})

test('openssh connect: pool.connect rejects fast with the link and does not retry', { skip: POSIX_ONLY }, async (t) => {
  const bin = fakeCheckSsh(t)
  const pool = new SystemOpenSshPool(baseConfig({ sshBinary: bin, connectTimeoutMs: 8000 }))
  t.after(() => pool.close())
  const started = Date.now()
  await assert.rejects(pool.connect(), (error) => {
    assert.match(error.message, /Tailscale SSH/)
    assert.ok(error.message.includes(CHECK_URL), 'the rejection carries the approval link')
    return true
  })
  assert.ok(Date.now() - started < 4000, 'must fail fast, not burn the connect timeout')
})

test('openssh sftp: a pending sftp open rejects fast with the link', { skip: POSIX_ONLY }, async (t) => {
  const bin = fakeCheckSsh(t)
  const pool = new SystemOpenSshPool(baseConfig({ sshBinary: bin, commandTimeoutMs: 8000 }))
  t.after(() => pool.close())
  const started = Date.now()
  await assert.rejects(pool.sftp(), (error) => {
    assert.match(error.message, /Tailscale SSH/)
    assert.ok(error.message.includes(CHECK_URL))
    return true
  })
  assert.ok(Date.now() - started < 4000, 'must fail fast, not burn the sftp deadline')
})

test('rw_connect: a Tailscale check returns the approval link instead of a timeout', { skip: POSIX_ONLY }, async (t) => {
  const bin = fakeCheckSsh(t)
  const host = await createHost({})
  t.after(async () => { await host.dispose() })
  const started = Date.now()
  const res = await host.run('rw_connect', {
    host: 'ally',
    port: 22,
    username: 'virt',
    backend: 'openssh',
    sshBinary: bin,
    save: false,
  })
  assert.equal(typeof res.text, 'string')
  assert.match(res.text, /Tailscale SSH requires an additional check/)
  assert.ok(res.text.includes(CHECK_URL), 'rw_connect must print the exact approval link')
  assert.doesNotMatch(res.text, /timed out after 8000ms/, 'the expected auth step must not read as a timeout')
  assert.ok(Date.now() - started < 6000)
})

test('the remote prompt tells agents Tailscale checks are expected and to relay the link', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-remote-tscheck-'))
  const root = path.join(home, 'remote-workspaces')
  const mirrorDir = path.join(root, '127.0.0.11-lucas-1', 'proj')
  mkdirSync(mirrorDir, { recursive: true })
  writeFileSync(path.join(mirrorDir, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.11', port: 1, username: 'lucas', remotePath: '/proj', createdAt: '2026-01-01T00:00:00Z',
  }))
  writeFileSync(path.join(root, 'machines.json'), JSON.stringify({
    list: [{ id: 'm1', name: 'one', host: '127.0.0.11', port: 1, username: 'lucas', password: 'pw1' }],
    currentId: 'm1',
  }))
  process.env.DSH_HOME = home
  try {
    const mod = await import(`../lib/index.js?tscheck=${Math.random()}`)
    const sections = []
    const ctx = {
      effect: () => {},
      inject(names, callback) { if (names.every((name) => this.get(name))) callback(this) },
      get: (k) => (k === 'webServer' ? { register: () => () => {} } : undefined),
      tools: { register: () => {} },
      systemPrompt: { section: (s) => sections.push(s) },
    }
    await mod.apply(ctx, {
      host: '127.0.0.11', port: 1, username: 'lucas', password: 'pw1', privateKeyPath: '', passphrase: '',
      workspace: '', shell: '', commandTimeoutMs: 800, connectTimeoutMs: 600,
      maxOutputChars: 10000, maxFileBytes: 100000, hostKeyMode: 'off',
      useAgent: false, keyboardInteractive: false, autoPush: false, auditLog: false,
      encoding: 'utf-8', updateMode: 'off', updateCheckIntervalMs: 0,
    })
    const section = sections.find((s) => s.name === 'dsh-remote')
    assert.ok(section, 'the dsh-remote section must be registered')
    const text = section.text({ agent: { session: { header: { cwd: mirrorDir } } } })
    assert.match(text, /Tailscale SSH/)
    assert.match(text, /login\.tailscale\.com\/a\//, 'the prompt names the check link shape')
    assert.match(text, /expected/i)
    assert.match(text, /link/i, 'the prompt tells the agent to relay the link to the user')
  } finally {
    delete process.env.DSH_HOME
    rmSync(home, { recursive: true, force: true })
  }
})
