// The first tool description every agent reads must name the routes, the
// best-first order, and the rule to try the other route before asking the user.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const main = readFileSync(path.join(here, '..', 'lib', 'main.js'), 'utf8')

test('the first tool description names all routes and the try-the-other-first rule', () => {
  const start = main.indexOf("name: 'rw_environment'")
  assert.ok(start > 0, 'rw_environment must exist')
  const desc = main.slice(start, main.indexOf('parameters:', start))
  assert.match(desc, /ROUTES/)
  assert.match(desc, /REMOTE THREAD: rw_exec/)
  assert.match(desc, /MOUNT: rw_mount/)
  assert.match(desc, /DESKTOP/)
  assert.match(desc, /cu_\*_remote_access drive the remote desktop only/)
  assert.match(desc, /route fails, try other route/)
  assert.match(desc, /Ask user only after both fail/)
})

test('the local guide carries the same route order', () => {
  const guide = readFileSync(path.join(here, '..', 'lib', 'agent-ux.js'), 'utf8')
  assert.match(guide, /ROUTES/)
  assert.match(guide, /MOUNT: rw_mount/)
})
