// Agent-facing UX contract for dsh-remote: ordered LOCAL guidance, first-use
// guidance delivered once to a live agent's inbox, username prompts for missing
// SSH users, Tailscale approval-link guidance, session tailcat status/renew,
// and the 23h expiry reminder delivered to the holder agent.
//
// Everything here is written against the plugin host harness (one host per
// test) plus the fake SSH/tailcat fixtures, and never against lib/agent-ux.js
// directly: main.js must wire the pure helpers into the tool/prompt surface.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createHost, machine } from './harness/plugin-host.js'
import { startFakeSsh } from './harness/fake-ssh.js'

const ADDRESS = 'tcpGFwWCDTsU6FZSkuD945nlzx0Aq0w6veykwSAJJMQ7x2EjAZD2FrWCB8xr9JaSyBC0wt-zOqtoQZjET_ornHIcQVySb7VTg2ImFxWCCBp17UDWe3u5r7ISqsQauUh5eWMsl0g_Cq4XkYVUKzwGFpGQEt'
const PUBKEY = 'nodekey:6d93f3f1d25560205fa90cfe131c188c1191407a9c9358c95ab37e1a59866361'
const CHECK_URL = 'https://login.tailscale.com/a/abc123'
const POSIX_ONLY = process.platform === 'win32' ? 'fake ssh/tailcat fixtures need /bin/sh' : false
const TCP_TOKEN_RE = /tcp[A-Za-z0-9_+/=-]{8,}/

/** Recursively collect human-readable text from tool results, errors, inbox
 *  messages and post-execute decisions. */
function textOf(value, seen = new WeakSet(), depth = 0) {
  if (value === null || value === undefined) return ''
  if (depth > 8) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value instanceof Error) return textOf(value.message, seen, depth + 1)
  if (typeof value !== 'object') return ''
  if (seen.has(value)) return ''
  seen.add(value)
  if (Array.isArray(value)) return value.map((item) => textOf(item, seen, depth + 1)).filter(Boolean).join('\n')
  const keys = [
    'text', 'message', 'content', 'additionalContexts', 'additionalContext',
    'value', 'result', 'error', 'reason', 'question', 'detail', 'prompt',
    'answer', 'answers', 'custom', 'selected',
  ]
  const parts = []
  for (const key of keys) {
    if (!(key in value)) continue
    const part = textOf(value[key], seen, depth + 1)
    if (part) parts.push(part)
  }
  if (!parts.length) {
    for (const item of Object.values(value)) {
      if (typeof item === 'string' && item) parts.push(item)
    }
  }
  return parts.join('\n')
}

const normalize = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

/** Tokens appear in increasing order inside the normalized, lowercased text. */
function ordered(text, tokens, where = '') {
  const haystack = normalize(text).toLowerCase()
  let cursor = -1
  for (const token of tokens) {
    const needle = normalize(token).toLowerCase()
    const at = haystack.indexOf(needle, cursor + 1)
    assert.ok(at >= 0, `${where || 'text'} must mention ${JSON.stringify(token)} (in order). Got:\n${normalize(text)}`)
    assert.ok(at > cursor, `${where || 'text'} must mention ${JSON.stringify(token)} after the previous step (in order). Got:\n${normalize(text)}`)
    cursor = at
  }
}

/** Exact ordered LOCAL bootstrap contract on a prompt, info text or refusal. */
function assertLocalGuide(text, where) {
  const norm = normalize(text)
  assert.ok(norm.length > 0, where + ': guidance must not be empty')
  ordered(norm, [
    'rw_machines',
    'rw_connect(machineId=...)',
    'ask the user',
    'save',
    'rw_pick_workspace(path=...)',
  ], where)
  assert.match(norm, /use tool calls/i, `${where}: must tell agents to use tool calls`)
  assert.match(norm, /not shell commands/i, `${where}: must say "not shell commands"`)
  assert.match(norm, /ask the (?:user\/prompter|user|prompter)/i, `${where}: must name who to ask for a missing username`)
  assert.match(norm, /save/i, `${where}: must tell agents to save the username`)
  assert.match(norm, /local mirror/i, `${where}: must name the local mirror`)
  assert.match(norm, /new session/i, `${where}: must tell the agent to open a new session`)
}

/** Evaluate every registered system prompt section for one agent. */
async function promptTextFor(host, agent) {
  const texts = []
  for (const section of host.sections) {
    const value = typeof section.text === 'function' ? section.text({ agent }) : section.text
    const resolved = await Promise.resolve(value)
    if (typeof resolved === 'string' && resolved) texts.push(resolved)
  }
  return texts.join('\n')
}

/** Run the tools/pre-execute waterfall exactly like the host does. */
async function preExecute(host, exec) {
  const listeners = host.listeners.get('tools/pre-execute') || []
  let index = 0
  const next = async () => {
    if (index >= listeners.length) return { kind: 'allow' }
    const listener = listeners[index++]
    return listener(exec, next)
  }
  return next()
}

async function fireEvent(host, event, payload) {
  for (const listener of host.listeners.get(event) || []) await listener(payload)
}

const flushAsync = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
  await new Promise((resolve) => setImmediate(resolve))
}

/** A live agent whose inbox records every message delivered to it. */
function makeAgent({ id, cwd, sessionId = id, services } = {}) {
  const delivered = []
  const push = (message) => {
    if (message !== undefined && message !== null) delivered.push(message)
  }
  const inbox = {
    prepend(target, message) { push(message !== undefined ? message : target) },
    append(target, message) { push(message !== undefined ? message : target) },
    send(message) { push(message) },
    steer(message) { push(message) },
    inject(message) { push(message) },
    followup(message) { push(message) },
    push(message) { push(message) },
    clear() {},
    splice() { return [] },
    replace() {},
    remove() {},
  }
  const agent = {
    id,
    status: 'idle',
    session: { id: sessionId, header: { cwd } },
    inbox,
    send(message) { push(message) },
    steer(message) { push(message) },
    inject(message) { push(message) },
    followup(message) { push(message) },
    ctx: {
      get: (name) => (services ? services[name] : undefined),
      tools: { restrict: () => () => {} },
    },
  }
  agent._delivered = delivered
  return {
    agent,
    delivered,
    deliveredText: () => delivered.map((message) => textOf(message)).filter(Boolean).join('\n'),
  }
}

/** Execute one tool through pre-execute, tools/result and tools/post-execute,
 *  returning every text channel an agent could see. */
async function runToolWithHooks(host, name, args, agent) {
  const rec = {
    name,
    arguments: args,
    agent,
    sessionId: (agent && (agent.id || (agent.session && agent.session.id))) || undefined,
  }
  const before = agent && agent._delivered ? agent._delivered.length : null
  const decision = await preExecute(host, rec)
  if (!decision || decision.kind !== 'allow') {
    return {
      denied: true,
      decision,
      result: null,
      error: null,
      errorText: '',
      text: textOf(decision && (decision.reason || decision)),
      postText: '',
      postDecision: null,
      agentDelta: [],
      agentDeltaText: '',
      gatheredText: textOf(decision && (decision.reason || decision)),
    }
  }
  let result = null
  let error = null
  try {
    result = await host.tool(name).execute(args, rec)
  } catch (caught) {
    error = caught
  }
  const resultText = error ? textOf(error) : textOf(result)
  const resultShape = { content: [{ type: 'text', text: resultText }], ...(error ? { isError: true } : {}) }
  for (const listener of host.listeners.get('tools/result') || []) {
    try { await listener(rec, resultShape) } catch { /* a result hook must not hide the result */ }
  }
  let postDecision = null
  let postText = ''
  const postListeners = host.listeners.get('tools/post-execute') || []
  if (postListeners.length) {
    let index = 0
    const next = async () => {
      if (index >= postListeners.length) return { kind: 'accept', content: resultShape.content }
      const listener = postListeners[index++]
      return listener(rec, resultShape, next)
    }
    try { postDecision = await next() } catch { postDecision = null }
    if (postDecision) {
      postText = [textOf(postDecision.additionalContexts), textOf(postDecision.content)].filter(Boolean).join('\n')
    }
  }
  const after = agent && agent._delivered ? agent._delivered.length : null
  const agentDelta = before !== null && after !== null ? agent._delivered.slice(before) : []
  const agentDeltaText = agentDelta.map((message) => textOf(message)).filter(Boolean).join('\n')
  const gatheredText = [resultText, postText, agentDeltaText].filter(Boolean).join('\n')
  return {
    denied: false,
    decision,
    result,
    error,
    errorText: error ? textOf(error) : '',
    text: resultText,
    postText,
    postDecision,
    agentDelta,
    agentDeltaText,
    gatheredText,
  }
}

/** Drive pre-execute + execute without swallowing a denial. */
async function invokeTool(host, name, args, exec) {
  const rec = {
    name,
    arguments: args,
    agent: exec.agent,
    sessionId: exec.sessionId || (exec.agent && exec.agent.id),
  }
  const decision = await preExecute(host, rec)
  if (!decision || decision.kind !== 'allow') {
    const error = new Error((decision && decision.reason) || 'denied')
    error.decision = decision
    throw error
  }
  return host.tool(name).execute(args, rec)
}

function localDirFor(host) {
  const dir = path.join(host.root, 'local-ws')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Keep ~/.ssh/config out of tests that exercise username resolution. */
function isolateSshConfig(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-ux-sshcfg-'))
  const file = path.join(dir, 'config')
  writeFileSync(file, '')
  const previous = process.env.DSH_REMOTE_SSH_CONFIG
  process.env.DSH_REMOTE_SSH_CONFIG = file
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_REMOTE_SSH_CONFIG
    else process.env.DSH_REMOTE_SSH_CONFIG = previous
    rmSync(dir, { recursive: true, force: true })
  })
}

function fakeCheckSsh(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-ux-check-ssh-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bin = path.join(dir, 'ssh')
  writeFileSync(
    bin,
    "#!/bin/sh\nprintf '%s\\n' '# Tailscale SSH requires an additional check.' '# To authenticate, visit: https://login.tailscale.com/a/abc123' >&2\nexec sleep 30\n",
  )
  chmodSync(bin, 0o755)
  return bin
}

function fakeTailcat(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-ux-tc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bin = path.join(dir, 'tailcat')
  const logFile = path.join(dir, 'tailcat.log')
  writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}
printf '%s\\n' ${JSON.stringify(PUBKEY)}
exit 0
`)
  chmodSync(bin, 0o755)
  return { bin, dir, logFile }
}

function fakeTunnelSsh(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-ux-ssh-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bin = path.join(dir, 'ssh')
  const logFile = path.join(dir, 'ssh.log')
  writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}
printf 'ok\\n'
exit 0
`)
  chmodSync(bin, 0o755)
  return { bin, logFile }
}

/** A host with one session-tailcat machine, a fake SSH server answering the
 *  systemd launch/stop commands, and a matching mirror workspace. */
async function withTailcatHost(t, { tailcatSession = true, machineOverrides = {}, configExtra = {}, services = {} } = {}) {
  const srv = await startFakeSsh({
    users: { root: { password: 'pw' } },
    fs: { '/ws/a.txt': 'A' },
    cwd: '/ws',
    onExec: (cmd) => {
      if (cmd.includes('systemd-run --user --unit=dsh-remote-tailcat-')) return { code: 0, stdout: ADDRESS, stderr: '' }
      if (cmd.includes('systemctl --user stop dsh-remote-tailcat-')) return { code: 0, stdout: '', stderr: '' }
      return undefined
    },
  })
  const tc = fakeTailcat(t)
  const tunnelSsh = fakeTunnelSsh(t)
  const rec = machine({
    id: 'm-tc', name: 'tc-box', host: '127.0.0.1', port: srv.port, username: 'root', password: 'pw',
    workspace: '/ws', hostKeyMode: 'off', credentialBackend: 'plain', tailcatSession, backend: 'native',
    sshBinary: tunnelSsh.bin,
    ...machineOverrides,
  })
  const host = await createHost({
    machines: [rec],
    currentId: 'm-tc',
    services,
    config: {
      tailcatBinary: tc.bin,
      tailcatKey: 'client-test',
      tailcatSessionMaxRuntimeSec: 60,
      commandTimeoutMs: 1500,
      connectTimeoutMs: 1500,
      hostKeyMode: 'off',
      ...configExtra,
    },
  })
  const mirror = path.join(host.root, '127.0.0.1-root-' + srv.port, 'ws')
  mkdirSync(mirror, { recursive: true })
  writeFileSync(path.join(mirror, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.1', port: srv.port, username: 'root', remotePath: '/ws',
  }))
  t.after(async () => {
    await host.dispose()
    await srv.close()
  })
  const launches = () => srv.execLog.filter((cmd) => cmd.includes('systemd-run --user --unit=dsh-remote-tailcat-'))
  const stops = () => srv.execLog.filter((cmd) => cmd.includes('systemctl --user stop dsh-remote-tailcat-'))
  return { host, srv, tc, tunnelSsh, rec, mirror, launches, stops }
}

const sessionExec = (cwd, id = 'sess-1') => ({ agent: { id, session: { header: { cwd } } } })

test('LOCAL session prompt carries the ordered connection guide; remote prompt keeps core remote guidance', async (t) => {
  const host = await createHost({})
  t.after(async () => { await host.dispose() })
  const localDir = localDirFor(host)
  const localAgent = makeAgent({ id: 'local-prompt', cwd: localDir }).agent
  const localPrompt = await promptTextFor(host, localAgent)
  assertLocalGuide(localPrompt, 'local prompt')
  assert.match(normalize(localPrompt), /ask the user\/prompter/i)
  assert.match(normalize(localPrompt), /save/i)
  assert.match(normalize(localPrompt), /local mirror/i)
  assert.match(normalize(localPrompt), /(?:open a )?new session/i)

  const remoteMirror = path.join(host.root, '127.0.0.11-root-22', 'proj')
  mkdirSync(remoteMirror, { recursive: true })
  writeFileSync(path.join(remoteMirror, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.11', port: 22, username: 'root', remotePath: '/proj',
  }))
  const remoteAgent = makeAgent({ id: 'remote-prompt', cwd: remoteMirror }).agent
  const remotePrompt = await promptTextFor(host, remoteAgent)
  assert.match(remotePrompt, /## Remote workspace/)
  assert.match(remotePrompt, /Remote root:/)
  assert.match(remotePrompt, /Tailscale SSH/)
  assert.match(remotePrompt, /login\.tailscale\.com\/a\//)
})

test('LOCAL rw_info repeats ordered guide and says use tool calls not shell commands', async (t) => {
  const host = await createHost({})
  t.after(async () => { await host.dispose() })
  const localDir = localDirFor(host)
  const localAgent = makeAgent({ id: 'local-info', cwd: localDir }).agent
  const res = await host.tool('rw_info').execute({}, { agent: localAgent, sessionId: localAgent.id })
  const text = textOf(res)
  assertLocalGuide(text, 'rw_info (LOCAL)')
  assert.match(normalize(text), /use tool calls/i)
  assert.match(normalize(text), /not shell commands/i)
})

test('bound remote rw_info keeps core orientation fields', { skip: POSIX_ONLY }, async (t) => {
  const srv = await startFakeSsh({
    users: { root: { password: 'pw' } },
    fs: { '/ws/a.txt': 'A' },
    cwd: '/ws',
  })
  const rec = machine({
    id: 'm-bind', name: 'bind-box', host: '127.0.0.1', port: srv.port, username: 'root', password: 'pw',
    workspace: '/ws', hostKeyMode: 'off', credentialBackend: 'plain', backend: 'native',
  })
  const host = await createHost({ machines: [rec], currentId: 'm-bind' })
  t.after(async () => {
    await host.dispose()
    await srv.close()
  })
  const mirror = path.join(host.root, '127.0.0.1-root-' + srv.port, 'ws')
  mkdirSync(mirror, { recursive: true })
  writeFileSync(path.join(mirror, '.dsh-remote-meta.json'), JSON.stringify({
    host: '127.0.0.1', port: srv.port, username: 'root', remotePath: '/ws',
  }))
  const agent = makeAgent({ id: 'bind-info', cwd: mirror }).agent
  const res = await host.tool('rw_info').execute({}, { agent, sessionId: agent.id })
  const text = textOf(res)
  assert.ok(text.includes(`Remote host: root@127.0.0.1:${srv.port}`), `bound rw_info host line missing:\n${text}`)
  assert.match(text, /Current remote workspace: \/ws/)
  assert.ok(text.includes(`Local mirror: ${mirror}`), `bound rw_info mirror line missing:\n${text}`)
  assert.match(text, /Connected:/)
  assert.match(text, /Remote shell:/)
  assert.match(text, /Host key:/)
})

test('LOCAL requireBinding and requireMachine refusals include ordered guide steps', async (t) => {
  const host = await createHost({})
  t.after(async () => { await host.dispose() })
  const localDir = localDirFor(host)
  const localAgent = makeAgent({ id: 'local-refuse', cwd: localDir }).agent
  const exec = { agent: localAgent, sessionId: localAgent.id }

  let listError = null
  try {
    await host.tool('rw_list_dir').execute({}, exec)
  } catch (error) {
    listError = error
  }
  assert.ok(listError, 'rw_list_dir must refuse a LOCAL session')
  assertLocalGuide(textOf(listError), 'requireBinding refusal')

  let readError = null
  try {
    await host.tool('rw_read_file').execute({ path: '/x' }, exec)
  } catch (error) {
    readError = error
  }
  assert.ok(readError, 'rw_read_file must refuse a LOCAL session')
  assertLocalGuide(textOf(readError), 'requireMachine refusal')
})

test('first remote tool call delivers first-use guide once to agent inbox; second call does not duplicate', async (t) => {
  const host = await createHost({
    machines: [machine({ id: 'm-safe', name: 'safe', host: '10.0.0.5', username: 'saveduser', password: 'pw' })],
  })
  t.after(async () => { await host.dispose() })
  const localDir = localDirFor(host)
  const made = makeAgent({ id: 'agent-first', cwd: localDir })
  const agent = made.agent

  const first = await runToolWithHooks(host, 'rw_machines', {}, agent)
  assert.equal(first.denied, false, 'the first rw_* tool call must not be denied')
  const firstGuide = normalize([made.deliveredText(), first.postText].filter(Boolean).join('\n'))
  assert.ok(firstGuide.length > 0, 'the first rw_* call must deliver guidance to the agent')
  const guideAssertions = [
    [/Tailscale/i, 'Tailscale authentication'],
    [/Tailcat/i, 'Tailcat persistent route'],
    [/persistent/i, 'persistent route'],
    [/24\s*h/i, '24-hour expiry'],
    [/persist(?:s|ence)?|across turns/i, 'persistence across turns'],
    [/username/i, 'username handling'],
    [/ask/i, 'asking for missing username'],
    [/save/i, 'saving the username'],
    [/PRIMARY GOAL/, 'exact PRIMARY GOAL wording'],
    [/login\.tailscale\.com\/a\//, 'Tailscale approval link shape'],
    [/approv|approval|wait/i, 'waiting for approval'],
    [/retry/i, 'retrying after approval'],
    [/probe/i, 'probe ban'],
    [/tool calls/i, 'tool-call instruction'],
    [/not shell commands/i, 'not-shell-commands instruction'],
  ]
  for (const [pattern, label] of guideAssertions) {
    assert.match(firstGuide, pattern, `first-use guide must mention ${label}`)
  }

  const deliveredBefore = made.delivered.length
  const second = await runToolWithHooks(host, 'rw_machines', {}, agent)
  const secondGuide = normalize([made.delivered.slice(deliveredBefore).map((m) => textOf(m)).filter(Boolean).join('\n'), second.postText].filter(Boolean).join('\n'))
  assert.equal(made.delivered.length, deliveredBefore, 'the second call must not deliver a second inbox guide')
  assert.doesNotMatch(secondGuide, /PRIMARY GOAL/, 'the second call must not repeat the first-use guide')
  assert.doesNotMatch(secondGuide, /\[dsh-remote first-use\]/, 'the second call must not repeat the first-use marker')
})

test('rw_connect asks a live agent for a missing username via userQuestions, saves it, and connects', { skip: POSIX_ONLY }, async (t) => {
  isolateSshConfig(t)
  const srv = await startFakeSsh({
    users: { dev: { password: 'pw' } },
    fs: { '/ws': '' },
    cwd: '/ws',
  })
  const requests = []
  const services = {
    userQuestions: {
      ask: async (request) => {
        requests.push(request)
        const question = request && Array.isArray(request.questions) ? request.questions[0] : undefined
        return { answers: [{ id: question && question.id, selected: ['dev'], custom: 'dev' }] }
      },
    },
  }
  const host = await createHost({ machines: [], services })
  t.after(async () => {
    await host.dispose()
    await srv.close()
  })
  const localDir = localDirFor(host)
  const agent = makeAgent({ id: 'agent-ask', cwd: localDir }).agent
  const run = await runToolWithHooks(host, 'rw_connect', {
    host: '127.0.0.1', port: srv.port, password: 'pw', save: true,
  }, agent)
  assert.equal(run.error, null, `rw_connect must not throw: ${run.errorText}`)
  assert.equal(requests.length, 1, 'the missing username must produce exactly one userQuestions.ask call')
  const request = requests[0]
  assert.ok(Array.isArray(request.questions) && request.questions.length === 1, 'ask must carry one username question')
  const questionItem = request.questions[0]
  assert.ok(questionItem && typeof questionItem.id === 'string' && questionItem.id.length > 0, 'the question item needs a non-empty id')
  const itemJson = JSON.stringify(questionItem)
  assert.match(itemJson, /username|user/i, 'the question must ask about the username')
  assert.match(itemJson, /127\.0\.0\.1/, 'the question must name the target host')
  assert.equal(request.agent, agent, 'the question must be addressed to the live agent')
  assert.match(normalize(run.text), /Connected to|pick a workspace/i, `rw_connect should connect after the answer:\n${run.text}`)
  const saved = host.readMachines()
  assert.equal(saved.length, 1, 'the answered machine must be saved')
  assert.equal(saved[0].host, '127.0.0.1')
  assert.equal(Number(saved[0].port), srv.port)
  assert.equal(saved[0].username, 'dev', 'the answered username must be saved on the machine record')
  assert.ok(srv.authAttempts > 0, 'the connection must actually attempt SSH authentication')
})

test('rw_connect without userQuestions instructs live agent to ask user/prompter for username, never silently root', { skip: POSIX_ONLY }, async (t) => {
  isolateSshConfig(t)
  const srv = await startFakeSsh({
    users: { root: { password: 'pw' }, dev: { password: 'pw' } },
    fs: { '/ws': '' },
    cwd: '/ws',
  })
  const host = await createHost({ machines: [] })
  t.after(async () => {
    await host.dispose()
    await srv.close()
  })
  const localDir = localDirFor(host)
  const made = makeAgent({ id: 'agent-no-questions', cwd: localDir })
  const run = await runToolWithHooks(host, 'rw_connect', {
    host: '127.0.0.1', port: srv.port, password: 'pw', save: true,
  }, made.agent)
  const combined = normalize([run.gatheredText, made.deliveredText()].filter(Boolean).join('\n'))
  assert.match(combined, /username/i, 'the agent must be told a username is missing')
  assert.match(combined, /ask/i, 'the agent must be told to ask the user/prompter')
  assert.match(combined, /(?:user|prompter)/i, 'the instruction must name the user/prompter')
  assert.doesNotMatch(combined, /Connected to/, 'rw_connect must not report a connection without a username')
  assert.equal(srv.authAttempts, 0, 'rw_connect must not attempt SSH without a username')
  assert.equal(host.readMachines().length, 0, 'rw_connect must not save a machine when no username is known')
  for (const row of host.readMachines()) assert.notEqual(row.username, 'root', 'a live agent must never silently use root')
})

test('legacy agentless rw_connect keeps root fallback', { skip: POSIX_ONLY }, async (t) => {
  const srv = await startFakeSsh({
    users: { root: { password: 'pw' } },
    fs: { '/ws': '' },
    cwd: '/ws',
  })
  const host = await createHost({ machines: [] })
  t.after(async () => {
    await host.dispose()
    await srv.close()
  })
  const res = await host.run('rw_connect', {
    host: '127.0.0.1', port: srv.port, password: 'pw', hostKeyMode: 'off', save: true,
  })
  const text = textOf(res)
  assert.match(normalize(text), /Connected to|pick a workspace/i, `legacy rw_connect should connect:\n${text}`)
  const saved = host.readMachines()
  assert.equal(saved.length, 1)
  assert.equal(saved[0].username, 'root', 'agentless legacy rw_connect keeps the historical root fallback')
  assert.ok(srv.authAttempts > 0)
})

test('rw_connect does not ask when username is known', { skip: POSIX_ONLY }, async (t) => {
  isolateSshConfig(t)
  const srv = await startFakeSsh({
    users: { dev: { password: 'pw' }, saveduser: { password: 'pw' } },
    fs: { '/ws': '' },
    cwd: '/ws',
  })
  let askCalls = 0
  const services = {
    userQuestions: {
      ask: async () => {
        askCalls += 1
        throw new Error('must not ask when the username is known')
      },
    },
  }
  const rec = machine({
    id: 'm-saved', name: 'saved-box', host: '127.0.0.1', port: srv.port, username: 'saveduser', password: 'pw',
    workspace: '/ws', hostKeyMode: 'off', credentialBackend: 'plain', backend: 'native',
  })
  const host = await createHost({ machines: [rec], currentId: 'm-saved', services })
  t.after(async () => {
    await host.dispose()
    await srv.close()
  })
  const localDir = localDirFor(host)
  const made = makeAgent({ id: 'agent-known', cwd: localDir })

  const hostArgsRun = await runToolWithHooks(host, 'rw_connect', {
    host: '127.0.0.1', port: srv.port, username: 'dev', password: 'pw', save: false,
  }, made.agent)
  assert.match(normalize(hostArgsRun.text), /Connected to|pick a workspace/i, `host+username connect should work:\n${hostArgsRun.text}`)

  const machineRun = await runToolWithHooks(host, 'rw_connect', { machineId: 'm-saved' }, made.agent)
  assert.match(normalize(machineRun.text), /Connected to|pick a workspace/i, `machineId connect should work:\n${machineRun.text}`)

  assert.equal(askCalls, 0, 'a known username must never trigger userQuestions.ask')
  assert.ok(srv.authAttempts > 0, 'both known-username connects must attempt SSH authentication')
})

test('rw_connect Tailscale check failure makes exact link the PRIMARY GOAL with wait-approval-retry guidance', { skip: POSIX_ONLY }, async (t) => {
  isolateSshConfig(t)
  const bin = fakeCheckSsh(t)
  const host = await createHost({ config: { connectTimeoutMs: 8000, commandTimeoutMs: 8000 } })
  t.after(async () => { await host.dispose() })
  const localDir = localDirFor(host)
  const made = makeAgent({ id: 'agent-tailscale', cwd: localDir })
  const started = Date.now()
  const run = await runToolWithHooks(host, 'rw_connect', {
    host: 'ally', port: 22, username: 'virt', backend: 'openssh', sshBinary: bin, save: false,
  }, made.agent)
  const elapsed = Date.now() - started
  const combined = normalize([run.gatheredText, made.deliveredText()].filter(Boolean).join('\n'))
  assert.ok(combined.includes(CHECK_URL), `the exact approval link must be in the guidance:\n${combined}`)
  assert.match(combined, /PRIMARY GOAL/)
  assert.match(combined, /wait/i)
  assert.match(combined, /approv/i)
  assert.match(combined, /retry/i)
  assert.doesNotMatch(combined, /timed out after 8000ms/, 'the expected Tailscale check must not be reported as a timeout')
  assert.doesNotMatch(combined, /exit -1/, 'the expected Tailscale check must not be reported as a bare exit -1')
  assert.ok(elapsed < 6000, `the Tailscale check must fail fast, not burn the connect timeout (took ${elapsed}ms)`)
})

test('rw_tailcat is registered and in SESSION_TOOLS; status is redacted and does not bootstrap a tunnel', { skip: POSIX_ONLY }, async (t) => {
  const source = readFileSync(new URL('../lib/main.js', import.meta.url), 'utf8')
  const marker = 'const SESSION_TOOLS = new Set(['
  const start = source.indexOf(marker)
  assert.ok(start >= 0, 'main.js must declare SESSION_TOOLS')
  const end = source.indexOf('])', start)
  assert.ok(end > start, 'SESSION_TOOLS declaration must close')
  const block = source.slice(start, end)
  assert.match(block, /['"]rw_tailcat['"]/, 'rw_tailcat must be in SESSION_TOOLS')

  const { host, mirror, launches } = await withTailcatHost(t)
  const exec = sessionExec(mirror, 'sess-status')
  const execRes = await invokeTool(host, 'rw_exec', { command: 'echo hi' }, exec)
  assert.equal(typeof execRes.text, 'string')
  assert.equal(launches().length, 1, 'the first bound remote tool call starts the tunnel')

  const statusRun = await runToolWithHooks(host, 'rw_tailcat', { action: 'status' }, exec.agent)
  const statusText = normalize([statusRun.text, statusRun.postText, statusRun.errorText].filter(Boolean).join('\n'))
  assert.ok(statusText.length > 0, 'rw_tailcat status must return text')
  assert.equal(statusText.includes(ADDRESS), false, 'status must never leak the bearer address')
  assert.equal(TCP_TOKEN_RE.test(statusText), false, 'status must never leak a tcp bearer token')
  assert.match(statusText, /active|status|tunnel/i, 'status should describe the tunnel state')
  assert.equal(launches().length, 1, 'pre-execute must not auto-start a tunnel for status')

  const st = await host.call('/dsh-remote/status?sessionId=' + encodeURIComponent('sess-status'), { method: 'GET' })
  assert.equal(st.status, 200)
  assert.equal(st.json.tailcatSession.active, true)
  assert.equal(JSON.stringify(st.json).includes(ADDRESS), false, 'the status route must not carry the bearer address')
  assert.equal(TCP_TOKEN_RE.test(JSON.stringify(st.json)), false, 'the status route must not carry a tcp bearer token')
})

test('rw_tailcat renew relaunches tunnel honoring seconds, preserves holders, redacts, and keeps calls working', { skip: POSIX_ONLY }, async (t) => {
  const { host, mirror, launches, stops } = await withTailcatHost(t)
  const exec = sessionExec(mirror, 'sess-renew')
  const before = await invokeTool(host, 'rw_exec', { command: 'echo hi' }, exec)
  assert.equal(typeof before.text, 'string')
  assert.equal(launches().length, 1)

  const renewRun = await runToolWithHooks(host, 'rw_tailcat', { action: 'renew', seconds: 120 }, exec.agent)
  const renewText = normalize([renewRun.text, renewRun.postText, renewRun.errorText].filter(Boolean).join('\n'))
  assert.ok(renewText.length > 0, 'renew must return text')
  assert.equal(renewText.includes(ADDRESS), false, 'renew must never leak the bearer address')
  assert.equal(TCP_TOKEN_RE.test(renewText), false, 'renew must never leak a tcp bearer token')
  assert.equal(launches().length, 2, 'renew must launch exactly one fresh unit')
  assert.ok(stops().length >= 1, 'renew must stop the previous unit')

  const firstLaunch = launches()[0]
  const latestLaunch = launches().at(-1)
  assert.match(latestLaunch, /RuntimeMaxSec=120/, 'the renewal launch must honor the requested seconds')
  const firstUnit = /--unit=(dsh-remote-tailcat-[a-z0-9-]+)/.exec(firstLaunch)
  const latestUnit = /--unit=(dsh-remote-tailcat-[a-z0-9-]+)/.exec(latestLaunch)
  assert.ok(firstUnit && latestUnit, 'launch commands must name their unit')
  assert.notEqual(firstUnit[1], latestUnit[1], 'renewal must use a fresh unit/nonce')

  const st = await host.call('/dsh-remote/status?sessionId=' + encodeURIComponent('sess-renew'), { method: 'GET' })
  assert.equal(st.status, 200)
  assert.equal(st.json.tailcatSession.active, true)
  assert.equal(JSON.stringify(st.json).includes(ADDRESS), false)
  assert.equal(TCP_TOKEN_RE.test(JSON.stringify(st.json)), false)

  const after = await invokeTool(host, 'rw_exec', { command: 'echo hi' }, exec)
  assert.equal(typeof after.text, 'string')
  assert.ok(after.text.length > 0, 'remote calls must still work after renewal')
  assert.equal(launches().length, 2, 'existing holders must keep using the renewed tunnel without another launch')
})

test('rw_tailcat renewal accepts more than 24 hours', { skip: POSIX_ONLY }, async (t) => {
  const { host, mirror, launches, stops } = await withTailcatHost(t)
  const exec = sessionExec(mirror, 'sess-long')
  await invokeTool(host, 'rw_exec', { command: 'echo hi' }, exec)
  assert.equal(launches().length, 1)

  const renewRun = await runToolWithHooks(host, 'rw_tailcat', { action: 'renew', seconds: 90000 }, exec.agent)
  const renewText = normalize([renewRun.text, renewRun.postText, renewRun.errorText].filter(Boolean).join('\n'))
  assert.ok(renewText.length > 0)
  assert.equal(renewText.includes(ADDRESS), false)
  assert.equal(TCP_TOKEN_RE.test(renewText), false)
  assert.equal(launches().length, 2)
  assert.ok(stops().length >= 1)
  assert.match(launches().at(-1), /RuntimeMaxSec=90000/, 'renewal must accept a runtime beyond the initial 24h cap')
  const st = await host.call('/dsh-remote/status?sessionId=' + encodeURIComponent('sess-long'), { method: 'GET' })
  assert.equal(st.json.tailcatSession.active, true)
  assert.equal(JSON.stringify(st.json).includes(ADDRESS), false)
})

test('around-23h tailcat expiry warning delivers renew reminder to holder agent inbox', { skip: POSIX_ONLY }, async (t) => {
  let cachedAgent = null
  const agentsSvc = {
    list: () => (cachedAgent ? [cachedAgent] : []),
    get: (id) => (cachedAgent && id === cachedAgent.id ? cachedAgent : undefined),
  }
  const scheduled = []
  let fixedNow = 0
  const { host, mirror, launches } = await withTailcatHost(t, {
    services: { agents: agentsSvc },
    configExtra: {
      tailcatSessionMaxRuntimeSec: 86400,
      tailcatSessionWarningLeadSec: 3600,
      tailcatSessionNow: () => fixedNow,
      tailcatSessionSchedule: (fn, ms) => {
        scheduled.push({ fn, ms })
        return scheduled.length
      },
      tailcatSessionClearSchedule: () => {},
    },
  })
  const made = makeAgent({ id: 'agent-warn', cwd: mirror })
  cachedAgent = made.agent
  await fireEvent(host, 'agent/created', { agent: cachedAgent })

  const run = await runToolWithHooks(host, 'rw_exec', { command: 'echo hi' }, cachedAgent)
  assert.equal(run.error, null, `rw_exec must succeed while starting the tunnel: ${run.errorText}`)
  assert.equal(launches().length, 1, 'the bound remote call must start one tunnel')

  const WARN_DELAY = (86400 - 3600) * 1000
  assert.ok(
    scheduled.some((entry) => entry.ms === WARN_DELAY),
    `expected a warning timer ${WARN_DELAY}ms after launch; scheduled delays: ${scheduled.map((e) => e.ms).join(', ')}`,
  )
  const warningTimer = scheduled.find((entry) => entry.ms === WARN_DELAY)
  fixedNow += WARN_DELAY
  await warningTimer.fn()
  await flushAsync()

  const reminder = normalize(made.deliveredText())
  assert.ok(reminder.length > 0, 'the expiry warning must reach the holder agent inbox')
  assert.match(reminder, /expire/i)
  assert.match(reminder, /hour|60\s*min|1h/i, 'the reminder must say it expires in about an hour')
  assert.match(reminder, /renew/i)
  assert.match(reminder, /rw_tailcat/)
  assert.match(reminder, /seconds/i)
  assert.match(reminder, /Ask the user whether to renew/i)
  assert.match(reminder, /rw_tailcat\(action="renew"/)
  assert.equal(reminder.includes(ADDRESS), false, 'the reminder must never leak the bearer address')
  assert.equal(TCP_TOKEN_RE.test(reminder), false, 'the reminder must never leak a tcp bearer token')
})
