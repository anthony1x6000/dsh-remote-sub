[Back to overview](../README.en.md) · [中文说明](./reference.zh.md)

# dsh-remote detailed reference

Tools, configuration, troubleshooting and contributor credits are retained here. Start with the [overview](../README.en.md) for everyday use.

[Tools and features](#features) · [Configuration](#configuration) · [Troubleshooting](#faq--troubleshooting) · [Compatibility](#dsh-version-compatibility)

**English** · [中文](https://github.com/flymysql/dsh-remote/blob/main/README.md)

---

# dsh-remote

[![npm version](https://img.shields.io/npm/v/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dw/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dm/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![license](https://img.shields.io/github/license/flymysql/dsh-remote)](https://github.com/flymysql/dsh-remote/blob/main/LICENSE)
[![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-7a3ef3)](https://github.com/topics/dsh-plugin)

Maintained by [@flymysql](https://github.com/flymysql) · [Homepage](https://flymysql.github.io/dsh-remote/) · [Blog](https://gitpull.cn) · [Discussions](https://github.com/flymysql/dsh-remote/discussions) · [Issues](https://github.com/flymysql/dsh-remote/issues) · [中文说明](https://github.com/flymysql/dsh-remote/blob/main/README.md)

**Remote-work assistant for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH).**

Manage several SSH machines, pick a **remote workspace**, and let the agent use `rw_*` tools right there without leaving the harness — reading and writing remote files, searching, syncing mirrors, and running builds and commands over SSH. The plugin covers connections, credentials, folder selection, mirrors and host integrations; the web editor, search page, Git diff view and remote terminal workbench have been removed.

The harness Web UI intentionally binds `127.0.0.1` (the CLI rejects `--host 0.0.0.0` for safety). This plugin goes the other way: **you connect out** to the machines you maintain, pick a workspace, and work in it through the normal DSH workspace + agent fs flows — no changes to `dsh-workspace` or the harness core.

## 1.0 workspace experience

A remote session injects the plugin's `rw_*` tools into model context and lets native host file previews, workspace file listings, `file:line` links and session marks read content through the session-bound remote. Agent tool cards show actual exit codes, duration, build output, clickable compiler diagnostics and applied diffs for successful edits. The plugin no longer provides a web editor, file tree pane, search page, Git panel, browser download button or remote terminal.

The local mirror lives under `$DSH_HOME/remote-workspaces` and updates on demand through `rw_sync` / `rw_push`, or explicitly enabled autoPush; a completed sync describes that operation, not continuous equality. Local projects keep using the DSH host's own editor and terminal; the plugin only takes over remote mirror sessions.

The primary target is DSH Web 0.2.x; DSH 0.2.2 requires Node.js ≥24.9. Older hosts use the available fallback interfaces and the plugin does not host extensions.


---

## Screen previews

**Remote workspace picker** — choose a host and remote folder, then create or reuse the local mirror:

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-picker-browse.png" alt="Remote folder picker with fixed path and confirmation controls and a large directory list" width="720"/>

**Host settings** — on-demand connectivity checks and durations, with host configuration separate from workspace creation:

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-panel.png" alt="Remote host settings with on-demand connection checks and durations, managing host configuration without choosing a workspace folder" width="1000"/>

**SSH configuration editor** — read, edit and save SSH configuration in page, with external-change conflict protection:

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-ssh-editor.png" alt="In-app SSH configuration editor with read, save and external-change conflict protection" width="1000"/>

## Features

### Daily development workflow

- **23 model tools** (listed so they can be copied or searched): `rw_environment`, `rw_info`, `rw_connect`, `rw_machines`, `rw_pick_workspace`, `rw_list_dir`, `rw_stat`, `rw_read_file`, `rw_write_file`, `rw_edit`, `rw_append`, `rw_mkdir`, `rw_remove`, `rw_move`, `rw_exec`, `rw_search`, `rw_download`, `rw_upload`, `rw_sync`, `rw_push`, `rw_tailcat`, `rw_mount`, `rw_disconnect`.
- **Session-scoped remote context**: `rw_*` remote context is injected only when the session cwd sits inside a remote mirror. Local sessions are untouched and keep native host tools and editors. `localTools` controls which configuration tools local sessions see.
- **Search and reading**: `rw_search` searches remote names or contents over SSH with timeout, scan-count, ignored-directory and partial-result reporting. `rw_read_file` / `rw_list_dir` / `rw_stat` read the remote directly; native host file previews, workspace listings and `file:line` links also read through the session binding.
- **Agent changes and diagnostics**: successful `rw_write_file` / `rw_edit` / `rw_append` calls show an applied diff, added/deleted line counts and the path in tool cards; large files, binary files or missing baselines explain preview limits. Command cards show actual exit codes, duration, build output and clickable compiler diagnostics, which open the remote location in the host's native file preview. DSH 0.2.0-rc.2 PTC subcalls do not persist `presentationMeta`, so edit cards show requested replacement snippets without claiming a complete applied diff; 0.2.0 native calls and 0.2.1-rc.5 / 0.2.2-rc.1 native and PTC calls support the full display.
- **Mirrors and sync**: `rw_sync` pulls the remote tree into the local mirror under `$DSH_HOME/remote-workspaces`, and `rw_push` uploads it; files changed on both sides are reported as conflicts and never silently overwritten. `rw_download` / `rw_upload` move single files within `maxFileBytes`, and `autoPush` can write mirror edits back automatically. Long tasks accept `async: true`.
- **Tell local and remote Sessions apart in the sidebar** (`0.8.43+`) — a remote Session row carries a **green dot** and its hover card names `user@host:port` plus the remote path; opening it also shows a host chip in the conversation header (a local Session shows neither). A Session counts as remote only when its cwd sits inside a `$DSH_HOME/remote-workspaces/…` mirror, so a machine that is merely saved never labels a local Session.
- **Native host file previews** — native file previews, workspace listings and `file:line` / `#L` links read content from the session-bound remote without a prior mirror sync; `workspaceFilesRemote: false` falls back to the mirror. The plugin no longer ships its own file tree or editor UI.
- **Remote project skills need no prior sync** (issue #120) — `.dsh/skills` and `.agents/skills` on a remote workspace appear in the DSH skill catalog, including directory bundles and top-level Markdown files; full bodies load over SFTP on demand, and the remote candidate wins a same-named stale mirror copy. Resolve adjacent resources with `rw_list_dir` / `rw_read_file`. Writes, pushes and autoPush invalidate the catalog immediately; background/external edits are covered by a five-minute **invalidate-only** timer that performs no SFTP traffic of its own. Ordinary local Sessions keep the host's original skill discovery.
- **Remote instruction injection** — workspace scans and `rw_*` file touches inject remote `AGENTS.md` / `CLAUDE.md` (including nested directories) per session, with content deduplication and a size budget; offline machines degrade silently without blocking tools.
- **Audit log** — preview recent entries in settings, or use 「打开日志文件」/「在文件夹中显示」 to open the log with a local program; the log lives on the DSH host.
- **Cross-platform remotes** — all file access is SFTP-protocol-level (no POSIX shell), so Linux/macOS/Windows remotes all work.
- **Windows remotes** — the platform is auto-detected and commands go through `bash -s` over stdin, so quoting and backslash escaping are never an issue (`config.shell` can pin a path or `native` disables wrapping); `C:\Users\dev` and `/c/Users/dev` are both accepted.
- **Async long tasks** — `rw_sync`/`rw_push` with `async: true` return a `taskId` with progress/result/cancel.
- **Data lives under the harness home** — machines and mirrors follow `$DSH_HOME`; pre-0.6 data migrates automatically on first run.
- **SSH transport and credentials** — the `native` backend uses built-in ssh2; the `openssh` backend drives the local `ssh` for GSSAPI/Kerberos, `ProxyCommand` and similar system configuration. Jump hosts chain across multiple hops, `hostKeyMode` controls host-key checks, and passwords stay in the local encrypted store with `credentialFallback` refusing plaintext downgrade on failure.
- **tailcat transport** — setting `tailcatAddress` dials through the `tailcat` CLI as a `ProxyCommand`, leaving SSH/SFTP and authentication unchanged. With `tailcatSession` on, a session's first remote call starts a `RuntimeMaxSec`-bounded tailcat server over the normal SSH path (24h by default), reads its generated address and dials it with isolated arguments; the tunnel persists across turns and idle periods, can be inspected or extended for up to ten years with `rw_tailcat(action="status"|"renew", seconds=...)`, and warns holders about an hour before expiry to ask about renewal; only an explicit `rw_disconnect` by the last holder or plugin shutdown stops it. The address stays in memory only, and a static `tailcatAddress` takes precedence. `rw_mount` provides one-way directory mounting over tailcat + sshfs: `action="mount"` shares a local orchestrator directory into a remote machine directory (`readOnly: true` for read-only), `action="unmount"` detaches it, and `action="status"`/`action="list"` inspect it; the reverse mount (remote → local) is not allowed — use the dedicated remote tools for remote files.
- **No `dsh-workspace` core changes** — everything ships as a normal plugin.

## 1.0.1 upgrade fixes

Stale settings styles are replaced during a client upgrade. The in-app SSH configuration editor supports saving, shortcuts and external-change conflict protection. Native previews in remote sessions read remote content through the session binding. DSH 0.2.1-rc.5 through 0.3.0-rc.3 are explicitly supported.

Automatic mode starts checking immediately when enabled, checks every 30 minutes by default, retries failures and displays progress/errors in Preferences. An already installed disk update also triggers a loader reload. After a CLI installation, restart DSH Web and refresh the browser if the running process still serves the previous version.

## Install

### DSH version compatibility

The plugin supports the 0.1 and 0.2 versions listed below plus `0.3.0-rc.1`, `0.3.0-rc.2` and `0.3.0-rc.3`. DSH checks compatibility before loading a bundle. When the versions are incompatible, it skips the entire bundle, including the settings panel and `rw_*` tools. The log shows a message like this.

```
dsh: skipping profile bundle "dsh-remote": Error: Plugin dsh-remote@… is incompatible …
```

A caret on `0.x` is locked to that minor line (`^0.1.x` cannot admit `0.2.x`, and vice versa), so since **0.8.29** the ranges are cross-line intervals. The current legacy cap is `<0.2.3-0`, with exact exceptions for the verified `0.2.3-alpha.4`, `0.3.0-rc.1`, `0.3.0-rc.2` and `0.3.0-rc.3`. These loaders prefer top-level `engines.dsh`, while normal npm peer resolution uses default semver rules; both are covered. **If you are below 0.8.29, upgrade the plugin before you upgrade DSH.**

### Official SSH Environment coexistence

Execution remains on the existing `rw_*` / dsh-remote path by default; workspaces are not migrated automatically. To opt in:

1. Enable the official exec-host client bundle in the same Web profile (`@deepseek-ai/dsh-client-ui-exec-host` on 0.3.0-rc.1, 0.3.0-rc.2 and 0.3.0-rc.3, `@deepseek-ai/dsh-client-ui-environment` on 0.2.3-alpha.4) so the concrete `Host` alias used by your workspace is registered as an exec host. Using official exec-host independently in a plain local workspace does not require this plugin.
2. Create the dsh-remote mirror through **that same alias**, open a session in it, then click **Use official SSH** in the session header or call `rw_environment(action="official")`. The plugin validates the alias, official handle and canonical directory before recording through `ctx.toolExecHosts.set()` (falling back to `ctx.toolEnvironments` on older lines). Literal connections, mismatched directories, Windows and other connection types keep the existing path.
3. Use built-in `read` / `write` / `edit` / `grep` / `glob` / `bash` for source, builds and runs. Legacy `rw_*` entries are hidden from native schemas, the PTC SDK and dispatch, leaving only the independent `rw_environment` status/switch entry so plugin SSH cannot bypass official permissions. The header identifies the active backend; **Return to dsh-remote** switches back explicitly.

Only Agent tool execution changes; native host file previews, workspace listings and file links still read the remote through the session binding. The remote needs a POSIX shell, supported Node (`^24.22.3 || >=26.13.1`) and a trusted or pinned host key. Restricted shell commands also need an official sandbox runner (normally bubblewrap on Linux); if it is missing, the official error is preserved rather than falling back to plugin SSH. Verification covers the three host versions listed above with matching SSH config aliases.

### Official Desktop compatibility (experimental)

A compatibility path for the [official DeepSeek Harness Desktop](https://github.com/deepseek-ai/deepseek-harness), tested against the `0.1.5-rc.2` Host transport; it does not replace the harness core or require a listening Web server:

- SSH settings and the directory picker use `/api/dsh-remote/*` over the Desktop's `dsh-app:` carrier (registered on `ctx.connection.fetch`).
- The plugin no longer registers its own right sidebar or file tabs; native host previews and session-bound reads cover remote content.

Verified: host startup, IPC requests, real SSH read-only connect/list/read, and multi-machine routing with `sessionId`. Full interaction and non-macOS hosts remain experimental on Desktop. The Desktop installer may need an explicit policy for the optional `ssh2` / `cpu-features` build scripts.

### Published Web bundle

```bash
dsh plugin add dsh-remote
```

The plugin installs and mounts only itself; it no longer bundles a file tree, editor or terminal workbench. Native DSH Web file previews and workspace listings can read remote content through the session binding; [dsh-better-sidebar](https://www.npmjs.com/package/dsh-better-sidebar) is no longer required.

> **Upgrading from 0.7.2–0.8.17:** the embedded sidebar goes away; any old profile override for `id: dsh-remote-sidebar` can be removed.

(or `npm install dsh-remote` + add `- id: dsh-remote / name: dsh-remote` in `cordis.patch.yml`).

## Quick start

1. **Configure hosts** — Settings → Remote workspaces lists SSH config entries and saved hosts. Opening the page, refreshing the list and registry polling only read local configuration and never log in over SSH. To check a host, click **Test connection** on its row: each click runs one connection test for that host and shows its duration. Checks do not select a host, open a folder or change any workspace. Add Host blocks with **Edit SSH config**, then **Refresh**. Saved hosts provide credential and connection editing through their actions menu.
2. **Create a remote workspace** — use the sidebar Add workspace flow, choose a host and remote folder, or reopen a recent project. Confirmation creates or reuses the local mirror and opens it through the host. Each workspace binds its own host, so multiple remote hosts work in parallel; settings have no global active-host selector. Local projects keep using the host's native flow, editor and terminal.
3. **Work with the agent** — treat it like any workspace: `rw_read_file` / `rw_write_file` / `rw_edit` / `rw_exec` / `rw_search` / `rw_sync` / `rw_push` (full list above).

> **Remote context is session-scoped:** the "Remote workspace" system-prompt section appears only when the current session's workspace is a remote mirror; local sessions are unaffected and the model will not call `rw_*` on its own.

## CLI defaults (optional)

Provide a default machine in `cordis.patch.yml`:

```yaml
# Example only — use values for your own machine.
- id: dsh-remote
  name: dsh-remote
  config:
    host: 203.0.113.10   # or your real host / hostname
    port: 22
    username: dev
    privateKeyPath: ~/.ssh/id_rsa
    # or password: '…'
    workspace: ~/project
```

If `host` is empty the plugin starts disconnected and you configure machines in the UI.

## CLI quick reference

Installing and driving DSH may live in different shells, so both the `dsh` binary and the `npx` form are shown. Always tell DSH **which profile** to use with `--profile <name>` (usually `web`).

```bash
# install the bundle into a profile (npm is pulled by pnpm; recommended)
dsh plugin --profile web add dsh-remote
# same but when `dsh` is not on PATH (e.g. Windows PowerShell inside a repo)
npx --yes @deepseek-ai/dsh plugin --profile web add dsh-remote

# confirm it is installed wire
dsh plugin --profile web list
npx --yes @deepseek-ai/dsh plugin --profile web list

# start the web surface (reload profile; the plugin activates on boot)
dsh --profile web
npx --yes @deepseek-ai/dsh --profile web   # http://127.0.0.1:3080

# use a local checkout instead of the npm version (dev iteration)
npx --yes @deepseek-ai/dsh plugin --profile web add /path/to/dsh-remote
npx --yes @deepseek-ai/dsh plugin --profile web remove dsh-remote   # back to release
```

After a successful start, `Settings → 远程工作区` appears and the "Add workspace" flow offers the remote project picker (screenshots above).

## Development (sandbox, not product)

Iterate in the sandbox — hand-editing a product profile is reverted by the plugin manager on reinstall:

```bash
scripts/dev-run.sh --restart   # start / restart the isolated sandbox
scripts/dev-run.sh --stop      # stop it
scripts/dev-run.sh --status    # is it running?
```

- The sandbox runs its own DSH instance (`dev-harness/harness`), serving on `http://127.0.0.1:50599`.
- **Host-half** (`lib/index.js`) changes need `--restart`; **client-half** (`lib/client.js`) changes need only a page refresh.
- The script hardlink-copies `lib/` into the sandbox rather than symlinking — a symlink breaks `@deepseek-ai/*` resolution.
- Before committing: `node check.mjs` (framework-constraint gate) and `npm test`; `scripts/boot-smoke.sh` proves the plugin still starts.
- Full rules live in `scripts/dev-standards.md`.

Deploying to a product profile is a separate, explicit action (`./sync.sh`) for releases only.

## Configuration

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `host` | string | `''` | default SSH host (else start disconnected) |
| `port` | int | `22` | default SSH port |
| `username` | string | `''` | default SSH user |
| `password` | string | `''` | default SSH password (non-empty overrides key) |
| `privateKeyPath` | string | `''` | private key path (used only when explicitly provided) |
| `passphrase` | string | `''` | passphrase for an encrypted private key |
| `workspace` | string | `''` | default remote workspace path |
| `shell` | string | `''` | remote command terminal strategy: `''`=auto-detect (Git Bash on Windows remotes), `'git-bash'`=prefer Git Bash, `'native'`=never wrap, anything else=explicit bash.exe path (e.g. `C:\Program Files\Git\bin\bash.exe`) |
| `commandTimeoutMs` | int | 20000 | per remote command timeout |
| `connectTimeoutMs` | int | 15000 | SSH connect timeout |
| `maxOutputChars` | int | 200000 | cap on captured stdout/stderr per remote command |
| `maxFileBytes` | int | 52428800 | skip mirroring/reading files larger than this (0 = no cap) |
| `hostKeyMode` | string | `accept-new` | host-key policy: `accept-new` (TOFU), `verify` (reject unknown hosts), `off` (skip) |
| `useAgent` | bool | `false` | authenticate via the OpenSSH agent (`SSH_AUTH_SOCK`) |
| `keyboardInteractive` | bool | `false` | allow keyboard-interactive auth (OTP/MFA) with the configured password |
| `backend` | string | `native` | SSH transport backend (issue #51). `native` = the built-in ssh2 client (password / private key / agent / OTP); `openssh` = **drive the local `ssh` command**, which is the only way to reach hosts whose sole authentication method is GSSAPI/Kerberos (log in once with `kinit`), and which also honours `ProxyCommand`, `PKCS11Provider`, `Match` blocks and the rest of `~/.ssh/config`. **Settable per machine.** The cost is a fresh connection per command (slower than native); SFTP still reuses one session. The host name is handed to ssh **verbatim** (so `~/.ssh/config` stays the single source of truth) and host keys are checked by ssh against your own `known_hosts` |
| `sshBinary` | string | `''` | the `ssh` executable the `openssh` backend drives (empty = the `ssh` on PATH) |
| `tailcatAddress` | string | `''` | optional tailcat server address (or DNS name) exposing this host's SSH port; when set, the machine dials through the tailcat CLI on the `openssh` backend |
| `tailcatPort` | int | `22` | remote port served by the tailcat server |
| `tailcatBinary` | string | `''` | the `tailcat` executable (empty = the `tailcat` on PATH) |
| `tailcatKey` | string | `''` | tailcat client key name or private-key path passed as `--key` (empty = tailcat's client-default key) |
| `tailcatSession` | bool | `false` | session-scoped tailcat tunnel: the first remote call starts a `RuntimeMaxSec`-bounded tailcat server over the normal SSH path and dials it; the tunnel lasts 24 hours by default across turns/idle periods, is renewable via `rw_tailcat(action="renew")`, warns holders about an hour before expiry, and stops only on explicit `rw_disconnect` by the last holder or plugin shutdown. The generated address stays in memory only; a static `tailcatAddress` wins |
| `tailcatSessionRemoteBinary` | string | `''` | remote `tailcat` path for the session tunnel (empty = `$HOME/.local/bin/tailcat`) |
| `tailcatSessionMaxRuntimeSec` | int | `86400` | initial hard lifetime of the remote session unit (`RuntimeMaxSec`, 1-86400 seconds, default 24 hours; renewal up to 10 years) |
| `mountRemoteBinary` | string | `''` | remote `tailcat` path used by `rw_mount` (empty = `$HOME/.local/bin/tailcat`) |
| `mountRemoteKey` | string | `client-default` | remote tailcat client key name used by `rw_mount` to authenticate to the orchestrator's mount server (empty = `client-default`) |
| `tailcatSessionWarningLeadSec` | int | `3600` | seconds before session tunnel expiry when the renewal reminder is sent to holders (default 3600; clamped to half the lifetime for short tunnels) |
| `proxy` | object | — | jump host: `{ host, port?, username?, password?, privateKeyPath? }`; it means "reach the target host:port from the bastion", which is also what reaches a docker container's sshd on the bastion (see the issue #56 entry in the FAQ) |
| `autoPush` | bool | `false` | auto-push edited mirror files back to the remote (watcher, debounced) |
| `auditLog` | bool | `true` | append executed commands to `$DSH_HOME/remote-workspaces/audit.log` |
| `encoding` | string | `utf-8` | text encoding for remote file reads/writes (e.g. `gbk`) |
| `fileReference` | bool | `true` | remote `@` completion: in a remote session `@` lists the **remote** tree over SFTP (issue #39); off → only the local mirror |
| `fileReferenceMaxResults` | int | `20` | max `@` candidates rendered for one query |
| `fileReferenceMaxEntries` | int | `3000` | max entries retained in one remote workspace's `@` index |
| `fileReferenceExcludedDirectories` | string[] | `[.git, node_modules, dist, build, out, coverage, target, .next, .nuxt, .turbo, .venv, __pycache__, .pytest_cache, .mypy_cache, .gradle]` | directory basenames the remote `@` traversal skips |
| `fileReferenceTimeoutMs` | int | `4000` | wall-clock budget for one remote `@` index pass (on expiry the partial index answers rather than making the caret wait) |
| `searchTimeoutMs` | int | `60000` | Cooperative budget (ms) for `rw_search`: declared as the tool's `timeoutMs` for DSH's timeout policy and used as the search's own wall-clock cap; on expiry it returns partial results marked `TRUNCATED` (issue #44). |
| `searchMaxEntries` | int | `50000` | Max files `rw_search` scans before returning partial results. |
| `updateMode` | string | `auto` | self-update behaviour: `auto` checks npm on load, when enabled and every 30 minutes and applies a newer release; `manual` only checks when asked; `off` disables checks. **Default changed to `auto` in 0.8.27** — safe because 0.8.24 added the host-half hot swap |
| `updateCheckIntervalMs` | int | 1800000 (30 min) | how often `auto` mode checks npm (floor 60000) |
| `updateAutoReload` | bool | `true` | hot-swap the host half after an update lands; `false` defers it to the next process start and the panel reports `pendingReload` |
| `localTools` | string | `bootstrap` | which `rw_*` tools a LOCAL session (cwd outside every remote mirror) sees (issue #63): `bootstrap` keeps the configuration loop `rw_machines`/`rw_connect`/`rw_pick_workspace`, the renewal tool `rw_tailcat` and the mount tool `rw_mount` (the other 18 refuse a local session with "this session is LOCAL", so none of them is exposed by default); `none` hides all `rw_*` (remote setup happens via the settings page only); `all` restores the legacy full surface. REMOTE sessions (cwd inside a mirror) always see everything; an invalid value degrades to `bootstrap` |
| `remoteUserSkillDirs` | string[] | `['.dsh/skills', '.agents/skills']` | also discover user-level skills under the SSH login user's HOME (issue #349): relative entries stay confined to that HOME, absolute paths are explicit opt-in, and `[]` disables HOME-level discovery. An invalid HOME (including `/`) skips only this machine's user roots, never unrelated directories |
| `persistentPowerShell` | bool | `false` | keep one PowerShell runspace alive on Windows remotes (issue #352): cwd, environment variables and loaded modules persist across `rw_exec`, results use Base64 frames, and timeout/cancel/close reaps the worker. Requires remote `pwsh`; `false` keeps the existing Git Bash/native path |
| `remoteSandbox` | string | `inherit` | which sandbox semantics remote operations follow (0.8.54+): `inherit` reads the mode the local `ctx.sandboxPolicy` resolved (read-only refuses remote writes/commands, workspace-write fences remote writes to the workspace root, danger-full-access allows everything); `off` disables the fence (legacy behaviour); an explicit mode name is also accepted. **This is containment, not a security boundary** — deploy hard boundaries on the remote side |
| `credentialFallback` | string | `refuse` | what to do when the OS secure store refuses a password (0.8.54+): `refuse` saves no password (the machine is still saved, the UI reports why, and nothing is written to machines.json in plaintext); `plain` restores the legacy plaintext fallback (with a warning). Turning encryption off explicitly (`backend: plain`) is unaffected |
| `workspaceFilesRemote` | bool | `true` | serve host-native `workspaceFiles` requests (file previews, byte windows, workspace listings) from the session-bound remote instead of the local mirror (issue #194); `false` restores the host's mirror reads |

> The authoritative list is the `Config` schema in `lib/main.js`; this table mirrors it.

## FAQ / troubleshooting

Quick answers first — the long root-cause stories moved to [docs/troubleshooting.en.md](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/troubleshooting.en.md):

- **Does the native file preview show the local mirror?** — not by default: `workspaceFilesRemote` serves host requests from the session-bound remote; set it to `false` to fall back to the mirror. The plugin no longer provides its own file tree, editor, search page, Git panel or terminal.
- **Where can I inspect the Agent's remote changes?** — `rw_write_file` / `rw_edit` / `rw_append` tool cards show applied diffs and added/deleted line counts; command cards show exit codes, output and clickable compiler diagnostics. There is no separate end-of-turn summary page.
- **Host key changed** — `/remote forget-key` (or Settings → machine → trust again).
- **Authentication failed** — check username/password/key path; encrypted keys need the passphrase;
  OTP needs keyboard-interactive.
- **Unreachable intranet host** — fill the Jump host field (register the bastion itself first);
  multi-hop chains work (ProxyJump equivalent).
- **A container as a workspace** — yes; two recipes by whether the container exposes a port, see the manual.

The full troubleshooting handbook: **[docs/troubleshooting.en.md](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/troubleshooting.en.md)**
(including the "remote DSH UI won't connect" chapter).

## Safety

Giving the plugin a machine's credentials lets the agent run **shell commands as your user** on that host — only add machines you trust. Passwords live in a local file (or the OS keychain); treat them as sensitive. With `auditLog` on, every command is recorded.

## License

MIT

## Contributing & credits

See [SUPPORT.md](https://github.com/flymysql/dsh-remote/blob/main/SUPPORT.md) for help and reporting, and the [1.0 upgrade guide](https://github.com/flymysql/dsh-remote/blob/main/docs/migration-1.0.md) for migration details.


Contributions are welcome — see [CONTRIBUTING.md](https://github.com/flymysql/dsh-remote/blob/main/CONTRIBUTING.md). Questions, setups and "is this supported?" go to [Discussions](https://github.com/flymysql/dsh-remote/discussions); reproducible bugs go to [Issues](https://github.com/flymysql/dsh-remote/issues).


Thanks to everyone who makes this project better (avatars link to profiles; bots excluded):

<p align="left">
  <a href="https://github.com/flymysql"><img src="https://avatars.githubusercontent.com/u/37113068?s=80&v=4" width="40" height="40" alt="@flymysql" title="@flymysql" /></a>
  <a href="https://github.com/Luca4Don3"><img src="https://avatars.githubusercontent.com/u/105400920?s=80&v=4" width="40" height="40" alt="@Luca4Don3" title="@Luca4Don3" /></a>
  <a href="https://github.com/baiseraku"><img src="https://avatars.githubusercontent.com/u/139727690?s=80&v=4" width="40" height="40" alt="@baiseraku" title="@baiseraku" /></a>
  <a href="https://github.com/glzhangzhi"><img src="https://avatars.githubusercontent.com/u/36995275?s=80&v=4" width="40" height="40" alt="@glzhangzhi" title="@glzhangzhi" /></a>
  <a href="https://github.com/hjwsm1989"><img src="https://avatars.githubusercontent.com/u/1067541?s=80&v=4" width="40" height="40" alt="@hjwsm1989" title="@hjwsm1989" /></a>
  <a href="https://github.com/airforce81192"><img src="https://avatars.githubusercontent.com/u/129962763?s=80&v=4" width="40" height="40" alt="@airforce81192" title="@airforce81192" /></a>
  <a href="https://github.com/j10ha0"><img src="https://avatars.githubusercontent.com/u/72346906?s=80&v=4" width="40" height="40" alt="@j10ha0" title="@j10ha0" /></a>
  <a href="https://github.com/FoolishWiser"><img src="https://avatars.githubusercontent.com/u/104308087?s=80&v=4" width="40" height="40" alt="@FoolishWiser" title="@FoolishWiser" /></a>
  <a href="https://github.com/kakaa-nju"><img src="https://avatars.githubusercontent.com/u/79886619?s=80&v=4" width="40" height="40" alt="@kakaa-nju" title="@kakaa-nju" /></a>
  <a href="https://github.com/4FMTWRV"><img src="https://avatars.githubusercontent.com/u/190457700?s=80&v=4" width="40" height="40" alt="@4FMTWRV" title="@4FMTWRV" /></a>
  <a href="https://github.com/dahaipeng"><img src="https://avatars.githubusercontent.com/u/25660610?s=80&v=4" width="40" height="40" alt="@dahaipeng" title="@dahaipeng" /></a>
  <a href="https://github.com/davidlin2k"><img src="https://avatars.githubusercontent.com/u/17074619?s=80&v=4" width="40" height="40" alt="@davidlin2k" title="@davidlin2k" /></a>
  <a href="https://github.com/FlintyLemming"><img src="https://avatars.githubusercontent.com/u/19165511?s=80&v=4" width="40" height="40" alt="@FlintyLemming" title="@FlintyLemming" /></a>
  <a href="https://github.com/GDWhisper"><img src="https://avatars.githubusercontent.com/u/129148123?s=80&v=4" width="40" height="40" alt="@GDWhisper" title="@GDWhisper" /></a>
  <a href="https://github.com/YiHui-Liu"><img src="https://avatars.githubusercontent.com/u/30190271?s=80&v=4" width="40" height="40" alt="@YiHui-Liu" title="@YiHui-Liu" /></a>
  <a href="https://github.com/Minggle"><img src="https://avatars.githubusercontent.com/u/35053182?s=80&v=4" width="40" height="40" alt="@Minggle" title="@Minggle" /></a>
  <a href="https://github.com/nekomona"><img src="https://avatars.githubusercontent.com/u/25474483?s=80&v=4" width="40" height="40" alt="@nekomona" title="@nekomona" /></a>
  <a href="https://github.com/shis23"><img src="https://avatars.githubusercontent.com/u/189869650?s=80&v=4" width="40" height="40" alt="@shis23" title="@shis23" /></a>
  <a href="https://github.com/xgdgsc"><img src="https://avatars.githubusercontent.com/u/1189869?s=80&v=4" width="40" height="40" alt="@xgdgsc" title="@xgdgsc" /></a>
  <a href="https://github.com/vantis-zh"><img src="https://avatars.githubusercontent.com/u/6478721?s=80&v=4" width="40" height="40" alt="@vantis-zh" title="@vantis-zh" /></a>
</p>

Recent highlight contributions (there is always room on this list):

| Contributor | What they did |
| --- | --- |
| [@Luca4Don3](https://github.com/Luca4Don3) | three batches of 30+ robustness fixes: mirror identity, sync cancellation and caps, path safety, download lifecycle, search/update/web-attach/registry/ssh-config/exec ([#280](https://github.com/flymysql/dsh-remote/pull/280), [#281](https://github.com/flymysql/dsh-remote/pull/281), [#316](https://github.com/flymysql/dsh-remote/pull/316)) |
| [@baiseraku](https://github.com/baiseraku) | the whole dsh-tui adaptation layer ([#92](https://github.com/flymysql/dsh-remote/pull/92)) + the status-bar fix ([#98](https://github.com/flymysql/dsh-remote/pull/98)) |
| [@hjwsm1989](https://github.com/hjwsm1989) | both remote-.md renderer fixes: the memo guard ([#102](https://github.com/flymysql/dsh-remote/pull/102)) and the labels contract ([#107](https://github.com/flymysql/dsh-remote/pull/107)) |
| [@shis23](https://github.com/shis23) | rw_sync path-mapping fix + SFTP timeout resilience ([#105](https://github.com/flymysql/dsh-remote/pull/105)) |
| [@davidlin2k](https://github.com/davidlin2k) | dialing credential-less machines through the user's own ssh ([#100](https://github.com/flymysql/dsh-remote/pull/100)) |
| [@xgdgsc](https://github.com/xgdgsc) | hosts reachable only via a ~/.ssh/config ProxyCommand now dial through the system OpenSSH backend ([#370](https://github.com/flymysql/dsh-remote/pull/370)) |
| [@airforce81192](https://github.com/airforce81192) | the terminal falls back to interactive password input instead of hanging when the credential bridge fails ([#381](https://github.com/flymysql/dsh-remote/pull/381)) |
| [@vantis-zh](https://github.com/vantis-zh) | a remote browser gets the in-app directory browser instead of an OS dialog on the host's screen ([#385](https://github.com/flymysql/dsh-remote/pull/385), issue #384) |
| [@GDWhisper](https://github.com/GDWhisper) | the per-keystroke completion reconnect fix ([#42](https://github.com/flymysql/dsh-remote/pull/42), issue #41) |
| [@glzhangzhi](https://github.com/glzhangzhi) | the per-session SSH pool isolation behind issue #25 |

The older hand-kept roll of merged PRs (with their numbers):


[@dahaipeng](https://github.com/dahaipeng) (#31) ·
[@YiHui-Liu](https://github.com/YiHui-Liu) (#28) ·
[@nekomona](https://github.com/nekomona) (#24) ·
[FoolishWiser](https://github.com/FoolishWiser) (#17) ·
[@jace1cch](https://github.com/jace1cch) (#16) ·
[@Minggle](https://github.com/Minggle) (#10) ·
[4FMTWRV](https://github.com/4FMTWRV) (#6) ·
[glzhangzhi](https://github.com/glzhangzhi) (per-session SSH pool fix)

> The wall updates with releases; a well-written issue report, a repro, or a root-cause lead
> is worth as much as a patch — about half of this repo's fixes started as a clear issue.

## Changelog

See [CHANGELOG.md](https://github.com/flymysql/dsh-remote/blob/main/CHANGELOG.md).
