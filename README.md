[English](https://github.com/flymysql/dsh-remote/blob/main/README.en.md) · **中文**

# dsh-remote

[![npm version](https://img.shields.io/npm/v/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dw/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![downloads](https://img.shields.io/npm/dm/dsh-remote)](https://www.npmjs.com/package/dsh-remote)
[![license](https://img.shields.io/github/license/flymysql/dsh-remote)](https://github.com/flymysql/dsh-remote/blob/main/LICENSE)
[![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-7a3ef3)](https://github.com/topics/dsh-plugin)

由 [@flymysql](https://github.com/flymysql) 维护 · [主页](https://flymysql.github.io/dsh-remote/) · [博客](https://gitpull.cn) · [讨论区](https://github.com/flymysql/dsh-remote/discussions) · [Issue](https://github.com/flymysql/dsh-remote/issues) · [English](https://github.com/flymysql/dsh-remote/blob/main/README.en.md)

![选择远程目录并创建远程工作区](https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-picker-browse.png)

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 中，把 SSH 主机变成远程工作区：按机器管理连接与凭据，选择远程目录后，Agent 通过 23 个 `rw_*` 工具经 SSH/SFTP 读写文件、搜索、同步镜像和执行命令。每个工作区独立绑定主机，可同时在不同机器上工作；插件本身只提供连接、工作区、Agent 工具与宿主集成，不再内置文件编辑、搜索、Git 或终端工作台。

## 安装

```bash
dsh plugin --profile web add dsh-remote
```

从本仓库（fork）安装尚未发布的提交：

```bash
dsh plugin --profile web add "github:anthony1x6000/dsh-remote-sub#main"
```

安装或升级后，重启 DSH Web 并刷新页面。自动更新状态在设置 → 远程工作区 → 插件偏好中查看。

## 3 步开始

1. **配置主机**：设置 → 远程工作区，编辑 SSH 配置或保存主机凭据；直接写在 `~/.ssh/config` 里的 Host 会出现在主机列表中，点该行的「…」菜单 →「编辑」即可保存成机器并填写登录密码（保存前后入口都是同一个「…」菜单）。打开设置页只读取本地配置，不会登录任何主机；需要检查某台主机时点击该行的「检测连接」（或在编辑表单中测试连接），每次点击只探测这一台。
2. **创建远程工作区**：添加工作区 → 远程，选择主机与目录。确认后创建或复用本地镜像，并通过宿主打开工作区；每个工作区独立绑定主机，设置页不选目录或“当前远程机”。
3. **让 Agent 工作**：在远程会话中让 Agent 使用 `rw_*` 读写文件、搜索、同步和执行命令。工具卡展示已应用的改动、实际退出码、编译诊断和路径；本地项目继续使用宿主原生工具。

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-picker-browse.png" alt="选择远程目录：固定路径与确认栏，目录列表占据弹窗主要区域" width="720"/>

## 本地工作区也能用

本地项目无需配置 SSH，也无需安装本插件才能使用文件浏览、编辑或终端：DSH 宿主自带的能力保持不变，Agent 继续使用原生的 `read` / `write` / `edit` / `bash` 等工具。插件只接管远程镜像会话的上下文与 `rw_*` 工具；本地会话不暴露远程工作区上下文，可与其他远程项目并行工作。

## 日常开发

### 搜索远端文件与内容

Agent 的 `rw_search` 通过 SSH 递归搜索远端文件名、目录名或内容，不需要先展开目录或同步镜像。可按大小写与忽略项过滤，有超时和条目上限；结果可定位到匹配行，达到上限或超时会明确返回部分结果。直接在宿主里快速查找文件时，远程会话的 `@` 补全也默认索引远端目录树。

### 用 Agent 读写、构建和测试

`rw_read_file`、`rw_write_file`、`rw_edit`、`rw_append`、`rw_exec` 与 `rw_remove` / `rw_move` 覆盖日常读写和构建。工具卡展示成功修改的已应用 diff、路径和增删行数，也展示命令的实际退出码、耗时和构建输出；编译诊断可点击，并通过会话绑定的远端在宿主原生文件预览中打开对应位置。写入前请用 `rw_read_file` / `rw_stat` 核验远端结果。

### 镜像与按需同步

远程工作区在 `$DSH_HOME/remote-workspaces` 下对应一个本地镜像。文件访问直接走 SSH/SFTP，镜像由 `rw_sync` 拉取、`rw_push` 推回，或在设置中开启 `autoPush` 自动回写；两边都改过的文件会报冲突而不会被静默覆盖。同步有大小、文件数、深度和忽略规则上限，大文件可单独用 `rw_download` / `rw_upload`（仍受 `maxFileBytes` 约束），长任务可传 `async: true` 在后台运行。

### SSH 与主机管理

`native` 后端使用内置 ssh2 完成密码、私钥、agent 和 OTP 登录；`openssh` 后端调用本机 `ssh`，支持 GSSAPI/Kerberos、`ProxyCommand`、`PKCS11Provider` 等系统配置。`~/.ssh/config` 是连接字段的唯一来源：修改后立即生效，跳板机可多级串联，主机密钥按 `hostKeyMode` 校验。密码默认保存在本机加密凭据存储中，写不进去时按 `credentialFallback` 拒绝降级为明文。设置页只在点击「检测连接」时探测主机，打开页面不会自动登录。

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-panel.png" alt="远程主机设置：按需检测连接与耗时，管理主机配置，不选择当前工作区目录" width="1000"/>

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-ssh-editor.png" alt="内置 SSH 配置编辑器：读取、保存与外部修改冲突保护" width="1000"/>

### 文件补全、远程项目指令与技能

远程会话的 `@` 补全能列出远端目录树，无需先同步镜像；`fileReference*` 配置可调整条数、排除目录和遍历时间。远端工作区的 `.dsh/skills`、`.agents/skills` 与 SSH 用户 Home 下的用户级技能目录会进入 DSH 技能目录，技能正文按需经 SFTP 加载。`AGENTS.md` / `CLAUDE.md` 等指令文件会随工作区与文件访问注入会话上下文。开启 `auditLog` 时命令与文件操作会写入本机审计日志。

### 可选的 tailcat 传输

机器可以不直接连 SSH 端口，而是通过 [tailcat](https://github.com/tailscale/tailcat) 拨号：它借助 Tailscale 的 WireGuard 数据面承载 SSH，不需要 Tailscale 控制面。在远端运行 `tailcat serve <ssh-port>`，然后在 设置 → 远程工作区 的机器里填入它的 `tc...` 地址（可选再填 tailcat 密钥或可执行文件路径）。该机器会自动切到系统 OpenSSH 后端，并用 `tailcat` 作为 `ProxyCommand`；凭据、主机密钥和 SFTP 都保持不变。tailcat 是需要自行安装的外部 CLI（请固定版本——它的接口不稳定），地址本身是凭据：请保密，并优先使用已保存的服务器密钥配合 `--allow`。

**`rw_mount` 目录挂载**：`rw_mount(action="mount", source=<本机目录>, target=<远端绝对目录>)` 通过 tailcat 让远端机器用 sshfs 挂载编排机上的一个本地目录。默认方向 push 为本地 → 远端：编排机启动 `tailcat serve --json --files=<dir>:rw files`（`readOnly: true` 用 `:ro`），只允许远端机器的客户端 `nodekey`，远端通过私有的 `ProxyCommand` 脚本拨号挂载；地址只保留在进程内存和远端私有目录中，不会出现在工具输出、状态、列表、审计日志或错误里。远端没有 `sshfs` 时会尝试无 root 下载并解包，仍不可用则给出明确错误。`direction="pull"` 可把远端目录挂到编排机的本地目录（`rw_mount(action="mount", direction="pull", source=<远端绝对目录>, target=<本地目录>)`）。挂载只传文件，远端命令仍用 `rw_exec`。`rw_mount(action="unmount", target=...)` 停止本机服务并卸载，`rw_mount(action="status")` 探测挂载状态，`rw_mount(action="list")` 列出全部挂载；本地会话也可用 `machineId` 直接挂载。相关配置：`mountRemoteBinary`、`mountRemoteKey`。

也可以开启**会话级 tailcat 隧道**（`tailcatSession`，按机器或全局配置）：不用预先在远端运行服务或保存地址。本会话第一次远程工具调用会先走正常 SSH 通道，在该机器的用户 systemd 管理器里启动一个受 `RuntimeMaxSec` 限制的 tailcat 服务（本机 `tailcat` 生成/读取客户端公钥并作为唯一允许的 `nodekey`），读回它生成的地址，然后会话连接改用隔离参数的 OpenSSH `ProxyCommand` 拨号。隧道默认持续 24 小时，跨轮次与 agent 空闲保持，可用 `rw_tailcat(action="status"|"renew", seconds=...)` 查看或续期（最长 10 年）；到期前约 1 小时提醒持有者询问是否续期，仅当最后一个使用者显式 `rw_disconnect` 或插件关闭时停止远端 unit。生成的地址只保存在进程内存，不写入机器记录、状态、机器列表、审计日志、工具结果或错误；配置了静态 `tailcatAddress` 时静态地址优先，不会启动会话隧道。远端 tailcat 默认 `$HOME/.local/bin/tailcat`，可用 `tailcatSessionRemoteBinary` 指定。

### 会话标记与宿主原生文件预览

侧栏的远程会话行首显示绿点，悬停可见 `user@host:port` 与远端路径，会话标题栏显示主机标签；判定只依据会话 cwd 是否位于远程镜像中。宿主自带的文件预览、工作区文件列表与 `file:line` 链接会按会话绑定读取远端内容（`workspaceFilesRemote: false` 可退回镜像读取），不需要插件自己的编辑器。

## 兼容与边界

- 主要面向 **DSH Web 0.2.x**，并精确支持 **0.3.0-rc.1**、**0.3.0-rc.2** 和 **0.3.0-rc.3**。0.2.2 需要 **Node.js ≥24.9**。旧版宿主回退、Desktop 与 Agent diff 差异见[兼容说明](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.zh.md#dsh-版本兼容性)。
- 在精确的 **0.2.3-alpha.4**、**0.3.0-rc.1**、**0.3.0-rc.2** 和 **0.3.0-rc.3** 上，同一 SSH config 别名绑定的工作区可显式选择官方 SSH Environment / 执行主机；头部显示当前后端并可切回。默认仍是 dsh-remote，官方沙箱失败不会回退到插件 SSH。前置条件与限制见[共存说明](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.zh.md#官方-ssh-environment-共存)。
- 文件读取与写入直接走 SSH/SFTP；本地镜像按需同步。插件不提供网页编辑器、搜索页、Git 差异页或远程终端；这些操作交给 Agent 工具、宿主原生预览或用户自己的 SSH 客户端。
- Agent 使用配置的 SSH 身份执行命令，请只配置可信主机。
- Tailscale SSH 的 `check` 模式是预期的登录步骤：`ssh` 要求额外验证时，`rw_connect` 和 SSH 工具会直接返回 `https://login.tailscale.com/a/...` 批准链接，而不是报超时。打开链接批准后重试即可；远程会话中的 Agent 也会被要求在遇到该提示时把链接交给你。

## 文档与社区

[完整工具与配置参考](https://github.com/flymysql/dsh-remote/blob/main/docs/reference.zh.md) · [排障](https://github.com/flymysql/dsh-remote/blob/main/docs/troubleshooting.md) · [自更新修复](https://github.com/flymysql/dsh-remote/blob/main/docs/self-heal.md) · [升级指南](https://github.com/flymysql/dsh-remote/blob/main/docs/migration-1.0.md) · [更新记录](https://github.com/flymysql/dsh-remote/blob/main/CHANGELOG.md)

[主页](https://flymysql.github.io/dsh-remote/) · [讨论区](https://github.com/flymysql/dsh-remote/discussions) · [反馈问题](https://github.com/flymysql/dsh-remote/issues) · [贡献指南](https://github.com/flymysql/dsh-remote/blob/main/CONTRIBUTING.md) · [贡献者与致谢](#贡献者与致谢)

由 [@flymysql](https://github.com/flymysql) 与社区共同维护 · [MIT](https://github.com/flymysql/dsh-remote/blob/main/LICENSE)

### 贡献者与致谢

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

<details>
<summary>贡献记录与早期贡献者</summary>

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

</details>
