// The plugin is a remote-host bridge, not a terminal workbench. These pins keep
// the embedded terminal session routes, the host-terminal launcher, the
// credential bridge and the matching settings control from creeping back in.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createHost } from './harness/plugin-host.js'

test('remote terminal workbench backend and routes are absent', async () => {
  for (const relative of [
    '../lib/terminal.js', '../lib/routes-term.js',
    '../lib/remote-shell.js', '../lib/remote-shell-child.cjs',
  ]) {
    assert.equal(existsSync(fileURLToPath(new URL(relative, import.meta.url))), false, `removed terminal module returned: ${relative}`)
  }
  const host = await createHost()
  try {
    for (const route of [
      '/dsh-remote/term/open', '/dsh-remote/term/input', '/dsh-remote/term/output',
      '/dsh-remote/term/resize', '/dsh-remote/term/close', '/dsh-remote/term/list',
      '/dsh-remote/term-secret',
    ]) {
      assert.equal(host.routes.has(route), false, `removed terminal route is registered: ${route}`)
    }
  } finally {
    await host.dispose()
  }
})

test('client settings expose no plain-login terminal option', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.ok(!source.includes('terminalNoCommand'), 'terminalNoCommand UI/locale text returned')
  for (const key of ['settings.terminalNoCommand', 'settings.terminalNoCommandLabel', 'settings.terminalNoCommandHint']) {
    assert.ok(!source.includes(key), `removed terminal locale key returned: ${key}`)
  }
})
