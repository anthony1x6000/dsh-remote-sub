# 排障（dsh-remote）

当前插件常见问题的快速排查：SSH 主机、凭据、远程工作区、镜像与 Agent 工具。一句话参考见 [详细参考的常见问题](reference.zh.md#常见问题--排查)。

## 远程工作区与宿主原生功能

**宿主原生文件预览显示的是本地镜像内容** —— 默认 `workspaceFilesRemote: true` 会让宿主原生 `workspaceFiles` 请求（预览、字节窗口、工作区文件列表）按会话绑定读取远端；只有把它设为 `false` 才会退回读取本地镜像。

**插件的文件树、编辑器、搜索页、Git 面板或终端不见了** —— 这些工作台功能已移除。请使用 Agent 的 `rw_*` 工具、宿主原生文件预览或你自己的 SSH 客户端；本地项目继续使用宿主原生工具。

**`@` 能列出远程文件，但宿主内置读文件工具打不开** —— 宿主内置读写工具面向本地文件系统（远程会话中是本地镜像），远程会话会拒绝普通写入工具修改镜像路径。远程内容请使用 `rw_read_file`、`rw_write_file`、`rw_edit`、`rw_exec`，或 `rw_download` / `rw_upload`。

**远程文件链接或 Markdown 预览打开了错误的一侧** —— SFTP 文件链接处理器只会在会话 cwd 确实位于已登记远程镜像中时接管，本地会话保持原生预览。原生工作区列表和预览在 `workspaceFilesRemote` 开启时读取远端来源。若链接仍失败，先确认会话 cwd 属于该镜像，再用 `rw_stat` / `rw_read_file` 检查远端路径。

**Agent 看不到远端 `AGENTS.md` / `CLAUDE.md`** —— 远程指令注入按会话生效，在工作区选择及 `rw_*` 文件访问后更新。离线机器会静默降级；重新连接后重试。这些文件直接从远端读取，而不是只看本地镜像。

**远程项目技能没有出现** —— 远端工作区的 `.dsh/skills`、`.agents/skills` 以及登录用户 HOME 下配置的用户级技能目录会被发现；写入、推送和 autoPush 会立即失效缓存，外部修改由只失效、不联网的刷新兜底。检查 `remoteUserSkillDirs` 与远端登录用户的 HOME。

## SSH 与认证

**主机指纹变了** —— 先在远端核验新指纹，再重新信任（参考中另有 `/remote forget-key`）。`hostKeyMode: 'verify'` 拒绝未知主机，`accept-new` 首次信任。

**报「认证失败」** —— 检查用户名、密码和私钥路径；加密私钥要填 Passphrase；主机要求 OTP/MFA 时勾选 `keyboardInteractive`。已保存密码不会回显到表单，密码框留空且显示已保存占位时表示保留原值。

**主机只允许 GSSAPI/Kerberos** —— 在设置 → 远程工作区把机器后端改为 `openssh`，并使用 `~/.ssh/config` 中具体的 Host 别名配合 `useSshConfig`；本机 `ssh` 会在 `kinit` 后完成登录，并遵循 `ProxyCommand`、`PKCS11Provider`、`Match` 等配置。命令行等价写法：`rw_connect(host="<alias>", useSshConfig=true, backend="openssh")`。

**`~/.ssh/config` 没有生效** —— 插件把 SSH 配置作为连接字段来源。保存主机会写入受管块（`# dsh-remote: managed`），也可以编辑 `~/.ssh/config` 后刷新；手写的同名 Host 块不会被覆盖。裸 `Host *` 只是兜底默认，不算点名主机。

**连不上内网机器 / 多级跳板** —— 配置跳板机（`proxy`），或用 `openssh` 后端配合 SSH 配置里的 `ProxyJump`；最多支持 8 级跳板。凭据不会跨跳板继承，每一跳可单独设置密钥或 agent。

**想把 docker 容器当工作区** —— 不需要容器专用代码。容器映射了 sshd 端口时，用跳板机方式连接 `127.0.0.1:<端口>`；没有暴露端口时，用 `openssh` 后端配合 `~/.ssh/config` 中的 `ProxyCommand`（例如 `docker exec -i <container> ...`）。Windows 上请让 `ProxyCommand` 保持为不含 shell 元字符的单条命令（Windows OpenSSH 不展开它），或把 SSH 可执行文件指向 Git Bash 的 `ssh.exe`。

**Tailscale SSH 的 `check` 模式** —— `ssh` 要求额外验证时，`rw_connect` 和 SSH 工具会直接返回 `https://login.tailscale.com/a/...` 批准链接而不是超时。打开链接批准后重试；远程会话中的 Agent 会把链接转交给你。

**tailcat 拨号失败** —— 检查 `tailcatAddress`（以及可选密钥/可执行文件）、远端是否运行 `tailcat serve <ssh-port>`，并确认地址已保密。该机器会自动切到 `openssh` 后端并以 tailcat 作为 `ProxyCommand`；请固定 tailcat CLI 版本。

## 凭据与设置

**密码会明文保存吗？** —— 默认 `credentialFallback: 'refuse'`：系统凭据存储失败时不保存密码、保留机器并报告失败，绝不降级为明文。设为 `'plain'` 才恢复带警告的旧回退。主动关闭加密是另一项独立设置。

**填了凭据却提示「No credentials」** —— 开启加密且安全存储不可用时，密码没有真正写入。修好凭据存储后重新保存，或用当前表单值点击「检测连接」验证。

**「检测连接」用哪个密码？** —— 使用当前表单值，留空的密码/私钥/passphrase 会沿用该机器已保存的值。打开设置页或刷新主机列表只读取本地配置，不登录任何主机；每次点击只探测这一台并显示耗时。

**报「SSH agent unavailable」** —— 机器开启 `useAgent`，但运行 DSH 的进程没有 agent socket（`SSH_AUTH_SOCK`）。先启动 agent 并带着它启动 DSH，或改为保存密码/私钥。

**主机设置打开慢或状态过期** —— 打开页面不会连接主机；离开页面会中止在途检测。每台机器独立绑定自己的工作区，不存在「当前远程机」。

## 沙箱与安全

**远程操作如何套用本地沙箱？** —— `remoteSandbox` 默认 `inherit`，在工具边界套用本地解析出的沙箱模式：`read-only` 拒绝远端写入和命令，`workspace-write` 把远端写入围在工作区根目录内，`danger-full-access` 全放行。拒绝沿用官方 `FS_SANDBOX_DENIED` 形状，升级权限提示仍可工作。这是**遏制，不是安全边界**：路径按字典比较，远端符号链接/TOCTOU 仍可能绕过，shell 以登录用户权限运行。只有接受这些限制时才设为 `remoteSandbox: 'off'`；硬边界必须在远端一侧部署。

**审计日志** —— `auditLog: true` 时，命令与文件操作追加到运行 DSH 主机的 `$DSH_HOME/remote-workspaces/audit.log`。设置页可预览，也可用本机程序打开；浏览器无法直接打开宿主机文件。

## 镜像与同步

**镜像里缺目录** —— 默认忽略规则跳过 `.git`、`node_modules` 等；编辑 `$DSH_HOME/remote-workspaces/.dsh-remote-ignore`（gitignore 语法）后重新 `rw_sync`。

**`rw_sync` / `rw_push` 报冲突** —— 两边都改过的文件会被跳过并列出，绝不静默覆盖；手动合并后重试，或传 `force=true`。同步完成只表示该次操作结束，不保证之后两端持续一致。

**文件太大或被跳过** —— `maxFileBytes` 限制读取、写入和同步（0 表示不限制）。单文件可用 `rw_download` / `rw_upload` 在上限内搬运；`rw_sync` 还有文件数和深度上限，达到时会标记 `TRUNCATED`。

**Windows 远端** —— 命令会自动探测 Git Bash；`config.shell` 可固定路径或设为 `native`。远端有 `pwsh` 时可启用 `persistentPowerShell: true`，在多次 `rw_exec` 间保留 PowerShell runspace。读取 GBK 文件请设置 `encoding: 'gbk'`。所有文件操作都走 SFTP。

## 更新与生命周期

**DSH 升级后插件消失了** —— DSH 兼容性检查跳过了整个 bundle；安装覆盖当前 DSH 版本的插件（见参考的 DSH 版本兼容性）。若自动更新仍在等待，在设置 → 远程工作区 → 插件偏好中查看进度、失败原因和重试操作。

**CLI 更新后旧服务仍在运行** —— 重启 DSH Web 并刷新浏览器，让宿主半与客户端半同时切换。运行中的服务版本与已安装版本不一致时，设置页会给出提示。

**断开后工具调用失败** —— 调用 `rw_disconnect` 释放该会话的连接池，再用 `rw_connect` 重连，重试前用 `rw_stat` 检查远端状态。其他机器的会话保留自己的连接。
