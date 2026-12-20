// Issue #63: a LOCAL session must not carry the full rw_* schema surface.
//
// All 23 rw_* tools register globally (at registration time there is no
// session to consult), yet 18 of them can never succeed in a local session —
// bindingFor() refuses them with "this session is LOCAL". Scoped
// `tools.restrict()` is the live filter: a session whose cwd maps to a mirror
// keeps everything; anything else gets the configuration loop (rw_machines /
// rw_connect / rw_pick_workspace) plus rw_tailcat and rw_mount for renewing
// the tunnel and mounting a local directory one-way, or
// none / all per config.localTools.
//
// DSH 0.3's `system-prompt/assemble` presentation carries only
// { sections, contexts, variables }; tool schemas are ordered separately, so
// the plugin's assemble hook only syncs the official-UI choice and delegates.
// The SSH layer is never touched: the filter only reads the mirror registry
// on disk.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Build an isolated DSH_HOME with a machine registry and one mirror. */
function makeHome() {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-remote-issue63-'))
  const root = path.join(home, 'remote-workspaces')
  mkdirSync(root, { recursive: true })

  const machines = [
    { id: 'm-linux', name: 'linuxbox', host: '127.0.0.11', port: 1, username: 'lucas', password: 'pw-linux' },
  ]
  writeFileSync(path.join(root, 'machines.json'), JSON.stringify({ list: machines, currentId: 'm-linux' }))

  const mirror = (host, user, port, base, remotePath) => {
    const dir = path.join(root, `${host}-${user}-${port}`, base)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, '.dsh-remote-meta.json'), JSON.stringify({ host, port, username: user, remotePath }))
    return dir
  }
  return { home, mirrorCwd: mirror('127.0.0.11', 'lucas', 1, 'proj', '/home/lucas/proj') }
}

/** Minimal ctx: apply() needs effect/inject/get/tools/systemPrompt; `on`
 *  captures the listeners under test, `get` serves the optional services. */
function makeCtx({ agents = [], services = {} } = {}) {
  const tools = new Map()
  const listeners = new Map()
  const provided = { agents: { list: () => agents }, ...services }
  const context = {
    effect: () => {},
    inject(names, callback) { if (names.every((name) => provided[name] !== undefined)) callback(context) },
    get: (name) => provided[name],
    on: (event, fn) => { listeners.set(event, fn); return () => {} },
    tools: { register: (t) => tools.set(t.name, t) },
    systemPrompt: { section: () => {} },
  }
  return {
    ctx: context,
    tools,
    listeners,
  }
}

/** Load apply() with DSH_HOME pointed at an isolated home. */
async function loadPlugin(home) {
  process.env.DSH_HOME = home
  // Cache-bust so each test observes a fresh module-level state.
  return import(`../lib/main.js?issue63=${Math.random()}`)
}

const CONFIG = {
  host: '', port: 22, username: '', password: '', privateKeyPath: '', passphrase: '',
  workspace: '', shell: '', commandTimeoutMs: 1500, connectTimeoutMs: 1200,
  maxOutputChars: 10000, maxFileBytes: 100000, hostKeyMode: 'off',
  useAgent: false, keyboardInteractive: false, autoPush: false, auditLog: false,
  encoding: 'utf-8', updateMode: 'off', updateCheckIntervalMs: 0,
  localTools: 'bootstrap',
}

/** A minimal PromptPresentation stand-in for the assemble waterfall. */
const assemblyFor = () => ({
  sections: [],
  contexts: [],
  variables: {},
})

/** Invoke the captured listener the way the host's waterfall would. */
async function runAssemble(listener, assembly, agentCtx) {
  let nextCalls = 0
  const next = async () => { nextCalls += 1; return assembly }
  const result = await listener(assembly, agentCtx, next)
  return { result, nextCalls }
}

/** A session whose `agent.ctx` exposes the scoped restriction API. */
function scopedAgent(cwd) {
  const restrictions = []
  const agent = {
    session: { header: cwd === undefined ? {} : { cwd } },
    ctx: {
      tools: {
        restrict(filter) {
          restrictions.push(filter)
          return () => { restrictions.push({ dispose: true }) }
        },
      },
    },
  }
  return { agent, restrictions }
}

const ctxForCwd = (agent) => ({ agent })

test('assemble listener is registered, syncs then delegates the presentation unchanged', async (t) => {
  const { home } = makeHome()
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const mod = await loadPlugin(home)
  const { agent } = scopedAgent(path.join(home, 'plain-local-dir'))
  const { ctx, listeners } = makeCtx({ agents: [agent] })
  await mod.apply(ctx, { ...CONFIG })

  const listener = listeners.get('system-prompt/assemble')
  assert.equal(typeof listener, 'function', 'apply() must register a system-prompt/assemble waterfall listener')

  const assembly = assemblyFor()
  const { result, nextCalls } = await runAssemble(listener, assembly, ctxForCwd(agent))

  assert.equal(nextCalls, 1, 'the waterfall contract: next() is called exactly once')
  assert.equal(result, assembly, 'the 0.3 presentation passes through unchanged (tools are ordered separately)')
})

test("a LOCAL session's scoped restriction denies the non-bootstrap rw_* tools", async (t) => {
  const { home } = makeHome()
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const mod = await loadPlugin(home)
  const localCwd = path.join(home, 'plain-local-dir')
  mkdirSync(localCwd, { recursive: true })
  const { agent, restrictions } = scopedAgent(localCwd)
  const { ctx } = makeCtx({ agents: [agent] })
  await mod.apply(ctx, { ...CONFIG })

  const deny = restrictions[0] && restrictions[0].deny
  assert.ok(Array.isArray(deny), 'a local session gets a deny restriction')
  for (const name of ['rw_machines', 'rw_connect', 'rw_pick_workspace', 'rw_tailcat', 'rw_mount']) {
    assert.equal(deny.includes(name), false, `${name} stays visible in a local session`)
  }
  for (const name of ['rw_exec', 'rw_read_file', 'rw_info', 'rw_environment']) {
    assert.ok(deny.includes(name), `${name} is hidden in a local session`)
  }
})

test('a mirror-bound session keeps the full surface', async (t) => {
  const { home, mirrorCwd } = makeHome()
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const mod = await loadPlugin(home)
  const { agent, restrictions } = scopedAgent(mirrorCwd)
  const { ctx } = makeCtx({ agents: [agent] })
  await mod.apply(ctx, { ...CONFIG })
  assert.deepEqual(restrictions, [], 'a remote session is never restricted')
})

test('an agent without cwd is never restricted', async (t) => {
  const { home } = makeHome()
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const mod = await loadPlugin(home)
  for (const cwd of [undefined]) {
    const { agent, restrictions } = scopedAgent(cwd)
    const { ctx } = makeCtx({ agents: [agent] })
    await mod.apply(ctx, { ...CONFIG })
    assert.deepEqual(restrictions, [], `cwd=${cwd} must not be restricted`)
  }
})

test("localTools 'none' hides every rw_* tool in a local session", async (t) => {
  const { home } = makeHome()
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const mod = await loadPlugin(home)
  const localCwd = path.join(home, 'plain-local-dir')
  mkdirSync(localCwd, { recursive: true })
  const { agent, restrictions } = scopedAgent(localCwd)
  const { ctx } = makeCtx({ agents: [agent] })
  await mod.apply(ctx, { ...CONFIG, localTools: 'none' })

  const deny = restrictions[0] && restrictions[0].deny
  assert.ok(Array.isArray(deny), 'none mode denies the whole rw_* surface')
  for (const name of ['rw_machines', 'rw_connect', 'rw_pick_workspace', 'rw_exec', 'rw_environment']) {
    assert.ok(deny.includes(name), `${name} is hidden in localTools 'none'`)
  }
})

test("localTools 'all' keeps the legacy full surface even in a local session", async (t) => {
  const { home } = makeHome()
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const mod = await loadPlugin(home)
  const localCwd = path.join(home, 'plain-local-dir')
  mkdirSync(localCwd, { recursive: true })
  const { agent, restrictions } = scopedAgent(localCwd)
  const { ctx } = makeCtx({ agents: [agent] })
  await mod.apply(ctx, { ...CONFIG, localTools: 'all' })

  assert.deepEqual(restrictions, [], "'all' installs no restriction")
})

test("an invalid localTools value degrades to 'bootstrap'", async (t) => {
  const { home } = makeHome()
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const mod = await loadPlugin(home)
  const localCwd = path.join(home, 'plain-local-dir')
  mkdirSync(localCwd, { recursive: true })
  const { agent, restrictions } = scopedAgent(localCwd)
  const { ctx } = makeCtx({ agents: [agent] })
  await mod.apply(ctx, { ...CONFIG, localTools: 'everthing' })

  const deny = restrictions[0] && restrictions[0].deny
  assert.ok(Array.isArray(deny), 'an invalid value still restricts as bootstrap')
  assert.equal(deny.includes('rw_machines'), false)
  assert.ok(deny.includes('rw_exec'))
})

test('a mirror with a broken meta counts as LOCAL (resolveMirror reports no binding)', async (t) => {
  const { home } = makeHome()
  t.after(() => rmSync(home, { recursive: true, force: true }))
  // A mirror-shaped directory whose meta is unparsable: bindingFor refuses
  // it as local, so the filter must treat it as local too.
  const broken = path.join(home, 'remote-workspaces', '127.0.0.11-lucas-1', 'broken')
  mkdirSync(broken, { recursive: true })
  writeFileSync(path.join(broken, '.dsh-remote-meta.json'), '{not json')

  const { agent, restrictions } = scopedAgent(broken)
  const mod = await loadPlugin(home)
  const { ctx } = makeCtx({ agents: [agent] })
  await mod.apply(ctx, { ...CONFIG })

  const deny = restrictions[0] && restrictions[0].deny
  assert.ok(Array.isArray(deny), 'a broken meta must not grant the remote surface')
  assert.equal(deny.includes('rw_machines'), false)
  assert.ok(deny.includes('rw_exec'))
})

test('LOCAL_BOOTSTRAP_TOOLS only names tools the plugin really registers', async (t) => {
  const { home } = makeHome()
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const mod = await loadPlugin(home)
  const { ctx, tools } = makeCtx()
  await mod.apply(ctx, { ...CONFIG })

  assert.deepEqual(mod.LOCAL_BOOTSTRAP_TOOLS, ['rw_machines', 'rw_connect', 'rw_pick_workspace', 'rw_tailcat', 'rw_mount'])
  for (const name of mod.LOCAL_BOOTSTRAP_TOOLS) {
    assert.ok(tools.has(name), `bootstrap tool ${name} is not among the ${tools.size} registered tools`)
  }
  // The bootstrap set must be usable in a local session: rw_pick_workspace is
  // the one tool deliberately allowed to fall back to the active machine.
  assert.equal(tools.size, 23, 'the plugin still registers all 23 rw_* tools globally')
})

test('normalizeLocalTools maps anything unrecognized to bootstrap', async () => {
  const mod = await import('../lib/main.js?issue63-pure=' + Math.random())
  assert.equal(mod.normalizeLocalTools('bootstrap'), 'bootstrap')
  assert.equal(mod.normalizeLocalTools('none'), 'none')
  assert.equal(mod.normalizeLocalTools('all'), 'all')
  assert.equal(mod.normalizeLocalTools(' NONE '), 'none')
  assert.equal(mod.normalizeLocalTools('All'), 'all')
  assert.equal(mod.normalizeLocalTools(''), 'bootstrap')
  assert.equal(mod.normalizeLocalTools(undefined), 'bootstrap')
  assert.equal(mod.normalizeLocalTools('garbage'), 'bootstrap')
})

test('pickWorkspaceNextStep: a local session is told to OPEN the mirror first', async () => {
  const mod = await import('../lib/main.js?issue63-pure2=' + Math.random())
  const local = mod.pickWorkspaceNextStep(true)
  assert.match(local, /this session is LOCAL/)
  assert.match(local, /Open a session whose workspace IS the local mirror path/)
  assert.doesNotMatch(local, /^Run rw_sync/, 'a local session must not be told to just run rw_sync — it always fails')

  const bound = mod.pickWorkspaceNextStep(false)
  assert.equal(bound, 'Run rw_sync to download its files into the local mirror.')
})

test('rw_pick_workspace wires its closing hint through pickWorkspaceNextStep', async () => {
  // Source-level pin (same style as docs-i18n.test.js): the success text must
  // branch on the session's locality instead of always printing "Run rw_sync",
  // and (issue #205) an already-bound session that picks a DIFFERENT workspace
  // must be told the pick does not rebind it.
  const here = path.dirname(fileURLToPath(import.meta.url))
  const src = readFileSync(path.join(here, '..', 'lib', 'main.js'), 'utf8')
  assert.ok(
    /\$\{rebindNote \|\| pickWorkspaceNextStep\(b\.local\)\}/.test(src),
    'rw_pick_workspace success text must branch: the #205 rebind note when the session is bound elsewhere, pickWorkspaceNextStep(b.local) otherwise',
  )
})
