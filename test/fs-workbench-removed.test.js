// The client workbench is gone; the workspace picker only needs `/ls` and
// `/fs` mkdir. Keep those two and remove the editor/write/download/local-copy
// routes plus the dead explorer auto-open preference.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createHost } from './harness/plugin-host.js'

test('file workbench modules and routes are absent while picker routes remain', async () => {
  assert.equal(existsSync(fileURLToPath(new URL('../lib/local-copy.js', import.meta.url))), false, 'removed local-copy module returned')
  const host = await createHost()
  try {
    for (const route of [
      '/dsh-remote/read', '/dsh-remote/write', '/dsh-remote/download',
      '/dsh-remote/local-copy/read', '/dsh-remote/local-copy/publish',
      '/dsh-remote/explorer-auto-open',
    ]) {
      assert.equal(host.routes.has(route), false, `removed workbench route is registered: ${route}`)
    }
    for (const route of ['/dsh-remote/ls', '/dsh-remote/fs']) {
      assert.equal(host.routes.has(route), true, `picker route must remain registered: ${route}`)
    }
  } finally {
    await host.dispose()
  }
})
