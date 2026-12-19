# Community listing kit

Maintainer reference, updated 2026-12-19. Stable release: [2.0.0](https://github.com/flymysql/dsh-remote/releases/tag/v2.0.0), also available on [npm](https://www.npmjs.com/package/dsh-remote).

## Project links

- Source: https://github.com/flymysql/dsh-remote
- Homepage: https://flymysql.github.io/dsh-remote/
- Install: `dsh plugin --profile web add dsh-remote`
- License: MIT
- Runtime evidence: [`package.json`](../package.json), [`cordis.patch.yml`](../cordis.patch.yml), [`lib/index.js`](../lib/index.js), [testing and scope](testing.md).
- Screenshot feed: [`screenshots.json`](../screenshots.json). Images live in this repository and show the current remote folder picker and host settings.

## Positioning

The core product is an SSH remote box managed as a DSH workspace for Agents: host and credential management, remote folder selection, mirrors and workspace-bound `rw_*` Agent tools over SSH/SFTP. The plugin does not bundle a file editor, search page, Git panel or terminal workbench.

## Short descriptions

English:

> SSH remote workspaces for DSH: manage hosts and credentials, pick remote folders, and let workspace-bound Agent tools read, edit, search, sync, build and test over SSH/SFTP.

中文：

> DSH 的 SSH 远程工作区：管理主机与凭据、选择远程目录，让绑定工作区的 Agent 工具经 SSH/SFTP 读写、搜索、同步、构建与测试。

GitHub About draft:

> SSH remote workspaces for DeepSeek Harness: host and credential management, remote folder selection, mirrors and workspace-bound Agent tools to read, edit, search, sync, build and test over SSH/SFTP.

Use the project homepage as the About website. Keep the existing `dsh-plugin`, `deepseek-harness`, `dsh`, SSH/SFTP and remote topics; describe the actual integration without relying on a tool count that can become stale.

## Compatibility and claims

- The Web workspace UI targets DSH Web. Native and PTC flows are tested on DSH 0.2.1-rc.5 through 0.3.0-rc.3; see the reference for older-host limitations.
- Each workspace binds its own SSH host and directory. Agent operations use remote tools; ordinary shell/Python filesystem IO remains local unless explicitly executed remotely or uploaded.
- Do not claim a remote language server, VS Code extension host, debugger, or complete VS Code Remote architecture.
- Automated tests and author verification are evidence, not a directory maintainer's endorsement or security certification.

## Maintain the correct source

| Directory | Source to edit |
|---|---|
| awesome-dsh-plugin/awesome-dsh-plugin | Only `data/plugins/flymysql__dsh-remote.yml`; the default-branch workflow generates READMEs. |
| 0xsline/awesome-deepseek-harness | English `README.md` and Chinese `README.zh-CN.md`. |
| beancookie/awesome-dsh-plugin | Chinese `README.md` and English `README.en.md`; do not edit generated `docs/` or metrics. |
| bruc3van/awesome-dsh-plugin | Bilingual hand-maintained README entries and `data/featured.json`; market/feed outputs are generated on main. |
| fendouai/awesome-deepseek-harness | `data/plugins.json`, then the upstream README/docs generators. |
| imsai-sh/awesome-deepseek-harness-plugins | Only `catalog/plugins/flymysql--dsh-remote.json`; the store and directories sync after merge. |
| dshworks/awesome-dsh-plugins | `data/plugins.json`, then upstream validation and rendering. |
| fjzzwxp/awesome-dsh-plugins | YAML entry, then regenerate both READMEs. |
| diegosouzapw/awesome-omni-dsh-plugins | One pinned YAML entry; keep source commit, exact npm version, integrity and evidence consistent. |
| Alex-Yanggg/awesome-DSH-plugin | Existing [PR #86](https://github.com/Alex-Yanggg/awesome-DSH-plugin/pull/86): update the same branch, bilingual catalog and generated Chinese mirror. |

For other directories, read their current contribution policy before preparing an entry. Check existing entries and open PRs first. Generated feeds and historical audit snapshots must not be rewritten as promotional copy. A prepared patch, open PR and merged listing are different states; record the actual upstream outcome.

The old `alexchenzl/dsh-plugin-directory` submission endpoint currently returns 404. Do not treat the historical submission as a confirmed current listing. `dsh-external/hub` is not publicly accessible; do not resubmit to an assumed replacement.
