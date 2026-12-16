// /remote-forget-key cleared only the native JSON trust registry
// (known_hosts.json). Machines on the openssh backend pin the host key in a
// plain known_hosts file that `ssh` reads; forgetting there did nothing, so a
// host that re-keyed stayed "REMOTE HOST IDENTIFICATION HAS CHANGED" for ever.
// The plain store is written by ssh itself, so its entries can be hashed
// (HashKnownHosts) and use [host]:port for non-default ports — both shapes
// must be found and removed while every unrelated line stays byte for byte.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createWorkspaceRoutes } from '../lib/routes-workspace.js'
// Namespace, not named imports: these exports arrive with the fix, and a
// missing named export would kill the file before its first assertion instead
// of running RED.
import * as hostkey from '../lib/hostkey.js'
import { createHostKeyGuard, makeKeyBlob } from '../lib/hostkey.js'

const SALT = Buffer.from('0123456789abcdef0123')

/** One `|1|salt|hash` field as ssh writes it with HashKnownHosts=yes. */
function sshHash(name) {
  const mac = createHmac('sha1', SALT).update(name).digest('base64').replace(/=+$/, '')
  const salt = SALT.toString('base64').replace(/=+$/, '')
  return `|1|${salt}|${mac}`
}

function tmpFile() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-openssh-forget-'))
  return { dir, file: path.join(dir, 'known_hosts') }
}

test('forgetOpenSshHostKey removes plain and hashed lines for [host]:port and keeps everything else', () => {
  const { dir, file } = tmpFile()
  try {
    const keep = [
      '# comment for [seam.example]:2222',
      '@cert-authority *.example ssh-ed25519 AAAA',
      '[other.example]:2222 ssh-ed25519 AAAA',
      '[seam.example]:2223 ssh-ed25519 AAAA', // right host, wrong port
      `${sshHash('[seam.example]:2223')} ssh-ed25519 AAAA`,
      'seam.example ssh-ed25519 AAAA', // right host name, default-port spelling
    ]
    const drop = [
      '[seam.example]:2222 ssh-ed25519 AAAA',
      `${sshHash('[seam.example]:2222')} ssh-ed25519 BBBB`,
    ]
    writeFileSync(file, [...keep, ...drop, ''].join('\n'))
    const result = hostkey.forgetOpenSshHostKey(file, 'seam.example', 2222)
    assert.equal(result.error, null)
    assert.equal(result.removed, 2, 'the plain and the hashed entry for this host:port are both gone')
    assert.equal(readFileSync(file, 'utf8'), [...keep, ''].join('\n'), 'unrelated lines are preserved byte for byte')
    assert.ok(readdirSync(dir).every((name) => !name.includes('.dsh-tmp-')), 'no temp litter')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('forgetOpenSshHostKey hashes the port-22 name the way ssh does (no brackets) and keeps look-alikes', () => {
  const { dir, file } = tmpFile()
  try {
    const keep = [
      'seam.example.evil ssh-ed25519 AAAA',
      `${sshHash('evil.example')} ssh-ed25519 AAAA`,
      '# seam.example ssh-ed25519 AAAA',
      '',
    ]
    const drop = [
      'seam.example ssh-ed25519 AAAA',
      `${sshHash('seam.example')} ssh-ed25519 BBBB`,
    ]
    writeFileSync(file, [...keep, ...drop].join('\n'))
    const result = hostkey.forgetOpenSshHostKey(file, 'seam.example', 22)
    assert.equal(result.removed, 2)
    assert.equal(result.error, null)
    assert.equal(readFileSync(file, 'utf8'), keep.join('\n'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('forgetOpenSshHostKey keeps the file mode and reports a missing file as nothing to remove', () => {
  const { dir, file } = tmpFile()
  try {
    assert.deepEqual(hostkey.forgetOpenSshHostKey(file, 'seam.example', 22), { removed: 0, error: null })
    assert.equal(existsSync(file), false, 'forgetting an absent store must not create one')
    writeFileSync(file, 'seam.example ssh-ed25519 AAAA\n')
    // POSIX modes only: Windows has no chmod bit that survives a rewrite.
    if (process.platform !== 'win32') chmodSync(file, 0o600)
    assert.equal(hostkey.forgetOpenSshHostKey(file, 'seam.example', 22).removed, 1)
    if (process.platform !== 'win32') {
      assert.equal(statSync(file).mode & 0o777, 0o600, 'the rewritten known_hosts keeps its permissions')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('forgetHostKey clears the native registry AND the openssh known_hosts for the target', () => {
  const { dir, file: opensshFile } = tmpFile()
  try {
    const jsonFile = path.join(dir, 'known_hosts.json')
    const config = { host: 'seam.example', port: 2222, hostKeyMode: 'accept-new' }
    assert.equal(createHostKeyGuard(config, jsonFile).verifier(makeKeyBlob('ssh-ed25519', 5)), true)
    writeFileSync(opensshFile, [
      '[seam.example]:2222 ssh-ed25519 AAAA',
      `${sshHash('[seam.example]:2222')} ssh-ed25519 BBBB`,
      'other.example ssh-ed25519 AAAA',
      '',
    ].join('\n'))
    const result = hostkey.forgetHostKey(config, { knownHostsFile: jsonFile, opensshKnownHostsFile: opensshFile })
    assert.equal(result.error, null)
    assert.equal(result.nativeCleared, true)
    assert.equal(JSON.parse(readFileSync(jsonFile, 'utf8'))['seam.example:2222'], undefined)
    assert.equal(readFileSync(opensshFile, 'utf8'), 'other.example ssh-ed25519 AAAA\n')
    assert.equal(result.opensshEntriesRemoved, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('forgetHostKey reports a native store it could not read instead of claiming success', () => {
  const { dir, file: opensshFile } = tmpFile()
  try {
    const jsonFile = path.join(dir, 'known_hosts.json')
    mkdirSync(jsonFile) // readFileSync on a directory fails with EISDIR on every platform
    writeFileSync(opensshFile, 'seam.example ssh-ed25519 AAAA\n')
    const config = { host: 'seam.example', port: 22, hostKeyMode: 'accept-new' }
    const result = hostkey.forgetHostKey(config, { knownHostsFile: jsonFile, opensshKnownHostsFile: opensshFile })
    assert.equal(result.nativeCleared, false)
    assert.match(result.error, /known_hosts trust store could not be read/)
    assert.equal(readFileSync(opensshFile, 'utf8'), '', 'the openssh entry is still cleared')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('POST /dsh-remote/forget-key clears the openssh known_hosts too (the backend ally uses)', async () => {
  const { dir, file: opensshFile } = tmpFile()
  try {
    const jsonFile = path.join(dir, 'known_hosts.json')
    writeFileSync(opensshFile, `${sshHash('ally')} ssh-ed25519 AAAA\n`)
    const replies = []
    const route = createWorkspaceRoutes({
      config: { host: 'ally', port: 22, hostKeyMode: 'accept-new' },
      knownHostsFile: () => jsonFile,
      opensshKnownHostsFile: () => opensshFile,
      status: () => ({ host: 'ally', port: 22 }),
      sendJson: (_res, status, json) => replies.push([status, json]),
    }).find((r) => r.path === '/dsh-remote/forget-key')
    const res = Object.assign(new EventEmitter(), { setHeader() {}, end() {} })
    await route.handler({ method: 'POST' }, res)
    assert.equal(replies.length, 1)
    assert.equal(replies[0][0], 200)
    assert.equal(replies[0][1].ok, true)
    assert.equal(replies[0][1].opensshEntriesRemoved, 1)
    assert.equal(readFileSync(opensshFile, 'utf8'), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
