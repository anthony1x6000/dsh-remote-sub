# dsh-remote: SSH hosts as remote workspaces in DSH

> Manage several SSH machines in DSH Web, pick a remote folder, and let the Agent use 21 `rw_*` tools over SSH/SFTP to read and write files, search, sync mirrors, build and test remotely.

## Why it exists

The DeepSeek Harness Web UI only listens on `127.0.0.1`, and the Agent only sees the local filesystem by default. Real code, build environments and datasets often live on another machine, and exposing the whole GUI is not a reasonable trade.

`dsh-remote` turns the connection around: **you connect out** to machines you maintain. DSH stays local; the plugin handles SSH/SFTP connections, remote folder selection and Agent tools. It does not bundle a web editor, search page, Git panel or terminal workbench — file previews, workspace listings and session marks use native host surfaces.

## What it provides

### Hosts, credentials and folder selection

- Settings manage hosts and credentials per machine. Opening settings or refreshing the list never logs in to SSH; click **Test connection** to run one on-demand probe and show its duration.
- `~/.ssh/config` is the single source for connection fields (host, user, port, key). The in-app SSH configuration editor can read, edit and save it with external-change conflict protection.
- Choose between the built-in `ssh2` backend and system `openssh`, with chained jump hosts, `hostKeyMode` verification, encrypted credential storage and optional `tailcat` transport.
- The remote project picker in **Add workspace** chooses a host and remote folder; confirmation creates or reuses a local mirror under `$DSH_HOME/remote-workspaces`. Each workspace binds its own host, so several machines can run in parallel.

### 21 Agent tools

| Purpose | Tools |
| --- | --- |
| Connections & hosts | `rw_environment`, `rw_info`, `rw_connect`, `rw_machines`, `rw_disconnect` |
| Workspace | `rw_pick_workspace`, `rw_list_dir`, `rw_stat` |
| Files | `rw_read_file`, `rw_write_file`, `rw_edit` (atomic write + mtime optimistic lock), `rw_append`, `rw_mkdir`, `rw_remove`, `rw_move` |
| Run & search | `rw_exec` (timeout, cancellation, background for long tasks), `rw_search` |
| Sync | `rw_sync`, `rw_push` (conflict-aware, never silently overwrite) |
| Transfer | `rw_download`, `rw_upload` |

Tool cards show real exit codes, duration, build output, clickable compiler diagnostics and applied diffs for successful writes/edits. Remote `@` completion indexes the remote tree by default; `AGENTS.md` / `CLAUDE.md`, `.dsh/skills` and `.agents/skills` are injected or discovered per workspace.

### Native host previews and session marks

Remote session rows carry a green dot and the header shows a host chip; a session counts as remote only when its cwd sits inside a remote mirror. Native file previews, workspace file listings and `file:line` links read remote content through the session binding (`workspaceFilesRemote: false` falls back to the mirror).

## Screenshots

Remote folder picker (host scrubbed):

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-picker-browse.png" alt="Choose a remote folder: fixed path and confirm bar with the folder list taking most of the dialog" width="720"/>

Host settings (on-demand connection checks and duration):

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-panel.png" alt="Remote host settings: on-demand connection checks with duration and host configuration" width="720"/>

SSH configuration editor (in-app save with external-change protection):

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-ssh-editor.png" alt="In-app SSH configuration editor with read, save and external-change conflict protection" width="720"/>

## Install

```sh
dsh plugin --profile web add dsh-remote
```

Restart DSH Web and refresh the page after installing, configure hosts under Settings → Remote workspaces, then choose a remote folder from **Add workspace**.

## Safety boundaries

- The plugin only connects **out** to hosts you configure; DSH Web stays loopback-only under the host.
- Passwords are stored in the local encrypted credential store by default; if that fails, `credentialFallback: refuse` prevents a plaintext downgrade.
- `remoteSandbox` applies session sandbox semantics to remote reads, writes and commands, but this is **containment, not a security boundary** (paths are compared lexically and remote symlinks can escape). Enforce hard boundaries on the remote side with containers, separate accounts or ACLs.
- Granting host credentials lets the Agent run commands as that user on the remote machine — only add trusted hosts.

## Links

- Repo: https://github.com/flymysql/dsh-remote
- npm: https://www.npmjs.com/package/dsh-remote
- Full reference: https://github.com/flymysql/dsh-remote/blob/main/docs/reference.en.md
- Changelog: https://github.com/flymysql/dsh-remote/blob/main/CHANGELOG.md

---

*Feedback and focused PRs are welcome.*
