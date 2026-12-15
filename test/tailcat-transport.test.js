// tailcat transport: the machine dials its SSH port through the tailcat CLI,
// which runs as an OpenSSH ProxyCommand. These tests pin the pure pieces that
// are easy to get subtly wrong: the command quoting, backend selection, the
// generated argument vector, and machine-field normalization/reset.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { hasTailcat, tailcatFields, tailcatProxyCommand } from '../lib/tailcat.js'
import { backendFor, probeBackendFor } from '../lib/backend-choice.js'
import { baseSshArgs } from '../lib/openssh.js'
import { applyMachine, resolveProbeCredentials } from '../lib/registry.js'

const ADDRESS = 'tcomFwWCCcjS5nKNqAod034nWoJZW0LZqDhhC8U_dKdnDRYQ8uNGFpGQEu'
const baseConfig = (over = {}) => ({
  host: 'tailcat-box',
  port: 22,
  username: 'virt',
  password: '',
  privateKeyPath: '',
  passphrase: '',
  workspace: '',
  useAgent: false,
  keyboardInteractive: false,
  hostKeyMode: 'accept-new',
  connectTimeoutMs: 15000,
  commandTimeoutMs: 20000,
  maxOutputChars: 200000,
  backend: 'openssh',
  ...over,
})

test('tailcat fields normalize and an absent address means no tailcat', () => {
  assert.deepEqual(tailcatFields(null), { tailcatAddress: '', tailcatPort: 22, tailcatBinary: '', tailcatKey: '' })
  assert.deepEqual(tailcatFields({ tailcatAddress: '  tcABC  ', tailcatPort: 2222, tailcatBinary: ' /x/tc ', tailcatKey: ' k ' }), {
    tailcatAddress: 'tcABC', tailcatPort: 2222, tailcatBinary: '/x/tc', tailcatKey: 'k',
  })
  assert.equal(tailcatFields({ tailcatPort: 0 }).tailcatPort, 22)
  assert.equal(tailcatFields({ tailcatPort: 70000 }).tailcatPort, 22)
  assert.equal(hasTailcat({ tailcatAddress: '   ' }), false)
  assert.equal(hasTailcat({ tailcatAddress: 'tcABC' }), true)
})

test('tailcat ProxyCommand quotes every token and puts the key flag before the address', () => {
  assert.equal(
    tailcatProxyCommand({ tailcatAddress: ADDRESS }),
    `'tailcat' '${ADDRESS}' '22'`,
  )
  assert.equal(
    tailcatProxyCommand({
      tailcatAddress: ADDRESS,
      tailcatPort: 2222,
      tailcatBinary: '/opt/my tools/tailcat',
      tailcatKey: "/home/me/it's key.json",
    }),
    `'/opt/my tools/tailcat' '--key=/home/me/it'\\''s key.json' '${ADDRESS}' '2222'`,
  )
  assert.equal(tailcatProxyCommand({}), '')
})

test('tailcat forces the system-OpenSSH backend even when a native credential exists', () => {
  assert.equal(backendFor({ backend: 'native', password: 'secret' }, {}), 'native')
  assert.equal(backendFor({ backend: 'native', password: 'secret', tailcatAddress: ADDRESS }, {}), 'openssh')
  assert.equal(probeBackendFor({ tailcatAddress: ADDRESS }, null, {}), 'openssh')
})

test('baseSshArgs adds one tailcat ProxyCommand and skips the jump-host ProxyCommand', () => {
  const args = baseSshArgs(baseConfig({
    tailcatAddress: ADDRESS,
    proxy: { host: 'bastion', port: 22, username: 'jump' },
  }))
  const proxyCommands = args.filter((a) => String(a).startsWith('ProxyCommand='))
  assert.deepEqual(proxyCommands, [`ProxyCommand='tailcat' '${ADDRESS}' '22'`])
  assert.ok(!args.includes('ProxyJump=bastion'))
})

test('baseSshArgs carries the configured tailcat binary, port and key', () => {
  const args = baseSshArgs(baseConfig({
    tailcatAddress: ADDRESS,
    tailcatPort: 2222,
    tailcatBinary: '/opt/tailcat',
    tailcatKey: 'client-lab',
  }))
  assert.ok(args.includes(`ProxyCommand='/opt/tailcat' '--key=client-lab' '${ADDRESS}' '2222'`))
})

test('applyMachine copies tailcat settings and resets them on the next machine', () => {
  const config = {}
  applyMachine(config, {
    host: 'tailcat-box',
    username: 'virt',
    backend: 'native',
    tailcatAddress: ADDRESS,
    tailcatPort: 2222,
    tailcatBinary: '/opt/tailcat',
    tailcatKey: 'client-lab',
  })
  assert.equal(config.tailcatAddress, ADDRESS)
  assert.equal(config.tailcatPort, 2222)
  assert.equal(config.tailcatBinary, '/opt/tailcat')
  assert.equal(config.tailcatKey, 'client-lab')
  assert.equal(config.backend, 'openssh', 'a tailcat machine cannot dial through ssh2')

  applyMachine(config, { host: 'plain-box', username: 'virt', backend: 'native' })
  assert.equal(config.tailcatAddress, '')
  assert.equal(config.tailcatPort, 22)
  assert.equal(config.tailcatBinary, '')
  assert.equal(config.tailcatKey, '')
  assert.equal(config.backend, 'native')
})

test('resolveProbeCredentials merges stored tailcat settings with form overrides', () => {
  const stored = {
    tailcatAddress: ADDRESS,
    tailcatPort: 2222,
    tailcatBinary: '/opt/tailcat',
    tailcatKey: 'server-key',
  }
  const merged = resolveProbeCredentials({ host: 'tailcat-box', tailcatKey: 'form-key' }, stored)
  assert.equal(merged.tailcatAddress, ADDRESS)
  assert.equal(merged.tailcatPort, 2222)
  assert.equal(merged.tailcatBinary, '/opt/tailcat')
  assert.equal(merged.tailcatKey, 'form-key')

  const cleared = resolveProbeCredentials({ host: 'tailcat-box', tailcatAddress: '' }, stored)
  assert.equal(cleared.tailcatAddress, ADDRESS, 'an empty form value keeps the stored address')
})
