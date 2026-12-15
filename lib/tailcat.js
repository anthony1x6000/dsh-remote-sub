// dsh-remote — optional tailcat transport for SSH.
//
// A tailcat server exposes an SSH port through Tailscale's data plane without
// the Tailscale control plane. The plugin does not bundle the Go binary: when a
// machine names a tailcat address, the system-OpenSSH backend runs
//
//   tailcat --key=<key> <address> <port>
//
// as an OpenSSH ProxyCommand. That keeps the user's SSH host name, host-key
// policy and authentication intact while tailcat carries the wire bytes.
//
// tailcat has no CLI/API stability promise, so every invocation is isolated
// here behind one command builder that unit tests can pin.

import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { quotePosix } = require_('./posix-shell.cjs')

/** The tailcat fields of a machine record / live pool config, normalized. */
export function tailcatFields(source = {}) {
  const port = Number(source && source.tailcatPort)
  return {
    tailcatAddress: String((source && source.tailcatAddress) || '').trim(),
    tailcatPort: Number.isInteger(port) && port > 0 && port <= 65535 ? port : 22,
    tailcatBinary: String((source && source.tailcatBinary) || '').trim(),
    tailcatKey: String((source && source.tailcatKey) || '').trim(),
  }
}

/** True when this machine asks ssh to dial through tailcat. */
export function hasTailcat(source) {
  return tailcatFields(source).tailcatAddress !== ''
}

/**
 * The OpenSSH `ProxyCommand` value for a tailcat machine, or '' when the
 * machine does not use tailcat.
 *
 * Flags precede the positional address because tailcat parses `--key` as a
 * client-mode flag. Every token is shell-quoted: ssh hands ProxyCommand to the
 * user's shell, and binary/key paths may contain spaces.
 */
export function tailcatProxyCommand(source) {
  const fields = tailcatFields(source)
  if (!fields.tailcatAddress) return ''
  const binary = fields.tailcatBinary || 'tailcat'
  const argv = [binary]
  if (fields.tailcatKey) argv.push(`--key=${fields.tailcatKey}`)
  argv.push(fields.tailcatAddress, String(fields.tailcatPort))
  return argv.map(quotePosix).join(' ')
}
