# dsh-remote 测试与验收

本页说明当前仓库的测试边界与 CI 验收方式。插件只保留 SSH/SFTP 远程连接、工作区镜像、`rw_*` Agent 工具、设置页、目录选择器与会话标记；文件树、编辑器、搜索页、Git 面板、浏览器下载与终端工作台已经移除，相关回归由 `test/*-removed.test.js` 与 `test/fs-workbench-removed.test.js` 守住。

## 原则

- 测试只在 CI 运行；本地修改以静态检查和 CI 结果为准，不把本地跑测试当作发布证据。
- 真实宿主验收必须安装实际候选包：先 `npm pack` 打包，再用 `scripts/verify-release-package.mjs` 校验发布包内容，最后在隔离的 `$DSH_HOME` 与回环 SSH 环境中运行。
- 脚本化模型/回环 SSH 的验收不是真实模型或公网主机验收。验收说明必须区分宿主版本、native/PTC 模式和脚本化与真实执行范围。
- 测试不得读写贡献者真实 SSH 配置、真实机器注册表或用户 HOME 下的凭据；所有测试使用隔离临时目录与回环 SSH 测试服务。

## CI 静态与单元测试

`.github/workflows/ci.yml` 在 Ubuntu、Windows、macOS 三条系统线上运行：

1. `node --check lib/*.js`（所有源码语法检查）；
2. `node scripts/vendor-diff.mjs` 后核对 `lib/vendor/jsdiff` 无未提交差异；
3. `node check.mjs`（框架约束闸门）；
4. `node scripts/manual/check-e2e-ports.mjs`（防止手工 E2E 脚本硬编码端口冲突）；
5. `npm test`（`node --import ./test/setup-isolated.mjs --test`，并发运行 `test/` 下的测试）；
6. Ubuntu 上额外运行 `npm run test:coverage:gate`（`scripts/coverage-union.mjs` 合并 `lib/*.js` 覆盖率并执行总覆盖率/单文件门禁）；
7. Ubuntu 上运行 `scripts/boot-smoke.sh`，证明插件能在隔离 profile 中启动。

单元与集成测试覆盖：SSH/SFTP 连接池、注册表与凭据、ssh config 管理、镜像与同步冲突/取消、远程 sandbox 边界、路径与符号链接校验、路由矩阵与围栏、设置页与目录选择器渲染、Agent 工具参数与结果、远程指令/技能发现、自更新与发布包校验。`test/routes-e2e.test.js`、`test/routes-matrix.test.js`、`test/route-fence-hardening.test.js`、`test/local-workspace.test.js`、`test/fs-workbench-removed.test.js` 是路由与本地适配的主要回归集。

## Agent 与真实宿主验收

`.github/workflows/agent-acceptance.yml` 对每个 PR 运行真实宿主矩阵：

| DSH 版本 | Node | 模式 |
| --- | --- | --- |
| 0.2.0-rc.2 | 22 | native / PTC |
| 0.2.1-rc.5 | 24 | native / PTC |
| 0.2.2-rc.1 | 24 | native / PTC |
| 0.2.3-alpha.4 | 24 | native / PTC |
| 0.3.0-rc.1 / rc.2 / rc.3 | 24 | native / PTC |

每个组合都会执行：

- 打包并校验实际 npm 候选包，再安装对应版本的 DSH 与 peer 依赖；
- `test/compat.test.js`（在支持的宿主版本上验证真实兼容性门禁）；
- `test/it-agent-workspace.test.js`（真实宿主工具注册、SSH、SFTP 与编译）；
- `scripts/manual/agent-web-e2e.mjs`（真实 Web 会话、远程编译诊断、已应用 diff，native/PTC 均执行；DSH 0.2.0-rc.2 的 PTC 展示限制按测试预期处理）；
- `scripts/manual/environment-coexistence-e2e.mjs`（0.2.3-alpha.4 与 0.3.0-rc.1/rc.2/rc.3 上验证官方 SSH Environment 共存）；
- `scripts/manual/agent-local-write-web-e2e.mjs`（除 0.2.0-rc.2 外，验证本地写入被拒后改用远程工具并打开远端结果）；
- native 模式上的 `scripts/manual/auto-update-web-e2e.mjs` 与设置页/目录选择器浏览器验收；其中旧 CSS 恢复与 SSH 配置编辑器场景使用 `IT_SETTINGS_LEGACY_CSS=1`；
- 产物上传到 Actions artifacts，包含截图、Agent 事件与验收输出。

其他手工脚本（默认不阻断日常 PR，按改动范围选用）：`scripts/manual/rw-edit-atomic-e2e.mjs`、`scripts/manual/rename-overwrite-probe.mjs`、`scripts/manual/sftp-channel-count.mjs`、`scripts/manual/sftp-leak-probe.mjs`。

## 文档与页面守卫

- `test/readme-parity.test.js`：双份 README 与详细参考的章节骨架、配置表键集合、`rw_*` 工具清单、链接与徽章/社区链接一致；英文文档不得出现未翻译的大段中文。
- `test/docs-images.test.js`：文档引用的图片必须存在、为合理尺寸的 PNG，且页面图片不放大位图；站点配图必须来自当前仓库。
- `test/docs-i18n.test.js`：站点页面中文优先骨架、双语属性成对、语言切换只改写叶子节点、文档中的 `rw_*` 工具名与配置默认值必须与源码一致。
- `test/fs-workbench-removed.test.js`、`test/search-git-workbench-removed.test.js`、`test/remote-terminal-removed.test.js`、`test/client-workbench-removed.test.js`：被移除的工作台路由与客户端模块不得回归。

修改文档、路由或工具后，推送分支并等待 CI 与 Agent 验收全部通过；合并前检查 `gh pr checks <N>`，不要以单个静态步骤代替完整矩阵。
