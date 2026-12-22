// Guardrail for DSH-dispatched shell tool calls: an agent must not reach a
// machine by running ssh/scp/sftp/rsync with host-key checking switched off.
// Enforced through the `tools/pre-execute` waterfall, so it covers only calls
// that go through DSH's tool registry (the `bash` tool here). It does NOT see
// Claude Code's own native Bash tool, which never enters DSH's pipeline.

/** Tool names whose `command` argument is a shell command line. */
export const SHELL_TOOL_NAMES = new Set(['bash', 'pwsh'])

/** An ssh-family client invoked as a word in the command line. */
const SSH_CLIENT_RE = /(^|[\s;&|(`])(ssh|scp|sftp|rsync|sshfs)(\s|$)/

/** Host-key checking switched off, in either option spelling. */
const HOST_KEY_OFF_RE = /StrictHostKeyChecking\s*=?\s*(no|off)\b/i
const KNOWN_HOSTS_NULL_RE = /UserKnownHostsFile\s*=?\s*\/dev\/null/i

/** True when a shell command line runs an ssh-family client with host-key checks off. */
export function isHostKeyBypass(command) {
  if (typeof command !== 'string' || command === '') return false
  if (!SSH_CLIENT_RE.test(command)) return false
  return HOST_KEY_OFF_RE.test(command) || KNOWN_HOSTS_NULL_RE.test(command)
}

/**
 * tools/pre-execute decision: a deny for a bypassing shell call, else null
 * (the caller then delegates to next()). Never throws.
 *
 * @param {{name?: string, arguments?: unknown}|undefined} exec
 * @returns {{kind: 'deny', reason: string}|null}
 */
export function hostKeyBypassDecision(exec) {
  if (!exec || !SHELL_TOOL_NAMES.has(String(exec.name || ''))) return null
  const args = exec.arguments
  const command = args && typeof args === 'object' ? args.command : undefined
  if (!isHostKeyBypass(command)) return null
  return {
    kind: 'deny',
    reason: 'Blocked: ssh/scp/sftp/rsync must keep host-key checking on. Do not use StrictHostKeyChecking=no/off or UserKnownHostsFile=/dev/null. '
      + 'To reach a machine, use rw_connect (it applies the machine hostKeyMode). If rw_connect reports a Tailscale check, show the link once and ask the user to approve it; do not retry in a loop.',
  }
}
