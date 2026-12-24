// Agent-facing how-to, corrected LOCAL guidance, and the host-key guardrail.
// These pin what agents actually read: the skill body, injected LOCAL text,
// the rw_pick_workspace closing hint, and the shell tool-call guard.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { localSessionGuide, firstUseRemoteGuide } from '../lib/agent-ux.js'
import { pickWorkspaceNextStep } from '../lib/main.js'
import { hostKeyBypassDecision } from '../lib/shell-guard.js'
import { HOWTO_SKILL_NAME, HOWTO_SKILL_BODY, registerHowtoSkill } from '../lib/howto.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const bash = (command) => ({ name: 'bash', arguments: { command } })

test('shell guard denies ssh/scp/sftp/rsync commands that turn host-key checking off', () => {
  const bypasses = [
    'ssh -o StrictHostKeyChecking=no someone@example.invalid hostname',
    'ssh -o StrictHostKeyChecking=off host true',
    'ssh -oStrictHostKeyChecking=no host true',
    'ssh -o "StrictHostKeyChecking no" host true',
    'scp -o StrictHostKeyChecking=no a host:/tmp/',
    'sftp -o UserKnownHostsFile=/dev/null host',
    'rsync -e "ssh -o StrictHostKeyChecking=no" a host:/x',
    'ssh -o UserKnownHostsFile=/dev/null host true',
  ]
  for (const command of bypasses) {
    const d = hostKeyBypassDecision(bash(command))
    assert.ok(d && d.kind === 'deny', `must deny: ${command}`)
    assert.match(d.reason, /rw_connect/, `deny must name the tool that works: ${d.reason}`)
    assert.match(d.reason, /ask the user/i, `deny must say what the agent does next: ${d.reason}`)
  }
})

test('shell guard allows host-key checking to stay on and non-ssh commands', () => {
  const allowed = [
    'ssh -o StrictHostKeyChecking=accept-new host true',
    'ssh host true',
    'git status',
    'echo "ssh is a tool"',
    'ls -la /tmp',
  ]
  for (const command of allowed) {
    assert.equal(hostKeyBypassDecision(bash(command)), null, `must allow: ${command}`)
  }
})

test('shell guard covers the pwsh shell tool as well as bash', () => {
  const d = hostKeyBypassDecision({ name: 'pwsh', arguments: { command: 'ssh -o StrictHostKeyChecking=no h true' } })
  assert.ok(d && d.kind === 'deny')
})

test('shell guard only inspects shell tools and never throws on odd input', () => {
  assert.equal(hostKeyBypassDecision({ name: 'rw_exec', arguments: { command: 'ssh -o StrictHostKeyChecking=no h' } }), null)
  assert.equal(hostKeyBypassDecision({ name: 'bash', arguments: {} }), null)
  assert.equal(hostKeyBypassDecision({ name: 'bash' }), null)
  assert.equal(hostKeyBypassDecision(undefined), null)
})

test('LOCAL guide no longer tells the agent to open a session it cannot open', () => {
  const guide = localSessionGuide()
  assert.doesNotMatch(guide, /Open a NEW session|open a new session/i, 'an agent cannot open a session')
  assert.doesNotMatch(guide, /hidden until/i, 'stale wording: the tools are visible per localTools')
  assert.match(guide, /ask the user/i, 'the only session-level action is asking the user')
  assert.match(guide, /rw_machines/)
  assert.match(guide, /rw_connect/)
  assert.match(guide, /rw_pick_workspace/)
  assert.match(guide, /raw ssh/i, 'raw ssh must stay forbidden')
  assert.ok(guide.split('\n').length <= 12, 'injected LOCAL guide must stay short')
})

test('LOCAL guide names the desktop tools correctly', () => {
  const guide = localSessionGuide()
  assert.doesNotMatch(guide, /DSH-CU: desktop control tools cu_status/)
  assert.match(guide, /cu_\*_remote_access/, 'remote desktop must be named with its suffixed tools')
})

test('first-use LOCAL variant carries no stale open-a-session step', () => {
  const text = firstUseRemoteGuide({ variant: 'local', machine: { name: 'lab' } })
  assert.doesNotMatch(text, /open a NEW session|Open a NEW session/)
})

test('rw_pick_workspace closing hint tells a LOCAL session to ask the user, not to run rw_sync', () => {
  const local = pickWorkspaceNextStep(true)
  assert.doesNotMatch(local, /Run rw_sync/, 'rw_sync is hidden in a LOCAL session')
  assert.match(local, /tell the user/i)
  assert.match(local, /ask them to open a session/i)
  assert.match(pickWorkspaceNextStep(false), /Run rw_sync/, 'a mirror-bound session still syncs directly')
})

test('the how-to skill registers under a stable name with a usable body', () => {
  assert.equal(HOWTO_SKILL_NAME, 'dsh-remote-howto')
  const body = HOWTO_SKILL_BODY
  for (const needle of [
    'rw_connect', 'rw_pick_workspace', 'rw_exec', 'rw_sync', 'rw_mount', 'direction="pull"',
    'cu_*_remote_access', 'Tailscale', 'run_in_background', 'job_output',
    'StrictHostKeyChecking', 'never',
  ]) {
    assert.ok(body.includes(needle), `how-to must mention ${needle}`)
  }
  assert.match(body, /show the link once/i, 'approval links are shown once, then the agent stops and asks')
  assert.doesNotMatch(body, /https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9]/, 'no real approval link in the public text')
  assert.doesNotMatch(body, /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/, 'no IP addresses in the public text')
})

test('registerHowtoSkill registers the skill through ctx.skills and returns its disposer', () => {
  const registered = []
  let disposed = 0
  const skills = {
    register(skill) {
      registered.push(skill)
      return () => { disposed += 1 }
    },
  }
  const inner = {
    get: (name) => (name === 'skills' ? skills : undefined),
    effect: (fn) => fn(),
  }
  const ctx = { inject: (_names, fn) => fn(inner) }
  registerHowtoSkill(ctx)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].name, HOWTO_SKILL_NAME)
  assert.equal(typeof registered[0].source, 'string')
  assert.ok(registered[0].source.length > 0, 'DSH requires a non-empty string source on registered skills')
  assert.equal(registered[0].content, HOWTO_SKILL_BODY)
  assert.ok(registered[0].description.length > 20 && registered[0].description.length < 400)
  assert.equal(disposed, 0)
})

test('registerHowtoSkill is inert when the skills service is absent', () => {
  const inner = { get: () => undefined, effect: (fn) => fn() }
  assert.doesNotThrow(() => registerHowtoSkill({ inject: (_n, fn) => fn(inner) }))
})

test('README no longer calls the pull direction forbidden', () => {
  const readme = readFileSync(path.join(ROOT, 'README.en.md'), 'utf8')
  assert.doesNotMatch(readme, /reverse mount[^.]*explicitly not allowed/i)
  assert.match(readme, /direction="pull"/)
})
