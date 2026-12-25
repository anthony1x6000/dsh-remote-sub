// dsh-remote — one-file SFTP upload that survives a dropped channel.

const TRANSPORT_LOST = /timed out|channel closed|connection lost|not connected|ECONNRESET|no response/i

/**
 * Upload with one retry on a fresh channel.
 * @param {() => Promise<object>} open - returns a live SFTP surface.
 * @param {string} localPath
 * @param {string} remotePath
 * @param {number} size - local size in bytes.
 */
export async function putWithRetry(open, localPath, remotePath, size) {
  let failure
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await (await open()).fastPut(localPath, remotePath)
    } catch (error) {
      failure = error
      if (!TRANSPORT_LOST.test(String(error?.message || error))) throw error
    }
  }
  const landed = await open().then((sftp) => sftp.stat(remotePath)).then((st) => st?.size, () => undefined)
  const have = Number.isFinite(landed) ? `it holds ${landed} of ${size} bytes` : `its size could not be read (expected ${size} bytes)`
  throw new Error(`rw_upload: failed twice (${failure.message}). The remote file is incomplete: ${remotePath}, ${have}. `
    + 'Do not use it. Check the link with rw_info, then upload again; compress or split a large file on a slow link.')
}
