// Misc singleton routes: /explorer-auto-open, /workspace-mirrors and
// /workspace-cleanup — small surfaces grouped so no one-route file accretes.
//
// Extracted from lib/index.js (issue #82: the god-file split). Handler bodies
// moved VERBATIM; the mechanisms live in ./workspace-cleanup.js and the entry's
// workspace closures — this file only adapts the HTTP surface to them.
// Entry-owned state (the late-assembled in-process API) arrives as `deps`.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

// Issue #119: the browser origin is not a durable identity (tether can use a
// different one). Keep the auto-open preference with the other user overrides
// in DSH_HOME so every origin reads the same explicit choice.
const EXPLORER_AUTO_OPEN_FILE = '.dsh-remote-explorer-auto-open'
function readExplorerAutoOpen(home) {
  try {
    const value = readFileSync(path.join(home, EXPLORER_AUTO_OPEN_FILE), 'utf8').trim()
    return value === '1' || value === '0' ? value : null
  } catch {
    return null
  }
}

/**
 * @param {object} deps
 * @param {(res: object, status: number, body: object) => void} deps.sendJson
 * @param {(req: object) => Promise<string>} deps.readBody
 * @param {() => string} deps.dshBase - $DSH_HOME of the RUNNING host.
 * @param {() => object} deps.getHostApi - LATE-BOUND: the in-process API is
 *   assembled AFTER route registration, so handlers resolve it per request.
 * @returns {Array<object>} route descriptors for registerHttpTransports.
 */
export function createMiscRoutes({ sendJson, readBody, dshBase, getHostApi }) {
  return [
    {
      kind: 'exact',
      path: '/dsh-remote/explorer-auto-open',
      handler: async (req, res) => {
        if (req.method === 'GET') {
          const saved = readExplorerAutoOpen(dshBase())
          return sendJson(res, 200, { ok: true, enabled: saved !== '0', persisted: saved !== null })
        }
        if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        try {
          const body = JSON.parse((await readBody(req)) || '{}')
          if (typeof body.enabled !== 'boolean') return sendJson(res, 400, { ok: false, error: 'enabled must be boolean' })
          try {
            writeFileSync(path.join(dshBase(), EXPLORER_AUTO_OPEN_FILE), body.enabled ? '1' : '0')
          } catch {
            return sendJson(res, 500, { ok: false, error: 'cannot persist the setting (read-only home?)' })
          }
          return sendJson(res, 200, { ok: true, enabled: body.enabled, persisted: true })
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: String((err && err.message) || err) })
        }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-remote/workspace-mirrors',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        // Late-bound: the in-process API is assembled after route registration.
        const hostApi = getHostApi()
        // The settings page's cleanup section: every local mirror with its
        // sessions, sizes and occupancy, straight off the in-process API (one
        // implementation behind both faces).
        if (!hostApi) return sendJson(res, 503, { ok: false, error: 'in-process API unavailable' })
        try {
          return sendJson(res, 200, { ok: true, mirrors: await hostApi.listWorkspaceMirrors({}) })
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: String((err && err.message) || err) })
        }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-remote/workspace-cleanup',
      handler: async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        // Late-bound: the in-process API is assembled after route registration.
        const hostApi = getHostApi()
        if (!hostApi) return sendJson(res, 503, { ok: false, error: 'in-process API unavailable' })
        try {
          const body = JSON.parse((await readBody(req)) || '{}')
          const localMirror = String(body.localMirror || '')
          const mode = String(body.mode || '')
          if (!localMirror) return sendJson(res, 400, { ok: false, error: 'localMirror is required' })
          let result
          if (mode === 'all') {
            result = await hostApi.deleteRemoteWorkspace({ localMirror, force: body.force === true })
          } else if (mode === 'sessions') {
            result = await hostApi.deleteWorkspaceSessions({ localMirror, force: body.force === true })
          } else if (mode === 'recent') {
            result = await hostApi.forgetWorkspaceRecent({ localMirror })
          } else {
            return sendJson(res, 400, { ok: false, error: 'mode must be all | sessions | recent' })
          }
          return sendJson(res, 200, { ok: true, ...result })
        } catch (err) {
          // Coded errors carry user-facing messages; WORKSPACE_BUSY must reach
          // the UI as 409 so the page can say WHICH sessions hold the workspace.
          const status = (err && err.code === 'WORKSPACE_BUSY') ? 409 : (err && err.code === 'VALIDATION') ? 400 : 500
          const out = { ok: false, error: String((err && err.message) || err) }
          if (err && err.code) out.code = err.code
          if (err && Array.isArray(err.liveSessions)) out.liveSessions = err.liveSessions
          return sendJson(res, status, out)
        }
      },
    },
  ]
}
