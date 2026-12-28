// Regression test for SystemOpenSshPool SFTP upload deadlock.
//
// In session-a12188ad-b8f6-413e-aa44-5c5513c84f82, every rw_upload over the
// system-OpenSSH backend stalled at exactly 2,326,528 bytes: ssh2's SFTP send
// window reached 0 while child.stdin.write() returned true, so Node never
// emitted 'drain' and onStdinDrain never refilled outgoing.window.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { SystemOpenSshPool } from '../lib/openssh.js'

// Minimal SFTP v3 server speaking over stdin/stdout (enough for INIT/OPEN/WRITE/CLOSE).
const FAKE_SSH_SFTP = `#!/usr/bin/env node
import { writeFileSync, openSync, writeSync, closeSync } from 'node:fs'
const target = process.argv[process.argv.length - 1]
let buf = Buffer.alloc(0)
let received = 0
let fd = -1
const outFile = process.env.DSH_FAKE_SFTP_OUT
const send = (type, payload) => {
  const frame = Buffer.alloc(4 + 1 + payload.length)
  frame.writeUInt32BE(1 + payload.length, 0)
  frame[4] = type
  payload.copy(frame, 5)
  process.stdout.write(frame)
}
const statusOk = (id) => {
  const p = Buffer.alloc(4 + 4 + 4 + 4)
  p.writeUInt32BE(id, 0)
  p.writeUInt32BE(0, 4) // SSH_FX_OK
  p.writeUInt32BE(0, 8)
  p.writeUInt32BE(0, 12)
  send(101, p) // SSH_FXP_STATUS
}
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk])
  while (buf.length >= 4) {
    const len = buf.readUInt32BE(0)
    if (buf.length < 4 + len) return
    const type = buf[4]
    const body = buf.subarray(5, 4 + len)
    buf = buf.subarray(4 + len)
    if (type === 1) { // INIT -> VERSION 3
      const p = Buffer.alloc(4)
      p.writeUInt32BE(3, 0)
      send(2, p)
    } else if (type === 3) { // OPEN -> HANDLE
      const id = body.readUInt32BE(0)
      if (outFile) fd = openSync(outFile, 'w')
      const p = Buffer.alloc(4 + 4 + 1)
      p.writeUInt32BE(id, 0)
      p.writeUInt32BE(1, 4)
      p[8] = 0x31
      send(102, p)
    } else if (type === 6) { // WRITE -> STATUS OK
      const id = body.readUInt32BE(0)
      const hlen = body.readUInt32BE(4)
      const offset = Number(body.readBigUInt64BE(8 + hlen))
      const off = 8 + hlen + 8
      const dlen = body.readUInt32BE(off)
      const data = body.subarray(off + 4, off + 4 + dlen)
      if (fd >= 0) writeSync(fd, data, 0, data.length, offset)
      received += data.length
      statusOk(id)
    } else if (type === 4) { // CLOSE -> STATUS OK
      const id = body.readUInt32BE(0)
      if (fd >= 0) { closeSync(fd); fd = -1 }
      if (outFile) writeFileSync(outFile + '.bytes', String(received))
      statusOk(id)
    } else if (type === 200) { // EXTENDED -> OP_UNSUPPORTED
      const id = body.readUInt32BE(0)
      const p = Buffer.alloc(16)
      p.writeUInt32BE(id, 0)
      p.writeUInt32BE(8, 4)
      send(101, p)
    } else if (type === 9 || type === 10 || type === 16) { // SETSTAT / FSETSTAT / REALPATH
      const id = body.readUInt32BE(0)
      statusOk(id)
    }
  }
})
`

test('SystemOpenSshPool fastPut transfers past the 256 KB window without stalling', { skip: process.platform === 'win32', timeout: 15000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-openssh-win-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fakeSsh = path.join(dir, 'fake-ssh.mjs')
  const src = path.join(dir, 'src.bin')
  const dst = path.join(dir, 'dst.bin')
  writeFileSync(fakeSsh, FAKE_SSH_SFTP)
  chmodSync(fakeSsh, 0o755)
  const payload = Buffer.alloc(4 * 1024 * 1024, 0x41)
  writeFileSync(src, payload)
  const prevOut = process.env.DSH_FAKE_SFTP_OUT
  process.env.DSH_FAKE_SFTP_OUT = dst
  t.after(() => {
    if (prevOut === undefined) delete process.env.DSH_FAKE_SFTP_OUT
    else process.env.DSH_FAKE_SFTP_OUT = prevOut
  })

  const pool = new SystemOpenSshPool({
    host: 'example.test', port: 22, username: 'tester',
    privateKeyPath: '', password: '', passphrase: '',
    hostKeyMode: 'accept-new', connectTimeoutMs: 5000, commandTimeoutMs: 5000,
    maxOutputChars: 100000, backend: 'openssh', sshBinary: fakeSsh,
  })
  t.after(() => pool.close())

  const sftp = await pool.sftp()
  await sftp.fastPut(src, '/remote/dst.bin')
  assert.equal(Number(readFileSync(dst + '.bytes', 'utf8')), payload.length)
  assert.equal(readFileSync(dst).length, payload.length)
})
