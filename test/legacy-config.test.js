// A profile config written for an older release can still carry keys whose
// features were removed (telemetry, memory, tui*, webAttach*). Booting must
// ignore them instead of throwing, so an upgrade needs no manual config edit.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHost } from './harness/plugin-host.js'

const LEGACY_CONFIG = {
  telemetry: false,
  memory: {
    enabled: false, hubDir: '/tmp/old-hub', gitRemote: 'origin', autoSync: false,
    autoRecall: false, recallLimit: 3, syncMachineScope: true, denyPatterns: ['x'], digestSuggestAfter: 0,
  },
  tui: false,
  tuiProviderListRecent: false,
  tuiProviderRecentLimit: 3,
  tuiAutoSwitchWorkspace: false,
  tuiLang: 'en',
  webAttachPortStart: 3088,
  webAttachCommand: 'dsh',
  webAttachDshHome: '/tmp/old-dsh-home',
  webAttachWaitSeconds: 45,
}

test('legacy config keys from removed features are ignored at boot', async () => {
  const host = await createHost({ config: LEGACY_CONFIG })
  try {
    assert.equal(host.tools.size, 23, 'the reduced tool surface still registers')
    assert.ok(host.routes.has('/dsh-remote/status'), 'the plugin booted its routes')
    for (const gone of ['/dsh-remote/telemetry', '/dsh-remote/web-attach']) {
      assert.equal(host.routes.has(gone), false, `${gone} stays removed even when its old config key is present`)
    }
  } finally {
    await host.dispose()
  }
})
