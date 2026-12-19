# dsh-remote：把 SSH 主机变成 DSH 的远程工作区

> 在 DSH Web 里管理多台 SSH 主机、选择远程目录，让 Agent 通过 21 个 `rw_*` 工具经 SSH/SFTP 读写、搜索、同步镜像并在远端构建和测试。

## 为什么需要它

DeepSeek Harness 的 Web UI 默认只监听 `127.0.0.1`，Agent 默认只能操作本机文件系统。现实里的代码、构建环境与数据集常在另一台机器上，而把整个 GUI 暴露到公网并不是好办法。

`dsh-remote` 让连接方向反过来：**你主动连出**到维护中的机器。DSH 继续只在本机提供服务，插件负责 SSH/SFTP 连接、远程目录选择与 Agent 工具。插件不内置网页编辑器、搜索页、Git 面板或远程终端工作台；文件预览、工作区列表与会话标记使用宿主原生能力。

## 它能做什么

### 主机、凭据与目录选择

- 设置页按机器管理主机与凭据，打开设置或刷新列表不会自动登录 SSH；只有点击「检测连接」才按需探测主机并显示耗时。
- `~/.ssh/config` 是连接字段的唯一来源（主机、用户、端口、私钥），页内也可以读取、编辑、保存 SSH 配置，并带外部修改冲突保护。
- 支持内置 `ssh2` 与系统 `openssh` 后端、跳板机多级串联、`hostKeyMode` 主机密钥校验、加密凭据存储，以及可选的 `tailcat` 传输。
- 「添加工作区」中的远程项目选择器选择主机与远程目录；确认后创建或复用 `$DSH_HOME/remote-workspaces` 下的本地镜像。每个工作区独立绑定主机，可并行使用多台机器。

### 21 个 Agent 工具

| 用途 | 工具 |
| --- | --- |
| 连接与机器 | `rw_environment`、`rw_info`、`rw_connect`、`rw_machines`、`rw_disconnect` |
| 工作区 | `rw_pick_workspace`、`rw_list_dir`、`rw_stat` |
| 文件 | `rw_read_file`、`rw_write_file`、`rw_edit`（原子写 + mtime 乐观锁）、`rw_append`、`rw_mkdir`、`rw_remove`、`rw_move` |
| 执行与搜索 | `rw_exec`（超时、取消、长任务可转后台）、`rw_search` |
| 同步 | `rw_sync`、`rw_push`（冲突感知，不静默覆盖） |
| 传输 | `rw_download`、`rw_upload` |

工具卡展示实际退出码、耗时、构建输出、可点击的编译诊断，以及成功写入/编辑的已应用 diff。远程会话的 `@` 补全默认索引远端目录树；`AGENTS.md` / `CLAUDE.md`、`.dsh/skills` 与 `.agents/skills` 也按工作区注入或发现。

### 宿主原生预览与会话标记

远程会话行首显示绿点，标题栏显示主机标签；判定只依据会话 cwd 是否位于远程镜像中。宿主的文件预览、工作区文件列表与 `file:line` 链接会按会话绑定读取远端内容（`workspaceFilesRemote: false` 可退回镜像读取）。

## 界面预览

远程目录选择器（主机已打码）：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/workspace-picker-browse.png" alt="选择远程目录：固定路径与确认栏，目录列表占据弹窗主要区域" width="720"/>

主机设置（按需检测连接与耗时）：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-panel.png" alt="远程主机设置：按需检测连接与耗时，管理主机配置" width="720"/>

SSH 配置编辑（页内保存与外部修改冲突保护）：

<img src="https://raw.githubusercontent.com/flymysql/dsh-remote/main/docs/shots/settings-ssh-editor.png" alt="内置 SSH 配置编辑器：读取、保存和外部修改冲突保护" width="720"/>

## 安装

```sh
dsh plugin --profile web add dsh-remote
```

安装后重启 DSH Web 并刷新页面，在设置 →「远程工作区」配置主机，再从「添加工作区」选择远程目录。

## 安全边界

- 插件只**向外**连接你配置的主机；DSH Web 仍由宿主只监听本机。
- 密码默认保存在本机加密凭据存储中；写入失败时按 `credentialFallback: refuse` 拒绝降级为明文。
- `remoteSandbox` 为远程读写与命令套用会话 sandbox 语义，但这是**遏制而非安全边界**（路径按字典比较，远端符号链接可绕），真正的隔离请在远端用容器、独立账号或 ACL 完成。
- 把主机凭据交给插件等于允许 Agent 以该用户身份在远端执行命令——只添加可信主机。

## 链接

- 仓库：https://github.com/flymysql/dsh-remote
- npm：https://www.npmjs.com/package/dsh-remote
- 完整参考：https://github.com/flymysql/dsh-remote/blob/main/docs/reference.zh.md
- 变更记录：https://github.com/flymysql/dsh-remote/blob/main/CHANGELOG.md

---

*反馈、issue 与 PR 都欢迎。*
