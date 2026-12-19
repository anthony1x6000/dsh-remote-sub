# Troubleshooting (dsh-remote)

Quick answers for the current plugin: SSH hosts, credentials, remote workspaces, mirrors and Agent tools. For the one-line reference FAQ see [docs/reference.en.md](reference.en.md#faq--troubleshooting).

## Remote workspace and native host features

**Native file previews show local mirror content** — set `workspaceFilesRemote: false`? With the default `true`, host-native `workspaceFiles` requests (previews, byte windows, workspace listings) read through the session's remote binding. Set `false` only to restore the host's local mirror reads.

**The plugin's file tree, editor, search page, Git panel or terminal is missing** — those workbench features were removed. Use Agent tools (`rw_*`), the host's native file previews, or your own SSH client. Local projects keep using the host's native tools.

**`@` completion lists remote files but built-in file tools cannot read them** — the host's built-in read/write tools operate on the local filesystem (the mirror for a remote session), and Agent writes to that path are refused for remote sessions. Use `rw_read_file`, `rw_write_file`, `rw_edit`, `rw_exec`, or `rw_download` / `rw_upload` for remote content.

**A remote file link or Markdown preview opens the wrong side** — the SFTP file-path handler takes over only when the session cwd is provably inside a registered remote mirror, so local sessions keep native previews. Native workspace listings and previews read the remote origin under `workspaceFilesRemote`. If a link still fails, confirm the session cwd belongs to that mirror and use `rw_stat` / `rw_read_file` to check the path.

**Agent cannot see the remote `AGENTS.md` / `CLAUDE.md`** — remote instruction injection is session-scoped and updates on workspace selection and `rw_*` file access. Offline machines degrade silently; reconnect and retry. The files are read directly from the remote, not only from the local mirror.

**Remote project skills do not appear** — `.dsh/skills`, `.agents/skills` and the configured user-level skill directories under the login user's HOME are discovered from the remote; writes, pushes and autoPush invalidate the cache immediately, external edits are picked up by the invalidate-only refresh. Check `remoteUserSkillDirs` and the remote login user's HOME.

## SSH and authentication

**Host key changed** — verify the new fingerprint on the remote host, then trust it again (or run `/remote forget-key` per the reference). `hostKeyMode: 'verify'` rejects unknown hosts; `accept-new` trusts first use.

**"Authentication failed"** — check username, password and private-key path; fill the passphrase for an encrypted key; enable `keyboardInteractive` when the host requires OTP/MFA. A saved password is never echoed back to the form, so an empty password box with a saved placeholder keeps the stored value.

**The host only allows GSSAPI/Kerberos** — in Settings → Remote workspaces set the machine backend to `openssh` and use the concrete `~/.ssh/config` alias with `useSshConfig`; local `ssh` performs the login after `kinit` and honours `ProxyCommand`, `PKCS11Provider`, `Match` and the rest of your SSH configuration. Command-line equivalent: `rw_connect(host="<alias>", useSshConfig=true, backend="openssh")`.

**`~/.ssh/config` does not take effect** — dsh-remote treats SSH config as the source for connection fields. Save the host to write its managed block (`# dsh-remote: managed`) or edit `~/.ssh/config` and refresh; hand-written Host blocks are never overwritten. A bare `Host *` is a fallback, not a named host.

**Unreachable intranet host / multi-level bastion** — configure a jump host (`proxy`) or use `openssh` with SSH config `ProxyJump`; multi-hop chains up to 8 hops are supported. Credentials do not inherit across hops, so each hop may set its own key or agent.

**A docker container as the workspace** — no container-specific code is needed. If the container publishes an sshd port, connect to `127.0.0.1:<port>` through the bastion as a jump host. Otherwise, use an OpenSSH `ProxyCommand` in `~/.ssh/config` (for example `docker exec -i <container> ...`) with the `openssh` backend. On Windows, keep `ProxyCommand` as a simple command because Windows OpenSSH does not shell-expand it, or point the SSH binary at Git Bash's `ssh.exe`.

**Tailscale SSH `check` mode** — when `ssh` asks for an additional check, `rw_connect` and SSH tools return the exact `https://login.tailscale.com/a/...` approval link instead of timing out. Open the link, approve it, and retry; remote agents relay the link to you.

**tailcat dialing fails** — verify `tailcatAddress` (and optional key/binary), that `tailcat serve <ssh-port>` is running remotely, and that the address is kept secret. The machine automatically uses the `openssh` backend with tailcat as `ProxyCommand`; pin the tailcat CLI version.

## Credentials and settings

**Passwords in plaintext?** — by default `credentialFallback: 'refuse'` saves no password when the OS secure store fails, keeps the machine, and reports the failure instead of downgrading to plaintext. Set `'plain'` for the legacy fallback (with a warning). Turning encryption off explicitly is separate.

**"No credentials" after filling the form** — when encryption is enabled and the secure store is unavailable, the password was not persisted. Fix the store and save again, or click **Test connection** with the current form values.

**Which password does Test connection use?** — the current form values, falling back to saved password/key/passphrase for that machine. Opening settings or refreshing the host list only reads local configuration and never logs in; each click probes only that host and shows the duration.

**"SSH agent unavailable"** — the machine has `useAgent` enabled but the DSH host process has no agent socket (`SSH_AUTH_SOCK`). Start an agent and launch DSH with it, or save a password/private key instead.

**Host settings open slowly or show stale status** — opening the page does not connect. Leave the page to cancel an in-flight check; saved machines bind their own workspaces, so there is no global active host.

## Sandbox and safety

**Remote operations and the local sandbox** — `remoteSandbox` defaults to `inherit`, applying the local resolved sandbox mode at the tool boundary: `read-only` refuses remote writes and commands, `workspace-write` fences remote writes to the workspace root, `danger-full-access` allows all. Denials use the official `FS_SANDBOX_DENIED` shape so escalation prompts still work. This is **containment, not a security boundary**: paths are compared lexically, symlinks/TOCTOU on the remote can escape, and a shell runs with the login user's privileges. Set `remoteSandbox: 'off'` only if you accept that. Deploy hard boundaries on the remote side.

**Audit log** — with `auditLog: true`, commands and file operations append to `$DSH_HOME/remote-workspaces/audit.log` on the DSH host. Preview it in settings or open it with a local program; a browser cannot open the host file directly.

## Mirrors and sync

**A directory is missing from the mirror** — default ignore rules skip `.git`, `node_modules` and similar; edit `$DSH_HOME/remote-workspaces/.dsh-remote-ignore` (gitignore syntax) and re-run `rw_sync`.

**`rw_sync` / `rw_push` reports conflicts** — a file changed on both sides is skipped and listed, never silently overwritten. Resolve it manually and retry, or pass `force=true`. Sync completed means that operation finished, not that both sides stay equal afterwards.

**A file is too large or skipped** — `maxFileBytes` caps reads, writes and sync (0 disables the cap). Use `rw_download` / `rw_upload` for individual files within the cap; `rw_sync` also has file-count/depth limits and reports `TRUNCATED`.

**Windows remotes** — commands auto-detect Git Bash; `config.shell` can pin a path or `native`. `persistentPowerShell: true` keeps one PowerShell runspace across `rw_exec` calls when `pwsh` is available. Read GBK files with `encoding: 'gbk'`. All file operations travel over SFTP.

## Updates and lifecycle

**The plugin vanished after a DSH upgrade** — DSH's compatibility gate skipped the bundle; upgrade the plugin to a release that covers the installed DSH version (see DSH version compatibility in the reference). If an automatic update is still pending, check Settings → Remote workspaces → Preferences for the progress, failure reason and retry action.

**After a CLI update the old server is still running** — restart DSH Web and refresh the browser so the host and client halves switch together. Settings reports when the running service version differs from the installed one.

**A tool call fails after disconnect** — call `rw_disconnect` to release that session's pool, reconnect with `rw_connect`, and check `rw_stat` before retrying. Other machines' sessions keep their own connections.
