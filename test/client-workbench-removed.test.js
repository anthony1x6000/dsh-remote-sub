// The plugin is a remote-host bridge, not an IDE. These pins keep the optional
// workbench UI (remote explorer/editor/git/search/terminal and the core file
// viewer takeover) from creeping back into the client bundle.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountClient } from './harness/render.js'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

test('client bundle carries no remote workbench components or registrations', () => {
  for (const symbol of [
    'RemoteWorkspaceSearch', 'RemoteExplorerTab', 'RemoteFileTab', 'RemoteGitTab',
    'registerSidebarIntegration', 'registerNativeSidebar', 'routeWorkspaceFiles',
    'useRemoteTerminal', 'RemoteTurnChanges', 'installRemoteTurnChanges',
    'NativeExplorer', 'NativeFile', 'NativeRemoteLink', 'NativeChanges',
    'explorerAutoOpenPreference', 'updateExplorerAutoOpenPreference',
    'MarkdownText', 'TAB_EXPANDED_META', 'remoteExpanded',
  ]) {
    assert.ok(!source.includes(symbol), `removed workbench surface returned: ${symbol}`)
  }
  for (const endpoint of [
    '/dsh-remote/read', '/dsh-remote/write', '/dsh-remote/search',
    '/dsh-remote/download', '/dsh-remote/explorer-auto-open', '/dsh-remote/workspace-context',
  ]) {
    assert.ok(!source.includes(endpoint), `client must not call removed workbench endpoint: ${endpoint}`)
  }
})

test('dead workbench locale entries and styles stay stripped', () => {
  for (const prefix of ["'changes.", "'workspaceSearch.", "'local.", "'sync."]) {
    assert.ok(!source.includes(prefix), `dead workbench locale prefix returned: ${prefix}`)
  }
  for (const key of [
    "'workbench.savedWithDraft'", "'workbench.openTerminal'", "'explorer.emptyFolder'",
    "'file.linkUnresolved'", "'file.discardConfirm'", "'file.mixedEol'", "'file.markdown.footnotes'",
    "'project.folder'", "'picker.mirroring'", "'picker.selectDir'", "'picker.star'", "'picker.feedback'",
    "'settings.updateManual'", "'settings.delFail'", "'settings.addFail'", "'common.refresh'",
  ]) {
    assert.ok(!source.includes(key), `dead workbench locale returned: ${key}`)
  }
  for (const css of [
    'dsh-rw-search-', 'dsh-rw-git', 'dsh-rw-tree-', 'dsh-rw-code-',
    'dsh-rw-file-status', 'dsh-rw-line-flash', 'dsh-rw-row-meta', 'dsh-rw-settings-check',
  ]) {
    assert.ok(!source.includes(css), `dead workbench style returned: ${css}`)
  }
})

test('mounting the client registers only settings, picker, session marks and tool cards', () => {
  let tabRegistrations = 0
  let sidebarTabs = 0
  const sidebarRight = { mounted: { getSnapshot: () => 's' }, openTab() {}, openTabIn() {} }
  const originalOpenTab = sidebarRight.openTab
  const ui = mountClient({
    services: {
      betterSidebar: {
        registerTab() { tabRegistrations++; return () => {} },
        subscribeState() { return () => {} },
        getSnapshot: () => ({ sessionId: 's' }),
      },
      sidebarRightTabs: { register() { sidebarTabs++; return () => {} } },
      sidebarRight,
      webTerminals: { launchShells() {} },
    },
  })
  try {
    assert.ok(!ui.registered.has('sidebar.right.pane.tab'), 'no native right-pane workbench bodies')
    assert.ok(!ui.registered.has('key:dsh-remote/explorer'), 'no remote explorer tab')
    assert.ok(!ui.registered.has('key:dsh-remote/file'), 'no remote file viewer tab')
    assert.ok(ui.registered.has('settings.section'), 'settings page stays')
    assert.ok(ui.registered.has('conversation.hero.workspace.directoryFlow'), 'directory picker stays')
    assert.ok(ui.registered.has('sidebar.session.row.leading'), 'session mark stays')
    assert.ok(ui.registered.has('conversation.session.header.utilities'), 'session/execution chips stay')
    assert.ok(ui.registered.has('key:rw_exec'), 'tool card stays')
    assert.equal(tabRegistrations, 0, 'better-sidebar gets no tab')
    assert.equal(sidebarTabs, 0, 'native right sidebar gets no tab types')
    assert.equal(sidebarRight.openTab, originalOpenTab, 'workspace-files routing does not wrap the sidebar')
  } finally {
    ui.dispose()
  }
})
