# Publish Guide — dsh-remote

Current product: an **SSH remote box for Agents** in DeepSeek Harness (host and
credential management, remote workspace picker, mirrors and 21 `rw_*` tools
over SSH/SFTP). This is **not** the early “print SSH tunnel commands” plugin.

## 0. Automated release (preferred)

Push a tag whose name matches `package.json` (`vX.Y.Z`) and
`.github/workflows/release.yml` does the rest: full gates on a script-free
tree, `npm publish --provenance`, GitHub Release from the CHANGELOG section,
and a real install check of the published tarball.

One-time setup: repo secret `NPM_TOKEN` (Granular Access Token, Bypass-2FA,
publish on dsh-remote). The manual path below stays as the fallback and as the
documentation of what the pipeline does.

## 1. Version and changelog

Bump `package.json` and lockfile `version`, synchronize `CLIENT_VERSION` in
`lib/client.js` (checked by `test/client-lifecycle.test.js`), add a section to `CHANGELOG.md`, keep
`README.md` (Chinese, the repository front page) and `README.en.md` (English)
in sync (tool list, config table, Desktop notes). `README.zh.md` is a redirect
stub kept only for old external links — do not put content in it.

## 2. Checks

```bash
for f in lib/*.js; do node --check "$f"; done
node check.mjs
npm test
# Proves the PREVIOUS release's updater can install this candidate completely
# (the #126 half-updated-tree class). Installs npm `latest` into a scratch dir
# and drives ITS updater against the packed candidate — run it BEFORE publish,
# while latest still names the version users would update FROM.
node scripts/verify-self-update.mjs
```

Optional: `scripts/boot-smoke.sh` if a desktop harness is installed.

## 3. Publish to npm

**自本分支起，发布包不再内置 `bundleDependencies`（`ssh2` 及其硬依赖闭包）。**
从 GitHub 安装（`github:...#main`）时 pnpm 只拿到仓库内容，bundled 的
`node_modules/ssh2` 并不存在，而 pnpm 又会跳过 bundled 依赖的安装——插件首次
加载直接报 `ERR_MODULE_NOT_FOUND: ssh2`。现在 `ssh2` 和普通依赖一样从 registry
安装。构建脚本是否运行由宿主 profile 的 `pnpm-workspace.yaml` 决定（DSH 的插件
管理器会列出待批项）。`ssh2` 的安装脚本只编译**可选**原生 crypto 绑定，纯 JS
路径即可工作，因此也可以在 profile 里把 `ssh2` / `cpu-features` 的
`allowBuilds` 设为 `false`。

发布前不再需要为打包而准备无原生产物的依赖树——`node_modules` 不进入 tarball：

```bash
npm publish                    # Granular Access Token with Bypass-2FA (npm 2026 policy)
```

GitHub: tag `vX.Y.Z` and use the CHANGELOG section as the release notes — do not
retype it. Extract it mechanically so the Release and the CHANGELOG cannot drift:

```bash
node scripts/extract-release-notes.mjs 0.8.36 > /tmp/notes.md
gh release create v0.8.36 --title "0.8.36 — <short title>" --notes-file /tmp/notes.md
```

Then confirm all three places agree:

```bash
node scripts/check-releases.mjs      # tag <-> GitHub Release <-> npm tarball
```

**Do not treat a tarball 404 (or `npm view` failing) right after publishing as a
failure.** The registry packument can list the new version and move `latest`
while the CDN still 404s the tarball, which makes `npm install <pkg>@<ver>` report
`ETARGET: No matching version found`. Wait for the artifact, then verify for real:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://registry.npmjs.org/dsh-remote/-/dsh-remote-<ver>.tgz
npm install dsh-remote@<ver>   # in a scratch dir: the authoritative check
```

## 4. Topics / discovery

Repo **About → Topics**:

```
dsh-plugin  deepseek-harness  remote  ssh  tunnel  plugin
```

README references the real `docs/shots/workspace-picker-browse.png` through an absolute raw GitHub URL
so GitHub and npm can both render it. Repository social-preview configuration is separate.

## 5. Install blurb (awesome lists)

```markdown
## dsh-remote

Remote-work assistant for DeepSeek Harness: connect to SSH machines, pick a
remote workspace, and let the agent operate there (list/read/edit/exec/sync)
without exposing the harness on `0.0.0.0`.

- **Repo**: https://github.com/flymysql/dsh-remote
- **npm**: https://www.npmjs.com/package/dsh-remote
- **Install**: `dsh plugin add dsh-remote`
```


## Stable release acceptance

Publishing a stable version requires successful Linux/macOS/Windows checks on Node 22 and 24, coverage gates, and the isolated Agent/Web acceptance workflow. DSH 0.2.2 acceptance runs on Node 24 because that host requires ≥24.9. Native and PTC cases use an actual Agent loop, SSH/SFTP, compiler and browser; the scripted adapter is explicitly identified. Live-model validation must be recorded separately with `IT_AGENT_REAL_MODEL=1` and an environment-injected API key. Do not count an environment-blocked run as passed.

The release workflow now waits for those jobs before publishing. Stable versions use npm `latest`; prereleases use `next` and a GitHub prerelease. `scripts/release-channel.mjs` owns that decision. A release candidate is not a stable product declaration.

Pack from a script-free dependency tree and inspect the actual archive:

```sh
npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund
node scripts/prepare-npm-readme.mjs # on the isolated publish staging tree
npm pack --ignore-scripts
node scripts/verify-release-package.mjs dsh-remote-<version>.tgz
node scripts/verify-self-update.mjs --tarball dsh-remote-<version>.tgz
```

The package gate rejects platform-specific `.node` build output, application credentials and local/test fixtures. Known public protocol keys bundled by upstream ssh2 are permitted. The update gate checks both upgrade from npm latest and rollback to it. In a proxy-restricted Node 24 cloud session, use its inherited proxy settings and `NODE_USE_ENV_PROXY=1` for standalone network checks.

Before stable publication, update the bilingual READMEs, changelog, migration guide, homepage and current screenshots under `docs/shots/`. README images use absolute raw GitHub URLs so npm renders the same assets. Publish repository content before npm, then verify those public URLs, the npm README/version and the release artifact. Follow [SUPPORT.md](SUPPORT.md) and the contributor guide for community routes; discussion templates only apply after matching categories are enabled on GitHub.

`package.json.readme` is body text, not a filename. npm may also select `README.zh.md` (the compatibility redirect) when multiple localized files exist. The workflow fills the complete canonical `README.md` body in its disposable publish tree before packing; do not hand-maintain a duplicate body in the source manifest. Verify the public registry README after publication.
