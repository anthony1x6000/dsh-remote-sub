// The client workbench is gone, so the HTTP search and Git workbench endpoints
// are dead weight. Keep the remote file-search tool (`rw_search`), not the
// browser polled workspace search or read-only Git route.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createHost } from './harness/plugin-host.js'

test('search and Git workbench modules and routes are absent', async () => {
  for (const relative of ['../lib/workspace-search.js', '../lib/remote-git.js']) {
    assert.equal(existsSync(fileURLToPath(new URL(relative, import.meta.url))), false, `removed workbench module returned: ${relative}`)
  }
  const host = await createHost()
  try {
    for (const route of ['/dsh-remote/search', '/dsh-remote/git']) {
      assert.equal(host.routes.has(route), false, `removed workbench route is registered: ${route}`)
    }
  } finally {
    await host.dispose()
  }
})
