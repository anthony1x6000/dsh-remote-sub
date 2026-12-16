// Tailscale SSH "check mode" is an EXPECTED authentication step.
//
// On a tailnet host whose SSH ACL uses `check`, the Tailscale SSH server writes
// "# Tailscale SSH requires an additional check." and an approval link
// (https://login.tailscale.com/a/...) to stderr, then keeps the connection
// open until the user approves it in a browser. Treating that wait as an
// ordinary transport timeout hides the one thing the user can act on: the
// link. Detect it early, fail fast, and always surface the exact URL.

export const TAILSCALE_CHECK_BANNER = 'Tailscale SSH requires an additional check'
const CHECK_RE = /Tailscale SSH requires an additional check/i
const URL_RE = /https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9._~-]+/

/** @returns {string} the approval URL from ssh stderr, or '' when absent. */
export function tailscaleCheckUrl(text) {
  const m = String(text || '').match(URL_RE)
  return m ? m[0] : ''
}

/** True once the captured output looks like a Tailscale SSH check response. */
export function isTailscaleCheckText(text) {
  const s = String(text || '')
  return CHECK_RE.test(s) || URL_RE.test(s)
}

/**
 * One actionable sentence for logs, errors and connect-failure text.
 * @param {string} text - raw ssh stderr (or an error carrying it).
 * @param {{host?: string}} [opts]
 */
export function tailscaleCheckDetail(text, { host = '' } = {}) {
  const where = host ? ` (${host})` : ''
  const head = `${TAILSCALE_CHECK_BANNER}${where} — expected on tailnet hosts`
  const url = tailscaleCheckUrl(text)
  if (url) return `${head}. Open ${url} to approve it, then retry.`
  return `${head}, but ssh printed no approval link; run \`ssh ${host || '<host>'}\` in a terminal to get the link, then retry.`
}
