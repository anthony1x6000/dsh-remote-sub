// Desktop picker /ls contract: session-scoped listing from the resolved pool.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createFsRoutes } from '../lib/routes-fs.js'
import { MemFs, makeSftp, seed } from './helpers.js'


function sendJson(res, status, body) {
  res.statusCode = status
  res.payload = JSON.stringify(body)
}
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

async function call(route, { method = 'POST', url, body }) {
  const payload = body === undefined ? '' : JSON.stringify(body)
  const req = Readable.from([Buffer.from(payload)])
  req.method = method
  req.url = url || route.path
  const res = { statusCode: 0, payload: '', setHeader() {}, end(chunk) { this.payload += chunk == null ? '' : String(chunk) } }
  await route.handler(req, res)
  return { status: res.statusCode, json: JSON.parse(res.payload || 'null') }
}

function routesFor(sftp, binding) {
  const pool = {
    platform: 'posix',
    config: { commandTimeoutMs: 5000, encoding: 'utf-8' },
    detect: async () => {},
    sftp: async () => sftp,
  }
  const list = createFsRoutes({
    sendJson,
    readBody,
    resolveRequestBinding: async () => ({ ...binding, pool }),
    audit: () => {},
  })
  return Object.fromEntries(list.map((r) => [r.path, r]))
}

test('sidebar /ls returns session-bound listing from the resolved pool', async () => {
  const fs = new MemFs()
  seed(fs, { 'proj/src/a.ts': 'x' })
  fs.mkdirSync('/proj')
  fs.mkdirSync('/proj/src')
  const sftp = makeSftp(fs)
  const routes = routesFor(sftp, { ws: '/proj', host: '10.0.0.1', username: 'dev', port: 22, bound: true })
  const r = await call(routes['/dsh-remote/ls'], { method: 'GET', url: '/dsh-remote/ls?path=/proj&sessionId=s1' })
  assert.equal(r.status, 200)
  assert.equal(r.json.bound, true)
  assert.ok(r.json.items.some((it) => it.name === 'src'))
})
