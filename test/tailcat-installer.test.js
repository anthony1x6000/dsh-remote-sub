import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  TAILCAT_VERSION,
  tailcatLinuxAsset,
  installRemoteTailcat,
} from '../lib/tailcat-installer.js'

test('tailcatLinuxAsset maps Linux architectures to pinned release assets', () => {
  assert.match(tailcatLinuxAsset('x64').name, /linux_amd64\.tar\.gz$/)
  assert.match(tailcatLinuxAsset('x86_64').name, /linux_amd64\.tar\.gz$/)
  assert.match(tailcatLinuxAsset('aarch64').name, /linux_arm64\.tar\.gz$/)
  assert.match(tailcatLinuxAsset('armv7l').name, /linux_armv7\.tar\.gz$/)
  assert.equal(tailcatLinuxAsset('ppc64'), null)
})

test('installRemoteTailcat returns explicit binary without probing remote', async () => {
  let called = false
  const out = await installRemoteTailcat({
    binary: '  /opt/custom/tailcat  ',
    runRemote: async () => { called = true; return { code: 0, stdout: '' } },
    openSftp: async () => { called = true; throw new Error('unexpected sftp') },
    installer: { ensureLinux: async () => { called = true; return '/tmp/tc' } },
  })
  assert.equal(out, '/opt/custom/tailcat')
  assert.equal(called, false)
})

test('installRemoteTailcat rejects non-Linux remotes', async () => {
  await assert.rejects(
    installRemoteTailcat({
      runRemote: async () => ({ code: 0, stdout: 'DSH_OS=Darwin\nDSH_ARCH=arm64\nDSH_HOME=/Users/a\n' }),
      openSftp: async () => { throw new Error('unexpected sftp') },
      installer: { ensureLinux: async () => '/tmp/tc' },
    }),
    /requires a Linux remote \(reported Darwin\)/,
  )
})

test('installRemoteTailcat skips upload when matching version is already installed', async () => {
  let uploaded = false
  const out = await installRemoteTailcat({
    runRemote: async (cmd) => {
      if (cmd.includes('DSH_OS=')) return { code: 0, stdout: 'DSH_OS=Linux\nDSH_ARCH=x86_64\nDSH_HOME=/home/virt\n' }
      if (cmd.includes('DSH_TAILCAT_READY')) return { code: 0, stdout: 'DSH_TAILCAT_READY' }
      throw new Error(`unexpected command: ${cmd}`)
    },
    openSftp: async () => ({ fastPut: async () => { uploaded = true } }),
    installer: { ensureLinux: async (arch) => { assert.equal(arch, 'x86_64'); return '/local/tailcat' } },
  })
  assert.equal(out, '/home/virt/.local/bin/tailcat')
  assert.equal(uploaded, false)
})

test('installRemoteTailcat uploads, verifies version, and cleans up temp file on verify failure', async () => {
  const cmds = []
  const puts = []
  const out = await installRemoteTailcat({
    runRemote: async (cmd) => {
      cmds.push(cmd)
      if (cmd.includes('DSH_OS=')) return { code: 0, stdout: 'DSH_OS=Linux\nDSH_ARCH=aarch64\nDSH_HOME=/home/virt\n' }
      if (cmd.includes('DSH_TAILCAT_READY')) return { code: 0, stdout: '' }
      if (cmd.includes('mkdir -p')) return { code: 0, stdout: '' }
      if (cmd.includes('mv -f')) return { code: 0, stdout: `tailcat ${TAILCAT_VERSION}\n` }
      throw new Error(`unexpected command: ${cmd}`)
    },
    openSftp: async () => ({ fastPut: async (lp, rp) => { puts.push([lp, rp]) } }),
    installer: { ensureLinux: async () => '/local/tailcat-arm64' },
  })
  assert.equal(out, '/home/virt/.local/bin/tailcat')
  assert.equal(puts.length, 1)
  assert.equal(puts[0][0], '/local/tailcat-arm64')

  const cleanupCmds = []
  await assert.rejects(
    installRemoteTailcat({
      runRemote: async (cmd) => {
        cleanupCmds.push(cmd)
        if (cmd.includes('DSH_OS=')) return { code: 0, stdout: 'DSH_OS=Linux\nDSH_ARCH=x86_64\nDSH_HOME=/home/virt\n' }
        if (cmd.includes('DSH_TAILCAT_READY')) return { code: 0, stdout: '' }
        if (cmd.includes('mkdir -p')) return { code: 0, stdout: '' }
        if (cmd.includes('mv -f')) return { code: 1, stdout: '', stderr: 'bad binary' }
        return { code: 0, stdout: '' }
      },
      openSftp: async () => ({ fastPut: async () => {} }),
      installer: { ensureLinux: async () => '/local/tailcat' },
    }),
    /did not verify/,
  )
  assert.ok(cleanupCmds.some((c) => c.startsWith('rm -f ')), 'expected remote temp cleanup on verification failure')
})
