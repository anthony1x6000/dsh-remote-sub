// Execute the classic client bundle in a VM, like i18n.test.js, without a
// browser or installed DSH packages. These doubles model dependency arrival
// and disposal; they are not a replacement for Cordis integration tests.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { fakeTimers } from './harness/fake-timers.js'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const SETTINGS = 'settings.section'
const HERO = 'conversation.hero.workspace.directoryFlow'
const SIDEBAR = 'sidebar.workspaces.directoryFlow'

// A dependency callback runs only when ALL its requested names exist. Removing
// a dependency disposes the callback; adding it back creates a fresh lifetime.
function dependencies(initial = []) {
  const values = new Map(initial)
  const watchers = new Set()
  function reconcile(watcher) {
    const ready = watcher.names.every((name) => values.has(name))
    if (watcher.active && !ready) {
      watcher.active = false
      watcher.cleanup?.()
    } else if (!watcher.active && ready) {
      watcher.active = true
      watcher.cleanup = watcher.callback()
    }
  }
  return {
    values,
    set(name, value) {
      values.set(name, value)
      for (const watcher of watchers) reconcile(watcher)
    },
    remove(name) {
      values.delete(name)
      for (const watcher of watchers) reconcile(watcher)
    },
    inject(names, callback) {
      const watcher = { names: Array.isArray(names) ? [...names] : [names], callback, active: false }
      watchers.add(watcher)
      reconcile(watcher)
      return () => {
        watchers.delete(watcher)
        if (watcher.active) {
          watcher.active = false
          watcher.cleanup?.()
        }
      }
    },
  }
}

function loadClient(protocol = 'https:', platform = 'Linux x86_64', fetchImpl = null, documentImpl = undefined) {
  let plugin
  const requests = []
  // Effects are recorded (and run on demand by `runEffects`) so a component
  // body's React.useEffect logic is testable without a real reconciler.
  const effects = []
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    // Real `useState` CALLS a function initializer. A double that returned the
    // function itself hands a component a thunk instead of the value — the bug
    // that once produced five bogus failures in this repo's issue #55 tests, so
    // the correct form is kept everywhere.
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: (fn) => { effects.push(fn) },
  }
  // Minimal Storage stand-in so the issue #32 eager migration is testable.
  const store = new Map()
  const localStorage = {
    get length() { return store.size },
    key(i) { return [...store.keys()][i] ?? null },
    getItem(k) { return store.has(k) ? store.get(k) : null },
    setItem(k, v) { store.set(k, String(v)) },
    removeItem(k) { store.delete(k) },
  }
  const timers = fakeTimers()
  vm.runInNewContext(source, {
    window: {
      location: { protocol },
      localStorage,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
      __ModuleLoader__: {
        load({ id, factory }) {
          assert.equal(id, 'dsh-remote')
          plugin = factory((name) => {
            assert.equal(name, 'react', 'bundle requires only its declared React external')
            return React
          })
        },
      },
    },
    document: documentImpl,
    navigator: { languages: ['en'], platform },
    URL,
    console,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    fetch: async (url, options) => {
      requests.push({ url, options })
      if (fetchImpl) return fetchImpl(url, options)
      return { ok: true, json: async () => ({}) }
    },
  }, { filename: 'lib/client.js' })
  assert.ok(plugin, 'classic module loader receives the plugin')
  return { plugin, requests, effects, runEffects: () => effects.forEach((fn) => fn()), store, localStorage }
}

function createHost(seats = [SETTINGS]) {
  const slotsAvailable = dependencies(seats.map((name) => [name, true]))
  const services = dependencies()
  const registrations = new Map()
  const dictionaries = new Map()
  const injections = []
  function scope() {
    const cleanups = []
    return {
      get(name) { return services.values.get(name) },
      effect(callback) {
        const cleanup = callback()
        if (typeof cleanup === 'function') cleanups.push(cleanup)
        return cleanup
      },
      inject(names, callback) {
        injections.push([...names])
        const dispose = services.inject(names, () => {
          const inner = scope()
          inner.effect(() => callback(inner))
          return () => inner.dispose()
        })
        cleanups.push(dispose)
        return dispose
      },
      own(cleanup) { cleanups.push(cleanup); return cleanup },
      dispose() {
        for (const cleanup of cleanups.splice(0).reverse()) cleanup()
      },
    }
  }
  const ctx = scope()
  services.set('slots', {
    inject(names, callback) { return ctx.own(slotsAvailable.inject(names, callback)) },
    register(meta, render) {
      const registrationKey = meta.key ? meta.name + ':' + meta.key : meta.name
      assert.ok(slotsAvailable.values.has(meta.name), 'registration must wait for its seat')
      assert.ok(!registrations.has(registrationKey), 'no duplicate remote contribution')
      const entry = { meta, render }
      registrations.set(registrationKey, entry)
      return () => {
        if (registrations.get(registrationKey) === entry) registrations.delete(registrationKey)
      }
    },
  })
  services.set('locale', {
    register(namespace, dictionary) {
      dictionaries.set(namespace, dictionary)
      return () => dictionaries.delete(namespace)
    },
    bind(namespace) { return (key) => dictionaries.get(namespace)?.en[key] || key },
  })
  return { ctx, services, slotsAvailable, registrations, dictionaries, injections }
}

test('manifest requires the current renderer and locale, not native workspace packages', () => {
  assert.deepEqual(manifest.dsh.client.inject, [
    '@deepseek-ai/dsh-client-ui-renderer',
    '@deepseek-ai/dsh-client-locale',
  ])
})

test('client hard dependencies are slots and locale only', () => {
  assert.deepEqual([...loadClient().plugin.inject], ['slots', 'locale'])
})

test('settings register at order 40 without native workspace packages', (t) => {
  const { plugin } = loadClient()
  const host = createHost()
  t.after(() => host.ctx.dispose())
  plugin.apply(host.ctx)
  assert.deepEqual([...host.services.values.keys()], ['slots', 'locale'])
  assert.deepEqual([...host.registrations.keys()], [SETTINGS])
  const settings = host.registrations.get(SETTINGS)
  assert.equal(settings.meta.id, 'dsh-remote')
  assert.equal(settings.meta.order, 40)
  assert.equal(settings.meta.label(), host.dictionaries.get('dsh-remote').en['settings.pageTitle'])
  assert.equal(typeof settings.render().type, 'function', 'settings exposes a renderable component')
  assert.ok(host.injections.some((names) => names.length === 1 && names[0] === 'sessions'))
  host.ctx.dispose()
  assert.equal(host.registrations.size, 0)
  assert.equal(host.dictionaries.size, 0, 'locale dictionary is disposed with the plugin')
})

test('settings can arrive after apply and remount without duplicate registrations', (t) => {
  const { plugin } = loadClient()
  const host = createHost([])
  t.after(() => host.ctx.dispose())
  plugin.apply(host.ctx)
  assert.equal(host.registrations.size, 0)
  host.slotsAvailable.set(SETTINGS, true)
  assert.equal(host.registrations.size, 1)
  host.slotsAvailable.remove(SETTINGS)
  assert.equal(host.registrations.size, 0)
  host.slotsAvailable.set(SETTINGS, true)
  assert.equal(host.registrations.get(SETTINGS).meta.order, 40)
})

for (const seat of [SIDEBAR, HERO]) {
  test(`${seat} registers independently of the other directory seat`, (t) => {
    const { plugin } = loadClient()
    const host = createHost([SETTINGS, seat])
    t.after(() => host.ctx.dispose())
    plugin.apply(host.ctx)
    const settings = host.registrations.get(SETTINGS)
    assert.deepEqual([...host.registrations.keys()].sort(), [SETTINGS, seat].sort())
    assert.equal(host.registrations.get(seat).meta.priority, -100)
    assert.equal(typeof host.registrations.get(seat).render, 'function')
    host.slotsAvailable.remove(seat)
    assert.deepEqual([...host.registrations.keys()], [SETTINGS])
    host.slotsAvailable.set(seat, true)
    const other = seat === SIDEBAR ? HERO : SIDEBAR
    host.slotsAvailable.set(other, true)
    assert.equal(host.registrations.size, 3)
    assert.equal(host.registrations.get(seat).render, host.registrations.get(other).render)
    assert.equal(host.registrations.get(SETTINGS), settings, 'directory lifecycle leaves settings mounted')
  })
}

test('upgrading the client replaces legacy CSS in the existing style node without duplicate nodes or unchanged rewrites', t => {
  const nodes = new Map()
  let appends = 0, writes = 0
  const styleNode = () => {
    let content = ''
    return { id: '', get textContent() { return content }, set textContent(value) { writes++; content = value } }
  }
  const legacy = styleNode()
  legacy.id = 'dsh-remote-chrome'
  legacy.textContent = '.dsh-rw-btn:hover{opacity:.8}'
  nodes.set(legacy.id, legacy)
  writes = 0
  const document = { head: { appendChild(node) { appends++; nodes.set(node.id, node) } }, getElementById: id => nodes.get(id), createElement: styleNode }
  const { plugin } = loadClient('https:', 'Linux x86_64', null, document)
  const first = createHost()
  t.after(() => first.ctx.dispose())
  plugin.apply(first.ctx)
  assert.equal(nodes.get(legacy.id), legacy, 'hot upgrade must reuse the existing style element')
  assert.match(legacy.textContent, /\.dsh-rw-settings-host-row\{display:grid/)
  assert.match(legacy.textContent, /\.dsh-rw-settings-tabs/)
  assert.equal(appends, 0)
  assert.equal(writes, 1)
  const second = createHost()
  t.after(() => second.ctx.dispose())
  plugin.apply(second.ctx)
  assert.equal(writes, 1, 'mounting another contribution must not rewrite an unchanged stylesheet')
  assert.equal(nodes.size, 1)
})

test('client runtime version stays aligned with the release manifest',()=>{
  assert.equal(/const CLIENT_VERSION = '([^']+)'/.exec(source)?.[1],manifest.version)
})
