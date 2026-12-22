**English** · [中文](https://github.com/flymysql/dsh-remote/blob/main/README.md)

# dsh-remote

[![npm version](https://img.shields.io/npm/v/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dw/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dm/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![license](https://img.shields.io/github/license/flymysql/dsh-remote)](https://github.com/flymysql/dsh-remote/blob/main/LICENSE)
[![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-7a3ef3)](https://github.com/topics/dsh-plugin)

Maintained by [@flymysql](https://github.com/flymysql) · [Homepage](https://flymysql.github.io/dsh-remote/) · [Blog](https://gitpull.cn) · [Discussions](https://github.com/flymysql/dsh-remote/discussions) · [Issues](https://github.com/flymysql/dsh-remote/issues) · [中文说明](https://github.com/flymysql/dsh-remote/blob/main/README.md)

![Choose a remote folder and create a remote workspace](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-picker-browse.png)

Turn SSH hosts into remote workspaces in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): manage connections and credentials per machine, choose a remote folder, and let the Agent use 23 `rw_*` tools to read and write files, search, sync mirrors and run commands over SSH/SFTP. Each workspace binds its own host so projects on several machines can run in parallel. The plugin provides connection management, workspaces, Agent tools and host integrations; it no longer bundles an editor, search page, Git view or terminal workbench.

## Install

```bash
dsh plugin --profile web add dsh-remote
```

Install a commit from this fork directly from GitHub:

```bash
dsh plugin --profile web add "github:anthony1x6000/dsh-remote-sub#main"
```

After installation or an upgrade, restart DSH Web and refresh the page. Check automatic-update status under Settings → Remote workspaces → Preferences.

## Start in 3 steps

1. **Configure a host**: open Settings → Remote workspaces to edit SSH configuration or save credentials. Hosts already in `~/.ssh/config` are listed there — open the row's `…` menu and choose **Edit** to save it as a machine and fill in its login password (the entry is the same `…` menu before and after saving). Opening settings only reads local configuration and never logs in to any host. To check a host, click **Test connection** on that row (or test from its edit form); each click probes only that host.
2. **Create a remote workspace**: Add workspace → Remote, then choose a host and folder. Confirmation creates or reuses the local mirror and opens the workspace through the host. Each workspace binds its own host; settings have no folder selection or global active host.
3. **Let the Agent work**: in a remote session the Agent uses `rw_*` tools to read and write files, search, sync and run commands. Tool cards show applied changes, actual exit codes, compiler diagnostics and paths; local projects keep using the host's native tools.

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-picker-browse.png" alt="Remote folder picker with fixed path and confirmation controls and a large directory list" width="720"/>

## Local workspaces too

Local projects need no SSH setup or this plugin to keep using file browsing, editing and terminals: the DSH host's own capabilities are unchanged, and the Agent keeps using native `read` / `write` / `edit` / `bash` tools. The plugin only takes over the remote-session context and `rw_*` tools; local sessions receive no remote-workspace context and can run alongside remote projects.

## Everyday development

### Search remote names and contents

The Agent's `rw_search` recursively searches remote file names, directory names or contents over SSH without expanding folders or syncing a mirror first. Case sensitivity and ignore options are available, with time and entry caps; results open matching lines, and hitting a cap or timeout returns explicit partial results. For quick host-side lookup, remote `@` completion also indexes the remote tree by default.

### Read, write, build and test with the Agent

`rw_read_file`, `rw_write_file`, `rw_edit`, `rw_append`, `rw_exec` and `rw_remove` / `rw_move` cover everyday edits and builds. Tool cards show applied diffs, paths and added/deleted line counts for successful changes, plus actual exit codes, durations and build output for commands. Compiler diagnostics are clickable and open at the matching location through the session-bound remote in the host's native file preview. Verify remote results with `rw_read_file` / `rw_stat` before reporting.

### Mirrors and on-demand sync

Each remote workspace maps to a local mirror under `$DSH_HOME/remote-workspaces`. File access goes directly over SSH/SFTP; `rw_sync` pulls the mirror, `rw_push` uploads it, or `autoPush` writes changes back when enabled in settings. Files changed on both sides are reported as conflicts and never silently overwritten. Sync applies size, file-count, depth and ignore limits; large files can move individually with `rw_download` / `rw_upload` (still subject to `maxFileBytes`), and long operations can run in the background with `async: true`.

### SSH and host management

The `native` backend uses built-in ssh2 for password, key, agent and OTP authentication; the `openssh` backend drives the local `ssh` command, supporting GSSAPI/Kerberos, `ProxyCommand`, `PKCS11Provider` and other system configuration. `~/.ssh/config` is the single source of connection fields: edits take effect immediately, jump hosts can be chained, and host keys follow `hostKeyMode`. Passwords stay in the local encrypted credential store by default; when the store fails, `credentialFallback` refuses to downgrade to plaintext. Settings probe a host only when **Test connection** is clicked; opening the page never logs in automatically.

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-panel.png" alt="Remote host settings with on-demand connection checks and durations, managing host configuration without choosing a workspace folder" width="1000"/>

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-ssh-editor.png" alt="In-app SSH configuration editor with read, save and external-change conflict protection" width="1000"/>

### Completion, remote instructions and skills

`@` completion in a remote session lists the remote tree without a prior sync; `fileReference*` settings tune result count, excluded directories and traversal time. Remote `.dsh/skills`, `.agents/skills` and user-level skill directories under the SSH user's home enter the DSH skill catalog, with full bodies loaded over SFTP on demand. Instruction files such as `AGENTS.md` / `CLAUDE.md` are injected into session context as the workspace and files are touched. With `auditLog` on, commands and file operations are recorded in the local audit log.

### Optional tailcat transport

Instead of reaching an SSH port over the network directly, a machine can dial through [tailcat](https://github.com/tailscale/tailcat), which carries SSH over Tailscale's WireGuard data plane without the Tailscale control plane. Run `tailcat serve <ssh-port>` on the remote, then put its `tc...` address (and optionally a tailcat key or binary path) on the machine in Settings → Remote workspaces. The machine switches to the system-OpenSSH backend and uses `tailcat` as its `ProxyCommand`; credentials, host keys and SFTP stay unchanged. tailcat is an external CLI you install yourself (pin a version — its interface has no stability guarantee), and the address is a credential: keep it private and prefer a saved server key with `--allow`.

**Directory mounts with `rw_mount`**: `rw_mount(action="mount", source=<local directory>, target=<remote absolute directory>)` makes a remote machine mount one directory on the orchestrator over tailcat via sshfs. The default push direction is local → remote: the orchestrator starts `tailcat serve --json --files=<dir>:rw files` (`readOnly: true` uses `:ro`) allowed only for that remote machine's client `nodekey`, and the remote dials it through a private `ProxyCommand` script. The bearer address stays in process memory and the remote private directory only — never in tool output, status, list, audit logs or errors. When the remote lacks `sshfs`, the script attempts a rootless download/extract first and otherwise fails with a clear actionable message. `direction="pull"` mounts a remote directory at a local directory on the orchestrator (`rw_mount(action="mount", direction="pull", source=<remote absolute dir>, target=<local dir>)`). Mounts move files only; run remote commands with `rw_exec`. `rw_mount(action="unmount", target=...)` stops the local server and detaches the mount, `rw_mount(action="status")` probes mount state and `rw_mount(action="list")` lists every mount; a LOCAL session can also pass `machineId`. Related settings: `mountRemoteBinary`, `mountRemoteKey`.

You can also enable a **session tailcat tunnel** (`tailcatSession`, per machine or global): no pre-started remote server and no saved address needed. The first remote tool call in a session first uses the normal SSH path to start a `RuntimeMaxSec`-bounded tailcat server under the machine's user systemd manager (the local `tailcat` creates/reads a client key whose `nodekey` is the only allowed client), reads back its generated address, and then dials the session's connection through an isolated OpenSSH `ProxyCommand`. The tunnel lasts 24 hours by default across turns and idle periods, is inspectable and renewable with `rw_tailcat(action="status"|"renew", seconds=...)` (up to ten years), and warns holders about an hour before expiry to ask about renewal; only an explicit `rw_disconnect` by the last holder or plugin shutdown stops the remote unit. The generated address stays in process memory only: never in machine records, status, machine views, audit logs, tool results or errors. A configured static `tailcatAddress` takes precedence and no session tunnel starts. The remote tailcat defaults to `$HOME/.local/bin/tailcat`; set `tailcatSessionRemoteBinary` to override it.

### Session marks and native host previews

Remote session rows carry a green dot, with `user@host:port` and the remote path on hover, and the session header shows a host chip; a session counts as remote only when its cwd sits inside a remote mirror. Host-native file previews, workspace file listings and `file:line` links read remote content through the session binding (`workspaceFilesRemote: false` falls back to the mirror) without a plugin editor.

## Compatibility and limits

- Primarily targets **DSH Web 0.2.x** and supports **0.3.0-rc.1**, **0.3.0-rc.2** and **0.3.0-rc.3**. DSH 0.2.2 needs **Node.js ≥24.9**. See the [compatibility reference](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.en.md#dsh-version-compatibility) for older-host fallbacks, Desktop and agent-diff differences.
- On **0.2.3-alpha.4**, **0.3.0-rc.1**, **0.3.0-rc.2** and **0.3.0-rc.3**, a workspace bound through a concrete SSH config alias can explicitly opt into official SSH Environment / exec-host. The header identifies the backend and offers an explicit switch back; dsh-remote remains the default and official sandbox failures never fall back to plugin SSH. See [coexistence requirements and limits](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.en.md#official-ssh-environment-coexistence).
- File reads and writes go directly over SSH/SFTP; local mirrors sync on demand. The plugin ships no web editor, search page, Git diff page or remote terminal; use Agent tools, native host previews or your own SSH client for those tasks.
- Only connect to trusted hosts. The agent runs commands as your configured SSH user.
- Tailscale SSH `check` mode is an expected login step: when `ssh` asks for an additional check, `rw_connect` and the SSH tools return the `https://login.tailscale.com/a/...` approval link instead of a timeout. Open the link, approve it, and retry; remote agents are instructed to relay the link to you.

## Documentation and community

[Full tool and configuration reference](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.en.md) · [Troubleshooting](https://github.com/flymysql/dsh-remote/blob/main/docs/troubleshooting.md) · [Self-update recovery](https://github.com/flymysql/dsh-remote/blob/main/docs/self-heal.md) · [Upgrade guide](https://github.com/flymysql/dsh-remote/blob/main/docs/migration-1.0.md) · [Changelog](https://github.com/flymysql/dsh-remote/blob/main/CHANGELOG.md)

[Homepage](https://flymysql.github.io/dsh-remote/) · [Discussions](https://github.com/flymysql/dsh-remote/discussions) · [Report an issue](https://github.com/flymysql/dsh-remote/issues) · [Contributing](https://github.com/flymysql/dsh-remote/blob/main/CONTRIBUTING.md) · [Contributors and credits](#contributors-and-credits)

Maintained by [@flymysql](https://github.com/flymysql) and the community · [MIT](https://github.com/flymysql/dsh-remote/blob/main/LICENSE)

### Contributors and credits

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

<details>
<summary>Contribution highlights and earlier contributors</summary>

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
[@zhz1667](https://github.com/zhz1667) (#43) ·
[FoolishWiser](https://github.com/FoolishWiser) (#17) ·
[@jace1cch](https://github.com/jace1cch) (#16) ·
[@Minggle](https://github.com/Minggle) (#10) ·
[4FMTWRV](https://github.com/4FMTWRV) (#6) ·
[glzhangzhi](https://github.com/glzhangzhi) (per-session SSH pool fix)

> The wall updates with releases; a well-written issue report, a repro, or a root-cause lead
> is worth as much as a patch — about half of this repo's fixes started as a clear issue.

</details>
