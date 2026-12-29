import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { fetchUpdate } from './update.js'

const require_ = createRequire(import.meta.url)
const { quotePosix } = require_('./posix-shell.cjs')

export const TAILCAT_VERSION = '0.8.0'

const RELEASE = `https://github.com/tailscale/tailcat/releases/download/v${TAILCAT_VERSION}`
const ASSETS = Object.freeze({
  amd64: { name: `tailcat_${TAILCAT_VERSION}_linux_amd64.tar.gz`, sha256: '46a243659c28249f42702ecad4af136a388d5c8f7a77a7eaaa77f98495d5ba61' },
  arm64: { name: `tailcat_${TAILCAT_VERSION}_linux_arm64.tar.gz`, sha256: '15146751ae42730c93fa13ebf609c462c8d167bcfda0b67f8f9c337eb4981e99' },
  armv7: { name: `tailcat_${TAILCAT_VERSION}_linux_armv7.tar.gz`, sha256: '9800b51d054fca66aacf9d44ea48f42a7adb88707648fa2ace1260391f1bef26' },
})

function normalizedArch(value) {
  const arch = String(value || '').trim().toLowerCase()
  if (['x64', 'x86_64', 'amd64'].includes(arch)) return 'amd64'
  if (['arm64', 'aarch64'].includes(arch)) return 'arm64'
  if (['arm', 'armv7', 'armv7l'].includes(arch)) return 'armv7'
  return ''
}

export function tailcatLinuxAsset(arch) {
  return ASSETS[normalizedArch(arch)] || null
}

function tarTailcat(bytes) {
  const tar = gunzipSync(bytes, { maxOutputLength: 24 * 1024 * 1024 })
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512)
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    if (!name) break
    const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim()
    const size = sizeText ? Number.parseInt(sizeText, 8) : 0
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) throw new Error('invalid tailcat release archive')
    const kind = header[156] || 48
    const dataAt = offset + 512
    if (path.posix.basename(name) === 'tailcat' && (kind === 48 || kind === 0)) return Buffer.from(tar.subarray(dataAt, dataAt + size))
    offset = dataAt + Math.ceil(size / 512) * 512
  }
  throw new Error('tailcat release archive contains no executable')
}

async function downloadAsset(asset, fetchImpl) {
  const response = await fetchImpl(`${RELEASE}/${asset.name}`, { headers: { 'user-agent': 'dsh-remote-tailcat-installer' } })
  if (!response.ok) throw new Error(`tailcat download failed (HTTP ${response.status})`)
  const archive = Buffer.from(await response.arrayBuffer())
  if (archive.length > 16 * 1024 * 1024) throw new Error('tailcat release archive exceeds size limit')
  const actual = createHash('sha256').update(archive).digest('hex')
  if (actual !== asset.sha256) throw new Error(`tailcat release checksum mismatch for ${asset.name}`)
  return tarTailcat(archive)
}

/** Fetch and cache a checksum-verified official Linux executable. */
export function createTailcatInstaller({ cacheDir, fetchImpl = fetchUpdate } = {}) {
  const root = path.resolve(cacheDir || path.join(process.cwd(), '.cache', 'dsh-remote', 'tailcat'))
  const inFlight = new Map()

  const ensureLinux = (arch) => {
    const normalized = normalizedArch(arch)
    const asset = ASSETS[normalized]
    if (!asset) throw new Error(`tailcat has no official Linux binary for architecture ${String(arch || 'unknown')}`)
    const target = path.join(root, `v${TAILCAT_VERSION}`, normalized, 'tailcat')
    const key = normalized
    if (existsSync(target)) return Promise.resolve(target)
    if (inFlight.has(key)) return inFlight.get(key)
    const pending = (async () => {
      mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
      const binary = await downloadAsset(asset, fetchImpl)
      const temporary = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
      try {
        writeFileSync(temporary, binary, { mode: 0o700, flag: 'wx' })
        renameSync(temporary, target)
      } finally {
        rmSync(temporary, { force: true })
      }
      return target
    })().finally(() => inFlight.delete(key))
    inFlight.set(key, pending)
    return pending
  }

  return {
    ensureLinux,
    ensureLocal: () => {
      if (process.platform !== 'linux') throw new Error(`automatic tailcat install is not available on ${process.platform}; set tailcatBinary to an installed executable`)
      return ensureLinux(process.arch)
    },
  }
}

/** Install the verified Linux binary into a remote user's home over SSH/SFTP. */
export async function installRemoteTailcat({ runRemote, openSftp, installer, binary = '' } = {}) {
  const custom = String(binary || '').trim()
  if (custom) return custom
  if (typeof runRemote !== 'function' || typeof openSftp !== 'function' || !installer) {
    throw new Error('tailcat remote installation needs SSH, SFTP, and an installer')
  }
  const probe = await runRemote('printf "DSH_OS=%s\\nDSH_ARCH=%s\\nDSH_HOME=%s\\n" "$(uname -s)" "$(uname -m)" "$HOME"')
  const fields = Object.fromEntries(String(probe?.stdout || '').split(/\r?\n/).map((line) => {
    const at = line.indexOf('=')
    return at > 0 ? [line.slice(0, at), line.slice(at + 1)] : ['', '']
  }).filter(([key]) => key))
  if (probe?.code !== 0 || fields.DSH_OS !== 'Linux') {
    throw new Error(`automatic tailcat install requires a Linux remote (reported ${fields.DSH_OS || 'unknown'})`)
  }
  const home = String(fields.DSH_HOME || '')
  if (!home.startsWith('/') || /[\0\r\n]/.test(home)) throw new Error('remote home directory is unavailable for tailcat installation')
  const localPath = await installer.ensureLinux(fields.DSH_ARCH)
  const destDir = path.posix.join(home, '.local', 'bin')
  const dest = path.posix.join(destDir, 'tailcat')
  const cacheDir = path.posix.join(home, '.cache', 'dsh-remote', 'tailcat')
  const destQ = quotePosix(dest)
  const check = await runRemote(`if [ -x ${destQ} ] && ${destQ} version 2>/dev/null | grep -F ${quotePosix(TAILCAT_VERSION)} >/dev/null; then printf DSH_TAILCAT_READY; fi`)
  if (check?.code === 0 && String(check.stdout || '').includes('DSH_TAILCAT_READY')) return dest

  const remoteTemp = path.posix.join(cacheDir, `tailcat-${TAILCAT_VERSION}-${process.pid}-${randomBytes(4).toString('hex')}`)
  const prepare = await runRemote(`umask 077; mkdir -p ${quotePosix(destDir)} ${quotePosix(cacheDir)} && chmod 700 ${quotePosix(destDir)} ${quotePosix(cacheDir)}`)
  if (prepare?.code !== 0) throw new Error(`could not prepare remote tailcat directory: ${String(prepare?.stderr || prepare?.stdout || `exit ${prepare?.code}`)}`)
  try {
    await (await openSftp()).fastPut(localPath, remoteTemp)
    const install = await runRemote(`chmod 700 ${quotePosix(remoteTemp)} && mv -f ${quotePosix(remoteTemp)} ${destQ} && chmod 700 ${destQ} && ${destQ} version`)
    if (install?.code !== 0 || !String(install?.stdout || '').includes(TAILCAT_VERSION)) {
      throw new Error(`remote tailcat installation did not verify: ${String(install?.stderr || install?.stdout || `exit ${install?.code}`)}`)
    }
  } catch (error) {
    await runRemote(`rm -f ${quotePosix(remoteTemp)}`).catch(() => {})
    throw error
  }
  return dest
}
