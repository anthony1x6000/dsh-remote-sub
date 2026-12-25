// dsh-remote — which machine and workspace each session without a mirror uses.
//
// The active machine is shared by the whole host, so it cannot say where one
// session's commands go. Entries hold an identity and a path, never credentials,
// and are saved so a restart does not send a session to another machine.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const MAX_SESSIONS = 500
const MAX_PARENTS = 8

/** Stable id of the calling session, or '' for a call with no session. */
export function sessionKeyOf(exec) {
  return String(exec?.agent?.session?.id || exec?.agent?.id || '')
}

/**
 * @param {object} opts
 * @param {string} opts.file - JSON file the entries are saved in.
 * @param {(id: string) => object|undefined} opts.sessionById - live session lookup, for nested subagents.
 */
export function createSessionMachines({ file, sessionById = () => undefined }) {
  let entries
  const load = () => {
    if (entries) return entries
    entries = new Map()
    try {
      for (const [id, entry] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) {
        if (entry && entry.target && entry.target.host) entries.set(id, entry)
      }
    } catch { /* first use, or an unreadable file: start empty */ }
    return entries
  }
  const save = () => {
    const tmp = `${file}.tmp-${process.pid}`
    try {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(entries)), { mode: 0o600 })
      renameSync(tmp, file)
    } catch { try { rmSync(tmp, { force: true }) } catch { /* memory still holds the entry */ } }
  }
  return {
    /** The session's own entry, else its nearest parent's. */
    get(exec) {
      const known = load()
      let id = sessionKeyOf(exec)
      let header = exec?.agent?.session?.header
      for (let depth = 0; id && depth < MAX_PARENTS; depth++) {
        if (known.has(id)) return known.get(id)
        id = String(header?.parentSession || '')
        try { header = id ? sessionById(id)?.header : undefined } catch { header = undefined }
      }
      return null
    },
    set(exec, entry) {
      const id = sessionKeyOf(exec)
      if (!id) return
      const known = load()
      if (known.get(id) === entry) return
      known.delete(id)
      known.set(id, entry)
      while (known.size > MAX_SESSIONS) known.delete(known.keys().next().value)
      save()
    },
  }
}
