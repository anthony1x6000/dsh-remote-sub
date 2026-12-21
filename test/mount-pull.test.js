// Pull mounts: the REMOTE machine serves a directory over tailcat and this
// orchestrator mounts it locally with user-space sshfs (no root, no installs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildRemotePullServeScript, buildRemotePullStopScript, buildPullSshfsArgs, buildLocalUnmountArgs,
} from '../lib/mount.js'

const PUB = 'nodekey:6d93f3f1d25560205fa90cfe131c188c1191407a9c9358c95ab37e1a59866361'

test('remote serve script blocks on a fifo until the address line, never sleeps', () => {
  const { script, dir } = buildRemotePullServeScript({ nonce: 'p1', source: '/srv/data', localPubkey: PUB, binary: 'tailcat' })
  assert.equal(dir, '$HOME/.cache/dsh-remote/pull-p1')
  assert.match(script, /mkfifo "\$dir\/out"/)
  assert.match(script, /--allow=nodekey:6d93/)
  assert.match(script, /--files='\/srv\/data:rw'/)
  assert.match(script, /while IFS= read -r line; do/)
  assert.match(script, /DSH_PULL_ADDR=/)
  assert.doesNotMatch(script, /sleep/)
  assert.doesNotMatch(script, /sudo/)
})

test('remote serve script rejects a relative source and a bad pubkey', () => {
  assert.throws(() => buildRemotePullServeScript({ nonce: 'p1', source: 'data', localPubkey: PUB }), /absolute/)
  assert.throws(() => buildRemotePullServeScript({ nonce: 'p1', source: '/srv/x', localPubkey: 'bad' }), /nodekey/)
})

test('remote stop script kills the server and removes its private dir', () => {
  const { script } = buildRemotePullStopScript({ nonce: 'p1' })
  assert.match(script, /kill "\$\(cat "\$dir\/pid"\)"/)
  assert.match(script, /rm -rf "\$dir"/)
})

test('local sshfs argv mounts through the local tailcat proxy, no shell and no sudo', () => {
  const args = buildPullSshfsArgs({ target: '/home/virt/mnt/x', proxyPath: '/home/virt/.cache/dsh-remote/pull-p1/proxy.sh', readOnly: false })
  assert.equal(args[0], 'dummy:/')
  assert.equal(args[1], '/home/virt/mnt/x')
  assert.match(args[3], /^ProxyCommand=\/home\/virt\/\.cache\/dsh-remote\/pull-p1\/proxy\.sh,/)
  assert.match(args[3], /reconnect/)
  const ro = buildPullSshfsArgs({ target: '/m', proxyPath: '/p', readOnly: true })
  assert.ok(ro.includes('ro'), 'read-only adds a ro option')
})

test('local unmount uses fusermount3 and never sudo', () => {
  assert.deepEqual(buildLocalUnmountArgs({ target: '/home/virt/mnt/x' }), ['-u', '/home/virt/mnt/x'])
})
