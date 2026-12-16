// A `github:` install carries only what is committed: pnpm never creates the
// node_modules/ssh2 closure and silently skips bundleDependencies, so a package
// that relies on them fails at first import with ERR_MODULE_NOT_FOUND: ssh2.
// ssh2 therefore has to be a normal dependency that pnpm installs from the
// registry, for both git and npm installs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))

test('ssh2 is installed as a normal dependency, not assumed to ship in the tarball', () => {
  assert.ok(manifest.dependencies?.ssh2, 'ssh2 must stay a direct dependency')
  const bundled = manifest.bundleDependencies ?? manifest.bundledDependencies
  assert.equal(bundled, undefined,
    'bundleDependencies are not materialized for github: installs; pnpm skips them and the plugin cannot import ssh2')
  assert.equal(lock.packages?.['']?.bundleDependencies, undefined,
    'the lockfile root must not still declare a bundled closure')
})
