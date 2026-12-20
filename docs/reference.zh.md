[返回首页](../README.md) · [English reference](./reference.en.md)

# dsh-remote 详细参考

工具、配置、排障与贡献者资料保留在本页。日常操作请先看[首页](../README.md)。

[工具与功能](#功能) · [配置](#配置) · [排障](#常见问题--排查) · [兼容性](#dsh-版本兼容性)

[English](https://github.com/flymysql/dsh-remote/blob/main/README.en.md) · **中文**

---

# dsh-remote

[![npm version](https://img.shields.io/npm/v/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dw/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dm/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![license](https://img.shields.io/github/license/flymysql/dsh-remote)](https://github.com/flymysql/dsh-remote/blob/main/LICENSE)
[![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-7a3ef3)](https://github.com/topics/dsh-plugin)

由 [@flymysql](https://github.com/flymysql) 维护 · [主页](https://flymysql.github.io/dsh-remote/) · [博客](https://gitpull.cn) · [讨论区](https://github.com/flymysql/dsh-remote/discussions) · [Issue](https://github.com/flymysql/dsh-remote/issues) · [English](https://github.com/flymysql/dsh-remote/blob/main/README.en.md)

**为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）打造的远程工作助手。**

维护多台 SSH 机器，在「选择工作区」时选择一个**远程工作区**，Agent 就能在不离开 harness 的情况下通过 `rw_*` 工具读写远程文件、搜索、同步镜像并在远端运行构建和命令。插件负责连接、凭据、目录选择、镜像和宿主集成；网页编辑器、搜索页、Git 差异页与远程终端工作台已移除。

DSH 的 Web 界面刻意只监听 `127.0.0.1`（CLI 为安全拒绝 `--host 0.0.0.0`）。本插件反过来：**由你主动连出**到你维护的机器，选一个工作区，然后通过 DSH 原生的工作区 + 文件流来工作——**不改动 `dsh-workspace` 核心**。

## 1.0 工作区体验

远程会话把插件提供的 `rw_*` 工具注入模型上下文，并让宿主原生的文件预览、工作区文件列表、`file:line` 链接与会话标记按会话绑定的远端读取内容。Agent 的工具卡展示实际退出码、耗时、构建输出、可点击的编译诊断，以及成功修改的已应用 diff。插件不再提供网页编辑器、文件树面板、搜索页、Git 面板、浏览器下载按钮或远程终端。

本地镜像位于 `$DSH_HOME/remote-workspaces`，通过 `rw_sync` / `rw_push` 按需同步，或显式启用 autoPush；同步完成只表示该次操作的结果，不保证之后两端持续相等。本地项目继续使用 DSH 宿主自带的编辑器和终端，插件只接管远程镜像会话。

主要验收目标为 DSH Web 0.2.x；DSH 0.2.2 要求 Node.js ≥24.9。旧宿主缺少扩展接口时使用回退路径，插件不托管扩展。

## 界面预览

**远程工作区选择器** —— 选择主机与远程目录，确认后创建或复用本地镜像：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-picker-browse.png" alt="远程工作目录选择器：固定路径与确认栏，目录列表占据弹窗主要区域" width="720"/>

**主机设置** —— 按需检测连通性与耗时，配置和工作区操作分开：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-panel.png" alt="远程主机设置：按需检测连接与耗时，管理主机配置，不选择当前工作区目录" width="1000"/>

**SSH 配置编辑** —— 在页面中读取、修改并保存 SSH 配置，带外部修改冲突保护：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-ssh-editor.png" alt="内置 SSH 配置编辑器：读取、保存和外部修改冲突保护" width="1000"/>

## 功能

### 日常开发主路径

- **23 个模型工具**（便于复制/检索）：`rw_environment`、`rw_info`、`rw_connect`、`rw_machines`、`rw_pick_workspace`、`rw_list_dir`、`rw_stat`、`rw_read_file`、`rw_write_file`、`rw_edit`、`rw_append`、`rw_mkdir`、`rw_remove`、`rw_move`、`rw_exec`、`rw_search`、`rw_download`、`rw_upload`、`rw_sync`、`rw_push`、`rw_tailcat`、`rw_mount`、`rw_disconnect`。
- **会话级远程上下文**：只有会话 cwd 位于远程镜像中时才注入 `rw_*` 远程上下文；普通本地会话不受影响，继续使用宿主原生工具与编辑器。`localTools` 控制本地会话可见的配置类工具。
- **搜索与读取**：`rw_search` 通过 SSH 搜索远端名称或内容，带超时、扫描条数、忽略目录和部分结果标记。`rw_read_file` / `rw_list_dir` / `rw_stat` 直接读远端；宿主原生文件预览、工作区列表与 `file:line` 链接也按会话绑定读取远端。
- **Agent 改动与诊断**：成功的 `rw_write_file` / `rw_edit` / `rw_append` 在工具卡展示已应用 diff、增删行数和路径；大文件、二进制或缺少基线时说明预览范围。命令卡展示实际退出码、耗时、构建输出和可点击的编译诊断，点击后通过宿主原生文件预览打开远端位置。DSH 0.2.0-rc.2 的 PTC 子调用不持久化 `presentationMeta`，编辑卡仅显示请求的替换片段而不标记完整已应用 diff；0.2.0 原生调用及 0.2.1-rc.5 / 0.2.2-rc.1 原生与 PTC 调用支持完整改动展示。
- **镜像与同步**：`rw_sync` 将远端目录拉入 `$DSH_HOME/remote-workspaces` 下的本地镜像，`rw_push` 推回；两边均修改的文件报告冲突而不静默覆盖。`rw_download` / `rw_upload` 搬运单文件，`maxFileBytes` 限制大小；`autoPush` 可在镜像文件被编辑后自动回写。长任务可传 `async: true`。
- **会话列表里区分本地/远程**（`0.8.43+`）—— 远程会话的行首有一个**绿点**，悬停显示 `user@host:port` 与远端路径；打开该会话后，标题栏还会常显一个主机标签（本地会话两者都没有）。判定只看会话 cwd 是否落在 `$DSH_HOME/remote-workspaces/…` 镜像里，所以「保存过但没在用」的机器不会给本地会话打标。
- **宿主原生文件预览** —— 宿主的文件预览、工作区文件列表与 `file:line` / `#L` 链接直接读取会话绑定的远端内容，无需先同步到镜像；`workspaceFilesRemote: false` 可退回镜像读取。插件本身不再带文件树或编辑器界面。
- **远程项目技能无需先同步**（issue #120）—— 远程工作区的 `.dsh/skills` 与 `.agents/skills` 会直接进入 DSH 技能目录，支持目录型 `SKILL.md` 和顶层 `.md`，完整正文按需经 SFTP 加载；同名时远端内容优先于本地镜像副本。技能里引用相邻资源时用 `rw_list_dir` / `rw_read_file` 读取。写入、推送、autoPush 会立即失效目录缓存；后台或外部进程的修改由每 5 分钟一次的**只失效、不联网**刷新兜底，不会制造定时 SFTP 流量。普通本地会话仍只使用宿主原有技能目录。
- **远程指令注入** —— 工作区扫描与 `rw_*` 文件访问会按会话注入远端 `AGENTS.md` / `CLAUDE.md`（含嵌套目录），带内容去重与大小预算；离线机器静默降级，不阻塞工具调用。
- **审计日志** —— 设置页可预览最近条目，并提供「打开日志文件」「在文件夹中显示」；日志在运行 DSH 的机器上。
- **远端跨平台** —— 文件访问走 SFTP 协议层（不依赖 POSIX shell），Linux/macOS/Windows 远端都能列/读/写/搜索/同步。
- **Windows 主机** —— 自动探测平台并定位 Git Bash，命令经 `bash -s` 走 stdin 执行，不受引号/反斜杠转义困扰（`config.shell` 可指定或设 `native` 关闭）；`C:\Users\dev` 与 `/c/Users/dev` 两种写法都接受。
- **长任务异步化** —— `rw_sync`/`rw_push` 传 `async: true` 返回 `taskId`，可查询进度/结果/取消。
- **数据跟随 Harness 根目录** —— 机器清单与镜像在 `$DSH_HOME/remote-workspaces`；0.6 之前的数据首次启动自动迁移。
- **`~/.ssh/config` 是连接四字段的唯一来源**（`0.8.50+`，issue #50）—— 保存机器时把 主机/用户/端口/私钥 写入 `~/.ssh/config` 的受管块（`# dsh-remote: managed` 标记，只动自己的块；你手写的同名 Host 块绝不覆盖，会提示冲突）。之后**改这个文件立即生效**：任何 Host 块点名的主机（含字面 IP），连接都按文件解析（裸 `Host *` 是通用默认，不算点名）；机器记录里的副本只做兜底，插件自己的状态（最近工作区/延迟等）仍存注册表。
- **SSH 传输与凭据** —— `native` 后端使用内置 ssh2，`openssh` 后端驱动本机 `ssh` 以支持 GSSAPI/Kerberos、`ProxyCommand` 等；跳板机可多级串联，`hostKeyMode` 校验主机密钥，密码默认存于本机加密凭据存储，写入失败按 `credentialFallback` 拒绝降级明文。
- **tailcat 传输** —— 设置 `tailcatAddress` 后通过 `tailcat` CLI 作为 `ProxyCommand` 拨号，SSH/SFTP 与认证不变。开启 `tailcatSession` 后，本会话第一次远程调用会在正常 SSH 通道上启动受 `RuntimeMaxSec` 限制的远端 tailcat 服务（默认 24 小时），读取生成的地址并以隔离参数拨号；隧道在轮次和 agent 空闲期间持续存在，可用 `rw_tailcat(action="status"|"renew", seconds=...)` 查看或延长至多 10 年，到期前约 1 小时提醒持有者询问是否续期；仅当最后一个使用者显式 `rw_disconnect` 或插件关闭时停止。地址只在内存中，静态 `tailcatAddress` 优先。`rw_mount` 提供经 tailcat + sshfs 的单向目录挂载：`action="mount"` 把编排机本地目录共享给远端机器（`readOnly: true` 只读），`action="unmount"` 卸载，`action="status"`/`action="list"` 查看；反向挂载（远端 → 本地）不允许，请用专用远程工具操作远端文件。
- **不改动 `dsh-workspace` 官方代码** —— 全部作为普通插件实现。

## 1.0.1 升级修复

自动更新支持运行中切换模式、立即检查、默认每 30 分钟检查、失败重试与状态提示；磁盘已升级时会尝试切换运行版本。

支持 DSH 0.2.1-rc.5 至 0.3.0-rc.3。升级时会替换页面残留的旧样式；内置 SSH 配置编辑器支持保存、快捷键与外部修改冲突保护。远程会话的原生文件预览按会话绑定读取远端内容。

通过 CLI 更新插件后，请完整重启 DSH Web 并刷新浏览器，使前后端同时切换。设置页会提示仍在运行的旧服务版本。

## 安装

### DSH 版本兼容性

本插件支持下文列出的 0.1 和 0.2 版本，以及 `0.3.0-rc.1`、`0.3.0-rc.2` 和 `0.3.0-rc.3`。DSH 在加载前检查版本要求。版本不匹配时会跳过整个插件，设置面板和 `rw_*` 工具都不会出现。日志中会出现类似提示。

```
dsh: skipping profile bundle "dsh-remote": Error: Plugin dsh-remote@… is incompatible …
```

caret 在 `0.x` 上会锁死小版本线（`^0.1.x` 容不下 `0.2.x`，反之亦然），所以自 **0.8.29** 起改为跨线区间。当前旧版本上界为 `<0.2.3-0`，并单独精确支持已验证的 `0.2.3-alpha.4`、`0.3.0-rc.1`、`0.3.0-rc.2` 和 `0.3.0-rc.3`，不向未验证的后续 alpha/rc 作承诺。这些版本的 loader 优先读取顶层 `engines.dsh`，普通 npm peer 解析则使用默认 semver 规则；两者都已覆盖。**低于 0.8.29 请在升级 DSH 前先升级本插件**。

### 官方 SSH Environment 共存

默认执行仍是现有的 `rw_*` / dsh-remote，不自动迁移工作区。需要官方后端时：

1. 在同一 Web profile 启用官方执行主机的客户端 bundle（0.3.0-rc.1、0.3.0-rc.2 和 0.3.0-rc.3 为 `@deepseek-ai/dsh-client-ui-exec-host`，0.2.3-alpha.4 为 `@deepseek-ai/dsh-client-ui-environment`），让工作区所用 SSH config 的具体 `Host` 别名注册为执行主机。普通本地工作区独立使用官方执行主机不需要本插件。
2. 通过**同一个别名**创建 dsh-remote 镜像并在此镜像中打开会话，点击会话头部的「改用官方 SSH」，或调用 `rw_environment(action="official")`。插件先校验别名、官方 handle 与规范化目录，再由 `ctx.toolExecHosts.set()`（旧线回退 `ctx.toolEnvironments`）记录选择。字面量连接、无法匹配的目录及 Windows/其他连接类型继续使用原路径。
3. 使用内置 `read` / `write` / `edit` / `grep` / `glob` / `bash` 读取、修改、编译和运行。native schema、PTC SDK 与 dispatch 会隐藏旧 `rw_*`，仅保留独立的 `rw_environment` 状态/切换入口，避免经插件 SSH 绕过官方权限。头部会显示当前后端，点击「切回 dsh-remote」可显式恢复。

只有 Agent 工具执行环境改变；宿主原生文件预览、工作区列表与文件链接仍按会话绑定读取远端。远端需 POSIX shell、受支持的 Node（`^24.22.3 || >=26.13.1`）及已信任或固定的 host key。受限模式的 Shell 还需要官方支持的沙箱 runner（Linux 通常为 bubblewrap）；缺失时官方会报错，不会回退到插件 SSH。当前已在上述三个宿主版本上验证同一 SSH config 别名的场景。

### 官方 Desktop 兼容适配（实验性）

对 [DeepSeek 官方 Desktop](https://github.com/deepseek-ai/deepseek-harness) 的适配（以 `0.1.5-rc.2` Host 协议验证，不修改 Harness 核心）：

- 经 `ctx.connection.fetch` 注册 `/api/dsh-remote/*`，由 Desktop 的 `dsh-app:` 通道承载，不启动 Web Server。
- 插件不再注册自己的右侧栏或文件标签页；远程内容由宿主原生文件预览和会话绑定读取。

已验证 Host 启动、IPC 请求、真实 SSH 的只读连接/列目录/读文件，以及带 `sessionId` 的多机会话路由。Desktop 上的完整交互、非 macOS 宿主仍属实验性。Desktop 安装器可能需为 `ssh2` / `cpu-features` 可选构建脚本配置策略。

### 已发布的 Web bundle

```bash
dsh plugin add dsh-remote
```

插件只安装并挂载自身，不内置文件树、编辑器或终端工作台。DSH Web 的原生文件预览与工作区列表可按会话读取远端内容；[dsh-better-sidebar](https://www.npmjs.com/package/dsh-better-sidebar) 不再是必需集成。

> **从 0.7.2–0.8.17 升级：** 内嵌侧边栏会消失，旧 profile 里 `id: dsh-remote-sidebar` 的覆盖可以删除。

（或 `npm install dsh-remote`，再在 `cordis.patch.yml` 加 `- id: dsh-remote / name: dsh-remote`。）

## 快速上手

1. **配置主机** —— 设置 → 远程工作区：列出 `~/.ssh/config` 与已保存的主机。打开页面、刷新列表或等待注册表轮询只读取本地配置，不会登录 SSH；需要检查时点击该行的「检测连接」，每次点击只对这台主机执行一次连接测试并显示耗时。检测不选目录、不切换工作区，也不要求先“连接”。点「编辑 SSH 配置」添加 Host 段，再「刷新」；已保存主机的更多菜单可编辑密码、认证方式等配置。
2. **新建远程工作区** —— 从侧栏「添加工作区」进入远程项目选择器，选择主机与远程目录，或直接打开最近项目。确认后创建/复用本地镜像并由宿主打开工作区。每个工作区独立绑定主机，可同时在多台远程主机上工作，设置页没有“当前远程机”。本地项目继续由宿主原生流程打开，使用宿主自己的编辑器与终端。
3. **让 Agent 工作** —— 当作普通工作区使用，例如 `rw_read_file` / `rw_write_file` / `rw_edit` / `rw_exec` / `rw_search` / `rw_sync` / `rw_push`（完整列表见上文）。

> **Remote context 是 session 级的**：只有当前 session 的工作区是某个远程镜像时，system prompt 才注入「Remote workspace」段落；普通本地 session 不受影响，模型也不会主动调 `rw_*`。

## 可选：CLI 默认机

可在 `cordis.patch.yml` 提供默认机：

```yaml
# 示例：请换成你自己的机器
- id: dsh-remote
  name: dsh-remote
  config:
    host: 203.0.113.10   # 或你的真实主机 / hostname
    port: 22
    username: dev
    privateKeyPath: ~/.ssh/id_rsa
    # 或用密码登录：
    # password: '…'
    workspace: ~/project
```

若 `host` 为空，插件启动时处于断开状态，在 UI 里配置机器即可。

## 常用命令（安装 / 查看 / 启动）

DSH 的 `dsh` 可能不在某些 shell 的 PATH（比如 Windows PowerShell 里在某个仓库目录下），所以同时列出 `dsh` 与 `npx` 两种写法。操作都要用 `--profile <name>` 指定 profile（一般 `web`）：

```bash
# 安装（从 npm 拉到 profile）
dsh plugin --profile web add dsh-remote
# 同一效果：当 `dsh` 不在 PATH 时用 npx
npx --yes @deepseek-ai/dsh plugin --profile web add dsh-remote

# 确认已装
dsh plugin --profile web list
npx --yes @deepseek-ai/dsh plugin --profile web list

# 启动 web 界面（重载 profile，新插件在启动时生效）
dsh --profile web
npx --yes @deepseek-ai/dsh --profile web   # 访问 http://127.0.0.1:3080

# 迭代用本地源码替换 npm 版（便于改 dsh 插件代码后即测）
npx --yes @deepseek-ai/dsh plugin --profile web add D:/path/to/dsh-remote
npx --yes @deepseek-ai/dsh plugin --profile web remove dsh-remote   # 恢复用发行版
```

启动成功后，设置 →「远程工作区」会出现；「Add workspace」流程中可进入远程项目选择器（见上方效果图）。

## 开发（沙箱优先，勿改产品）

迭代一律在沙箱里做——手工改产品 profile 会被插件管理器在重装时还原：

```bash
scripts/dev-run.sh --restart   # 启动 / 重启隔离沙箱
scripts/dev-run.sh --stop      # 停止
scripts/dev-run.sh --status    # 是否在运行
```

- 沙箱自带独立 DSH 实例（仓库内 `dev-harness/harness`），UI 在 `http://127.0.0.1:50599`。
- **宿主半**（`lib/index.js`）改动需 `--restart`；**客户端半**（`lib/client.js`）改动刷新页面即可。
- 脚本用**硬链接拷贝**把 `lib/` 放进沙箱而非软链——软链会破坏 `@deepseek-ai/*` 的解析。
- 提交前跑 `node check.mjs`（框架约束闸门）与 `npm test`；`scripts/boot-smoke.sh` 证明插件仍能启动。
- 完整规则见 `scripts/dev-standards.md`。

部署到产品 profile 是单独的受控动作（`./sync.sh`），只在确定要发布时做。

## 配置

| 键 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `host` | string | `''` | 默认 SSH 主机（空=断开） |
| `port` | int | `22` | 默认 SSH 端口 |
| `username` | string | `''` | 默认 SSH 用户 |
| `password` | string | `''` | 默认 SSH 密码（非空覆盖 key） |
| `privateKeyPath` | string | `''` | 私钥路径（仅在显式提供时使用） |
| `passphrase` | string | `''` | 加密私钥的 passphrase |
| `workspace` | string | `''` | 默认远程工作区路径 |
| `shell` | string | `''` | 远程命令终端策略：`''`=自动检测（Windows 找 Git Bash）、`'git-bash'`=优先 Git Bash、`'native'`=不包装、其他=显式 bash.exe 路径（如 `C:\Program Files\Git\bin\bash.exe`） |
| `commandTimeoutMs` | int | 20000 | 单条远程命令超时 |
| `connectTimeoutMs` | int | 15000 | SSH 连接超时 |
| `maxOutputChars` | int | 200000 | 单条远程命令捕获的 stdout/stderr 上限 |
| `maxFileBytes` | int | 52428800 | 镜像同步时跳过超过该大小的文件（0=不设上限） |
| `hostKeyMode` | string | `accept-new` | 主机指纹策略：`accept-new`（首次信任）、`verify`（拒绝未知主机）、`off`（跳过校验） |
| `useAgent` | bool | `false` | 用 OpenSSH agent（`SSH_AUTH_SOCK`）认证 |
| `keyboardInteractive` | bool | `false` | 允许 keyboard-interactive 认证（OTP/MFA）并复用配置的密码 |
| `backend` | string | `native` | SSH 传输后端（issue #51）。`native`=内置 ssh2（密码/私钥/agent/动态码）；`openssh`=**调用本机 `ssh` 命令**，因此支持 GSSAPI/Kerberos（`kinit` 后免密）以及 `ProxyCommand`、`PKCS11Provider`、`Match` 等 OpenSSH 专有特性。**可按机器单独设置**。代价：每条命令新建一次连接（比 native 慢）；SFTP 仍复用单条长连接。主机名会被**原样**交给 ssh（`~/.ssh/config` 是配置唯一来源），主机密钥也由 ssh 用你自己的 `known_hosts` 校验 |
| `sshBinary` | string | `''` | `openssh` 后端调用的 `ssh` 可执行文件（留空=用 PATH 里的 `ssh`） |
| `tailcatAddress` | string | `''` | 可选的 tailcat 服务器地址（或 DNS 名），暴露本机 SSH 端口；填写后通过 `openssh` 后端以 tailcat CLI 作为 ProxyCommand 连接 |
| `tailcatPort` | int | `22` | tailcat 服务器暴露的远端端口 |
| `tailcatBinary` | string | `''` | `tailcat` 可执行文件（留空=用 PATH 里的 `tailcat`） |
| `tailcatKey` | string | `''` | 通过 `--key` 传给 tailcat 的客户端密钥名或私钥路径（留空=tailcat 默认 client-default 密钥） |
| `tailcatSession` | bool | `false` | 会话级 tailcat 隧道：第一次远程调用通过正常 SSH 启动受 `RuntimeMaxSec` 限制的远端 tailcat 服务并拨号；隧道默认持续 24 小时（跨轮次/空闲保持，可 `rw_tailcat(action="renew")` 续期，到期前约 1 小时提醒持有者）；仅显式 `rw_disconnect` 释放最后一个持有者或插件关闭时停止。生成地址只保存在内存，静态 `tailcatAddress` 优先 |
| `tailcatSessionRemoteBinary` | string | `''` | 会话隧道远端使用的 `tailcat` 路径（留空=`$HOME/.local/bin/tailcat`） |
| `tailcatSessionMaxRuntimeSec` | int | `86400` | 远端会话 unit 的初始硬性最长运行时间（`RuntimeMaxSec`，1-86400 秒，默认 24 小时；续期最长 10 年） |
| `mountRemoteBinary` | string | `''` | `rw_mount` 在远端使用的 `tailcat` 路径（留空=`$HOME/.local/bin/tailcat`） |
| `mountRemoteKey` | string | `client-default` | `rw_mount` 在远端用于认证编排机挂载服务的 tailcat 客户端密钥名（留空=`client-default`） |
| `tailcatSessionWarningLeadSec` | int | `3600` | 会话隧道到期前多少秒向持有者发送续期提醒（默认 3600；短生命周期时夹到寿命的一半） |
| `proxy` | object | — | 跳板机：`{ host, port?, username?, password?, privateKeyPath? }`；语义是「在跳板机上连目标 host:port」，所以也能用来连跳板机上 docker 容器的 sshd（见「常见问题」里的 issue #56） |
| `autoPush` | bool | `false` | 镜像内文件被编辑后自动推回远端（watcher，带防抖） |
| `auditLog` | bool | `true` | 把执行的命令追加到 `$DSH_HOME/remote-workspaces/audit.log` |
| `encoding` | string | `utf-8` | 远程文件读写的文本编码（如 `gbk`） |
| `fileReference` | bool | `true` | 远程 `@` 补全：远程会话的 `@` 列出**远端**目录树（issue #39）；关闭则只有本地镜像 |
| `fileReferenceMaxResults` | int | `20` | 一次 `@` 查询最多返回多少候选 |
| `fileReferenceMaxEntries` | int | `3000` | 一棵远程工作区索引最多保留多少条目 |
| `fileReferenceExcludedDirectories` | string[] | `[.git, node_modules, dist, build, out, coverage, target, .next, .nuxt, .turbo, .venv, __pycache__, .pytest_cache, .mypy_cache, .gradle]` | 远程 `@` 遍历跳过的目录名 |
| `fileReferenceTimeoutMs` | int | `4000` | 一次远程索引遍历的墙钟预算（超时用已扫到的部分结果，不让光标等） |
| `searchTimeoutMs` | int | `60000` | `rw_search` 的协作式预算（ms）：既作为工具声明的 `timeoutMs` 交给 DSH 的 timeout-policy，也是搜索自身的墙钟上限；到点返回部分结果并标 `TRUNCATED`（issue #44）。 |
| `searchMaxEntries` | int | `50000` | `rw_search` 在返回部分结果前最多扫描多少个文件。 |
| `updateMode` | string | `auto` | 自更新模式：`auto`=加载、切换到自动时立即检查，此后默认每 30 分钟检查并自动应用、`manual`=仅在手动检查时查、`off`=完全不查。**0.8.27 起默认 `auto`**——之所以现在才安全，是因为 0.8.24 补上了宿主半热切换 |
| `updateCheckIntervalMs` | int | 1800000（30 分钟） | `auto` 模式检查 npm 的间隔（下限 60000） |
| `updateAutoReload` | bool | `true` | 更新落地后自动热切换宿主半；`false` 则留到下次启动，设置页会显示 `pendingReload` |
| `localTools` | string | `bootstrap` | 本地 session（cwd 不在远程镜像里）暴露哪些 `rw_*` 工具（issue #63）：`bootstrap`=只暴露配置闭环 `rw_machines`/`rw_connect`/`rw_pick_workspace`、续期工具 `rw_tailcat` 与挂载工具 `rw_mount`（其余 18 个在本地 session 必然报 "this session is LOCAL"，默认不占 schema）；`none`=完全不暴露 `rw_*`（远程配置只能走设置页）；`all`=旧的 full 暴露。远程 session（cwd 在镜像里）不受影响，始终全量；非法值按 `bootstrap` 处理 |
| `remoteUserSkillDirs` | string[] | `['.dsh/skills', '.agents/skills']` | 额外发现 SSH 登录用户 HOME 下的用户级技能（issue #349）：相对路径只在该 HOME 内解析，绝对路径属于显式 opt-in；`[]` 关闭 HOME 级发现。非法 HOME 或 `/` 只跳过该机器的用户根，不扫描无关目录 |
| `persistentPowerShell` | bool | `false` | Windows 远端使用持久 PowerShell runspace（issue #352）：跨 `rw_exec` 保留 cwd、环境变量和已加载模块，命令经 Base64 结果帧返回，超时/取消/关闭会回收 worker。需远端有 `pwsh`；`false` 保持现有 Git Bash/原生路径 |
| `remoteSandbox` | string | `inherit` | 远程操作套用哪套 sandbox 语义（0.8.54+）：`inherit`=读取本机 `ctx.sandboxPolicy` 已解析的模式（read-only 拒远端写入/命令，workspace-write 把远端写入围在 workspace 根内，danger-full-access 全放行）；`off`=不设围栏（旧行为）；也可显式写某一模式。**这是遏制不是安全边界**，硬边界请在远端一侧做 |
| `credentialFallback` | string | `refuse` | 系统密钥库写密码失败时怎么办（0.8.54+）：`refuse`=不保存该密码（机器照常保存，界面报出失败原因，绝不把明文写进 machines.json）；`plain`=旧的明文回退（会警告）。主动关掉加密（`backend: plain`）不受影响 |
| `workspaceFilesRemote` | bool | `true` | 让宿主原生 `workspaceFiles` 请求（文件预览、字节窗口、工作区列表）按会话绑定从远端读取，而不是读取本地镜像（issue #194）；`false` 恢复宿主的镜像读取行为 |

> 权威清单是 `lib/main.js` 里的 `Config` schema，本表与之一致。

## 常见问题 / 排查

快速自救（每条一行；根因故事与设计权衡的完整版搬到了 [docs/troubleshooting.md](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/troubleshooting.md)）：

- **原生文件预览显示的是本地镜像？** —— 默认不是：`workspaceFilesRemote` 让宿主按会话绑定读取远端；设为 `false` 才会退回镜像。插件不再提供自己的文件树、编辑器、搜索页、Git 面板或终端。
- **Agent 的远程改动在哪里看？** —— `rw_write_file` / `rw_edit` / `rw_append` 的工具卡展示已应用 diff 与增删行数；命令卡展示退出码、输出和可点击的编译诊断。没有单独的轮末汇总页。
- **主机指纹变了** —— `/remote forget-key`（或设置页 → 机器 → 重新信任）。
- **连接报「认证失败」** —— 检查用户名/密码/私钥路径；加密私钥要填 Passphrase；OTP 勾选 keyboard-interactive。
- **连不上内网机器** —— 填「跳板机」主机（可把跳板机本身先配成一台机器）；多级链路也支持。
- **想拿容器当工作空间** —— 可以，按容器有没有暴露端口二选一，详见排障手册。

完整排查手册：**[docs/troubleshooting.md](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/troubleshooting.md)**。

## 安全提醒

把凭据交给插件等于允许 Agent 以你的用户身份在该主机执行 **shell 命令**——只添加可信机器。密码存在本机文件（或钥匙串），请当作敏感数据。开启 `auditLog` 时每条命令都会记入审计日志。

## License

MIT

## 参与贡献与致谢

使用交流与缺陷反馈见 [SUPPORT.md](https://github.com/flymysql/dsh-remote/blob/main/SUPPORT.md)，迁移说明见 [1.0 升级指南](https://github.com/flymysql/dsh-remote/blob/main/docs/migration-1.0.md)。


欢迎贡献，请先阅读 [CONTRIBUTING.md](https://github.com/flymysql/dsh-remote/blob/main/CONTRIBUTING.md)。使用问题、环境配置、「支持 XX 吗」这类讨论请走 [讨论区](https://github.com/flymysql/dsh-remote/discussions)；可复现的缺陷请提 [Issue](https://github.com/flymysql/dsh-remote/issues)。


感谢每一位让这个项目更好的朋友（头像可点进主页；按提交数排序，机器人不计）：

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

近期的亮点贡献（欢迎随时加入这个名单）：

| 贡献者 | 做了什么 |
| --- | --- |
| [@Luca4Don3](https://github.com/Luca4Don3) | 三批共 30+ 项稳健性修复：镜像身份、同步取消与上限、路径安全、下载生命周期、搜索/更新/web-attach/registry/ssh-config/exec（[#280](https://github.com/flymysql/dsh-remote/pull/280)、[#281](https://github.com/flymysql/dsh-remote/pull/281)、[#316](https://github.com/flymysql/dsh-remote/pull/316)） |
| [@baiseraku](https://github.com/baiseraku) | 整个 dsh-tui 适配层（[#92](https://github.com/flymysql/dsh-remote/pull/92)）+ 底栏机器名修正（[#98](https://github.com/flymysql/dsh-remote/pull/98)） |
| [@hjwsm1989](https://github.com/hjwsm1989) | 远程 .md 渲染连环两道：memo 守卫（[#102](https://github.com/flymysql/dsh-remote/pull/102)）+ labels 契约（[#107](https://github.com/flymysql/dsh-remote/pull/107)） |
| [@shis23](https://github.com/shis23) | rw_sync 路径映射纠偏 + SFTP 超时韧性（[#105](https://github.com/flymysql/dsh-remote/pull/105)） |
| [@davidlin2k](https://github.com/davidlin2k) | 无凭据机器走用户自有 ssh（[#100](https://github.com/flymysql/dsh-remote/pull/100)） |
| [@xgdgsc](https://github.com/xgdgsc) | ~/.ssh/config 里的 ProxyCommand 主机改走系统 OpenSSH 后端（[#370](https://github.com/flymysql/dsh-remote/pull/370)） |
| [@airforce81192](https://github.com/airforce81192) | 终端凭据桥失效时回退交互式密码输入，不再卡死（[#381](https://github.com/flymysql/dsh-remote/pull/381)） |
| [@vantis-zh](https://github.com/vantis-zh) | 远程浏览器改用应用内目录浏览，不再把对话框弹在宿主屏幕上（[#385](https://github.com/flymysql/dsh-remote/pull/385)，issue #384） |
| [@GDWhisper](https://github.com/GDWhisper) | 目录补全逐字符重连修复（[#42](https://github.com/flymysql/dsh-remote/pull/42)，issue #41） |
| [@glzhangzhi](https://github.com/glzhangzhi) | 多远端会话的连接池隔离（issue #25 的主体修复） |

早期已合并 PR 的贡献者（考古名单）：



[@dahaipeng](https://github.com/dahaipeng) (#31) ·
[@YiHui-Liu](https://github.com/YiHui-Liu) (#28) ·
[@nekomona](https://github.com/nekomona) (#24) ·
[@zhz1667](https://github.com/zhz1667) (#43) ·
[FoolishWiser](https://github.com/FoolishWiser) (#17) ·
[@jace1cch](https://github.com/jace1cch) (#16) ·
[@Minggle](https://github.com/Minggle) (#10) ·
[4FMTWRV](https://github.com/4FMTWRV) (#6) ·
[glzhangzhi](https://github.com/glzhangzhi)（per-session SSH 连接池修复）

> 名单随版本更新；头像墙之外的每一份 issue 报告、复现步骤、根因线索同样珍贵——
> 本仓库近半修复的起点都是一条写清楚的 issue。

## 变更记录

见 [CHANGELOG.md](https://github.com/flymysql/dsh-remote/blob/main/CHANGELOG.md)。
