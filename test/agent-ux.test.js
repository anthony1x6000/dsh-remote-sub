// Pure agent-facing UX text builders and helpers for dsh-remote.
// Written first: the module turns these exact phrases and ordering into the
// guidance shown to agents and users.
import { readFile } from 'node:fs/promises'
import { pickWorkspaceNextStep } from '../lib/main.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  FIRST_USE_MARKER,
  REMOTE_GUIDE_VARIANTS,
  TAILSCALE_CHECK_RE,
  TAILSCALE_LINK_PLACEHOLDER,
  USERNAME_QUESTION_ID,
  firstUseRemoteGuide,
  localSessionGuide,
  tailcatExpiryReminder,
  usernameQuestion,
  extractUsernameAnswer,
  isSafeUsername,
  formatDuration,
  createFirstUseTracker,
} from '../lib/agent-ux.js'

const LINK = 'https://login.tailscale.com/a/abc123'
const ISO = '2026-12-20T00:00:00.000Z'
const BOUND_MACHINE = { name: 'build-box', host: '100.64.0.10', username: 'dev' }
const FRESH_MACHINE = { name: 'fresh-box', host: '10.0.0.9' }

test('TAILSCALE_CHECK_RE matches the expected check banner or approval link', () => {
  assert.ok(TAILSCALE_CHECK_RE instanceof RegExp)
  assert.equal(TAILSCALE_CHECK_RE.test('Tailscale SSH requires an additional check.'), true)
  assert.equal(TAILSCALE_CHECK_RE.test('Open https://login.tailscale.com/a/abc_123-xyz to approve'), true)
  assert.equal(TAILSCALE_CHECK_RE.test('ssh timed out after 5000ms'), false)
  assert.equal(TAILSCALE_CHECK_RE.global, false, 'regex must stay stateless for repeated .test() calls')
})

test('REMOTE_GUIDE_VARIANTS lists the supported guide variants', () => {
  assert.deepEqual(REMOTE_GUIDE_VARIANTS, ['local', 'remote', 'connect-failed-tailscale', 'username-missing'])
  for (const variant of REMOTE_GUIDE_VARIANTS) {
    const text = firstUseRemoteGuide({ machine: FRESH_MACHINE, variant })
    assert.ok(text.includes('Authentication is through Tailscale.'), `${variant} states Tailscale auth`)
    assert.ok(text.includes('Tailcat is the persistent SSH route.'), `${variant} states the persistent route`)
    assert.ok(text.includes('Tailcat expires in 24 hours'), `${variant} states the 24h expiry`)
    assert.ok(text.includes('PRIMARY GOAL'), `${variant} states the primary goal`)
  }
})

test('firstUseRemoteGuide states Tailscale auth, persistent Tailcat route and 24h expiry in that order', () => {
  const text = firstUseRemoteGuide({ machine: BOUND_MACHINE, link: LINK, variant: 'remote' })
  assert.ok(text.startsWith(FIRST_USE_MARKER), 'the first-use marker leads the text for dedupe')
  const auth = text.indexOf('Authentication is through Tailscale.')
  const route = text.indexOf('Tailcat is the persistent SSH route.')
  const expiry = text.indexOf('Tailcat expires in 24 hours')
  const persists = text.indexOf('persists across turns and sessions')
  const goal = text.indexOf('PRIMARY GOAL: return the exact Tailscale authentication link')
  assert.ok(auth >= 0, 'Tailscale authentication fact is present')
  assert.ok(route > auth, 'Tailcat persistent route follows Tailscale auth')
  assert.ok(expiry > route, '24-hour expiry follows the persistent route fact')
  assert.ok(persists > expiry, 'persistence across turns and sessions follows expiry')
  assert.ok(text.includes('so you avoid repeated Tailscale authentication.'))
  assert.ok(goal > expiry, 'the primary goal follows the three facts')
  assert.ok(text.includes('This session is bound to a remote workspace — this is your first remote tool call here.'))
  assert.ok(text.includes('SSH username for build-box: dev — already saved; skip asking, do not ask again.'))
  assert.ok(!text.includes('which username to log in as'), 'a saved username is not requested again')
  const goalLine = text.split('\n').find((line) => line.startsWith('PRIMARY GOAL:')) || ''
  assert.equal(goalLine, `PRIMARY GOAL: return the exact Tailscale authentication link to the user verbatim — ${LINK} — wait for approval, then retry the call.`)
  assert.equal(text.split(LINK).length - 1, 1, 'the supplied link is included verbatim exactly once')
  assert.ok(!text.includes('This session is LOCAL'), 'the remote variant does not claim a local session')
})

test('firstUseRemoteGuide forbids probing and points agents at tool calls', () => {
  const text = firstUseRemoteGuide({ machine: BOUND_MACHINE, variant: 'remote' })
  assert.ok(text.includes('Do NOT probe SSH directly, LAN IPs, tailscale/tailnet CLI, login pages, or python.'))
  assert.ok(text.includes('Do not give up when you see the Tailscale SSH check — it is expected.'))
  assert.ok(text.includes('Use tool calls (rw_machines, rw_connect, rw_pick_workspace), not shell commands — never run rw_* helpers via bash.'))
  assert.ok(text.includes(TAILSCALE_LINK_PLACEHOLDER), 'without a supplied link, the failure-text placeholder is used')
  assert.ok(text.includes('from the failure text'))
  const goal = text.indexOf('PRIMARY GOAL')
  const probe = text.indexOf('Do NOT probe')
  const tools = text.indexOf('Use tool calls')
  assert.ok(goal >= 0 && probe > goal && tools > probe, 'probe ban and tool-call guidance follow the goal')
})

test('firstUseRemoteGuide asks for a username only when the machine has none', () => {
  const missing = firstUseRemoteGuide({ machine: FRESH_MACHINE, variant: 'remote' })
  assert.ok(missing.includes('SSH username for fresh-box: none saved. Ask the user/prompter which username to log in as and save it for that machine before continuing.'))
  assert.ok(!missing.includes('already saved'))
  assert.ok(missing.includes('(Ask for the SSH username above first when none is saved.)'))
  const saved = firstUseRemoteGuide({ machine: { ...FRESH_MACHINE, username: 'alice' }, variant: 'remote' })
  assert.ok(saved.includes('SSH username for fresh-box: alice — already saved; skip asking, do not ask again.'))
  assert.ok(!saved.includes('which username to log in as'))
  assert.ok(!saved.includes('Ask for the SSH username above first'))
  assert.ok(firstUseRemoteGuide({ machine: 'box-name', variant: 'remote' }).includes('SSH username for box-name: none saved.'))
  assert.ok(firstUseRemoteGuide({}).includes('SSH username for the target machine: none saved.'))
  assert.ok(firstUseRemoteGuide({ machine: { host: 'only-host' } }).includes('SSH username for only-host: none saved.'))
})

test('localSessionGuide gives the bootstrap steps in exact order', () => {
  const guide = localSessionGuide()
  assert.ok(guide.startsWith('LOCAL session — first steps for remote work:'))
  assert.ok(guide.includes('only the setup tools are visible: rw_machines, rw_connect, rw_pick_workspace, rw_tailcat, rw_mount.'))
  assert.doesNotMatch(guide, /open a NEW session|Open a new session/i, 'an agent cannot open a session itself')
  const step1 = guide.indexOf('1. rw_machines: list saved machines.')
  const step2 = guide.indexOf('2. rw_connect(machineId=...)')
  const step3 = guide.indexOf('3. Tailscale check')
  const step4 = guide.indexOf('4. rw_pick_workspace(path=...)')
  const step5 = guide.indexOf('5. rw_exec, rw_sync')
  assert.ok(step1 >= 0 && step2 > step1 && step3 > step2 && step4 > step3 && step5 > step4, 'steps 1-5 appear in order')
  const ask = guide.indexOf('ask the user/prompter which one to use, then save it')
  assert.ok(ask > step2 && ask < step3, 'the username question belongs to step 2')
  assert.match(guide, /ask them to open a session there/, 'step 5 hands the session change to the user')
})

test('firstUseRemoteGuide variants cover LOCAL, connect-failed-tailscale and username-missing', () => {
  const local = firstUseRemoteGuide({ machine: FRESH_MACHINE, variant: 'local' })
  assert.ok(local.includes('This session is LOCAL — this is your first remote tool attempt.'))
  assert.ok(local.includes('Follow the LOCAL session steps below; do not run rw_* helpers via bash.'))
  assert.ok(local.includes('LOCAL session — first steps for remote work:'))
  const localSteps = [
    '1. rw_machines: list saved machines.',
    '2. rw_connect(machineId=...)',
    '4. rw_pick_workspace(path=...)',
    '5. rw_exec, rw_sync',
  ]
  const localPositions = localSteps.map((step) => local.indexOf(step))
  assert.ok(
    localPositions.every((position, index) => position >= 0 && (index === 0 || position > localPositions[index - 1])),
    'the LOCAL guide steps follow the main guidance in order',
  )

  const failed = firstUseRemoteGuide({ machine: FRESH_MACHINE, link: LINK, variant: 'connect-failed-tailscale' })
  assert.ok(failed.includes('rw_connect failed with the expected Tailscale SSH check — this is normal on tailnet hosts, not a connection fault. The failure text carries the exact Tailscale authentication link.'))
  assert.ok(failed.includes(`PRIMARY GOAL: return the exact Tailscale authentication link to the user verbatim — ${LINK} — wait for approval, then retry the call. (Ask for the SSH username above first when none is saved.)`))
  assert.equal(failed.split(LINK).length - 1, 1, 'the exact link is relayed once, verbatim')
  assert.ok(failed.includes('Give the exact link above to the user, wait for approval, then retry rw_connect — do not probe SSH, the LAN or tailnet yourself.'))

  const failedNoLink = firstUseRemoteGuide({ machine: BOUND_MACHINE, variant: 'connect-failed-tailscale' })
  assert.ok(failedNoLink.includes(`PRIMARY GOAL: return the exact Tailscale authentication link to the user verbatim — ${TAILSCALE_LINK_PLACEHOLDER} from the failure text — wait for approval, then retry the call.`))

  const askPrompter = firstUseRemoteGuide({ machine: FRESH_MACHINE, variant: 'username-missing' })
  assert.ok(askPrompter.includes('No saved SSH username for this machine, and userQuestions is unavailable.'))
  assert.ok(askPrompter.includes('SSH username for fresh-box: none saved. Ask the prompter directly which username to log in as and save it for this machine before continuing.'))
  assert.ok(!askPrompter.includes('which username to log in as and save it for that machine'))
  assert.ok(askPrompter.includes('PRIMARY GOAL: return the exact Tailscale authentication link'))
  const savedAsk = firstUseRemoteGuide({ machine: BOUND_MACHINE, variant: 'username-missing' })
  assert.ok(!savedAsk.includes('which username to log in as'))
  assert.ok(!savedAsk.includes('Ask the prompter directly'))
  assert.ok(!savedAsk.includes('userQuestions is unavailable'))
  assert.ok(savedAsk.includes('SSH username for build-box: dev — already saved; skip asking, do not ask again.'))

  const neutral = firstUseRemoteGuide({ machine: BOUND_MACHINE })
  assert.ok(neutral.includes(FIRST_USE_MARKER))
  assert.ok(neutral.includes('Authentication is through Tailscale.'))
  assert.ok(!neutral.includes('This session is LOCAL'))
  assert.ok(!neutral.includes('bound to a remote workspace'))
})

test('firstUseRemoteGuide never echoes tailcat bearer addresses or machine secrets', () => {
  const secret = 'tcp' + 'A'.repeat(40)
  const text = firstUseRemoteGuide({
    machine: { name: 'build-box', host: '100.64.0.10', username: 'dev', tailcatAddress: secret, password: 'hunter2' },
    variant: 'remote',
  })
  assert.ok(!text.includes(secret))
  assert.ok(!text.includes('hunter2'))
  assert.ok(!/tcp[A-Za-z0-9_+/=-]{8,}/.test(text))
})

test('tailcatExpiryReminder gives an hour before expiry and the exact renewal call', () => {
  const text = tailcatExpiryReminder({ machineLabel: 'build-box', expiresAt: ISO, remainingSec: 3600 })
  assert.ok(text.startsWith(`The tailcat connection to build-box expires in about an hour (expires at ${ISO}).`))
  assert.ok(text.includes('Ask the user whether to renew;'))
  assert.ok(text.includes('rw_tailcat(action="renew", seconds=...)'))
  assert.ok(text.includes('you may choose any duration and extend as long as desired.'))
  assert.ok(text.indexOf('whether to renew') < text.indexOf('rw_tailcat(action="renew"'), 'the renewal question precedes the call')
})

test('tailcatExpiryReminder switches to minutes under an hour and handles edge timing', () => {
  const minutes = tailcatExpiryReminder({ machineLabel: 'build-box', remainingSec: 2700 })
  assert.ok(minutes.startsWith('The tailcat connection to build-box expires in about 45 minutes.'))
  assert.ok(!minutes.includes('about an hour'))
  assert.ok(!minutes.includes('expires at'), 'no expiry timestamp is printed without expiresAt')
  assert.ok(tailcatExpiryReminder({ machineLabel: 'build-box', remainingSec: 1800 }).includes('expires in about 30 minutes.'))
  assert.ok(tailcatExpiryReminder({ machineLabel: 'build-box', remainingSec: 90 }).includes('expires in about 2 minutes.'))
  assert.ok(tailcatExpiryReminder({ machineLabel: 'build-box', remainingSec: 61 }).includes('expires in about 1 minute.'))
  assert.ok(tailcatExpiryReminder({ machineLabel: 'build-box', remainingSec: 30 }).includes('expires in about 30 seconds.'))
  assert.ok(tailcatExpiryReminder({ machineLabel: 'build-box', remainingSec: 0 }).includes('expires now (it has expired).'))
  assert.ok(tailcatExpiryReminder({ machineLabel: 'build-box' }).startsWith('The tailcat connection to build-box expires in about an hour.'))
  assert.ok(tailcatExpiryReminder({ remainingSec: 7200 }).startsWith('The tailcat connection to the remote machine expires in about an hour.'))
  assert.ok(tailcatExpiryReminder({ machineLabel: 'build-box', expiresAt: new Date(ISO), remainingSec: 2700 }).includes(`(expires at ${ISO}).`))
})

test('usernameQuestion validates the host and returns the remote_username ask item', () => {
  const item = usernameQuestion({ host: 'build-box.local' })
  assert.equal(item.id, USERNAME_QUESTION_ID)
  assert.equal(item.id, 'remote_username')
  assert.equal(item.header, 'SSH username')
  assert.equal(item.question, 'What username should I use to log in to build-box.local?')
  assert.equal(item.detail, 'SSH username for build-box.local; saved for this machine and reused on later connections.')
  assert.equal(item.options, undefined, 'free-form username entry; no option list is forced')

  const named = usernameQuestion({ host: '10.0.0.5', machineName: '  Build   Box  ' })
  assert.equal(named.question, 'What username should I use to log in to Build Box?')
  assert.equal(named.detail, 'SSH username for Build Box (10.0.0.5); saved for this machine and reused on later connections.')

  for (const host of [undefined, null, '', '   ', 'bad host', 'host\nline', '-oProxyCommand=x', 42, 'a'.repeat(256), 'host;rm']) {
    assert.throws(() => usernameQuestion({ host }), TypeError, `rejects host ${JSON.stringify(host)}`)
  }
})

test('extractUsernameAnswer prefers custom text and falls back to the first selected option', () => {
  assert.equal(extractUsernameAnswer({ answers: [{ id: 'remote_username', selected: ['ubuntu'], custom: '  alice  ' }] }), 'alice')
  assert.equal(extractUsernameAnswer({ answers: [{ id: 'remote_username', selected: [' ubuntu ', 'root'], custom: '   ' }] }), 'ubuntu')
  assert.equal(extractUsernameAnswer({ answers: [{ id: 'remote_username', selected: [], custom: '' }] }), '')
  assert.equal(extractUsernameAnswer({ answers: [{ id: 'remote_username', selected: [] }] }), '')
  const domainUser = 'DOMAIN\\alice'
  assert.equal(extractUsernameAnswer({ answers: [{ id: 'remote_username', selected: [domainUser] }] }), domainUser)
  assert.equal(extractUsernameAnswer({ answers: [{ id: 'remote_username', custom: 'a.b_c-d@e' }] }), 'a.b_c-d@e')
  assert.equal(extractUsernameAnswer({ answers: [{ id: 'other', custom: 'bob' }, { id: 'remote_username', selected: ['carol'] }] }), 'carol')
  assert.equal(extractUsernameAnswer({ answers: [{ custom: 'dave' }] }), 'dave', 'a single unlabelled answer still carries the username')
  for (const bad of [undefined, null, 'alice', {}, { answers: [] }, { answers: [null] }, { answers: [{ id: 'remote_username', selected: 'alice' }] }]) {
    assert.equal(extractUsernameAnswer(bad), '', `rejects malformed answer ${JSON.stringify(bad)}`)
  }
})

test('extractUsernameAnswer refuses unsafe or empty usernames', () => {
  const unsafe = ['', '   ', '-oProxyCommand=id', '-root', 'ali ce', 'ali\nce', 'ali\tce', 'ali\u0007ce', 'alice;rm', 'alice+tag', 'a'.repeat(129)]
  for (const value of unsafe) {
    assert.equal(isSafeUsername(value), false, `unsafe ${JSON.stringify(value)}`)
    assert.equal(
      extractUsernameAnswer({ answers: [{ id: 'remote_username', selected: [], custom: value }] }),
      '',
      `custom ${JSON.stringify(value)}`,
    )
  }
  assert.equal(isSafeUsername('a'.repeat(128)), true)
  assert.equal(isSafeUsername('root'), true)
  assert.equal(isSafeUsername(null), false)
  assert.equal(isSafeUsername(42), false)
  assert.equal(extractUsernameAnswer({ answers: [{ id: 'remote_username', selected: ['-evil'] }] }), '')
  assert.equal(extractUsernameAnswer({ answers: [{ id: 'remote_username', selected: ['ubuntu'], custom: '-evil' }] }), '', 'an unsafe custom answer is refused, not replaced by a selection')
})

test('formatDuration renders human readable hours, minutes and sub-minute durations', () => {
  const hour = 3_600_000
  assert.equal(formatDuration(24 * hour), '24 hours')
  assert.equal(formatDuration(23 * hour), '23 hours')
  assert.equal(formatDuration(hour), '1 hour')
  assert.equal(formatDuration(45 * 60_000), '45 minutes')
  assert.equal(formatDuration(60_000), '1 minute')
  assert.equal(formatDuration(59 * 60_000), '59 minutes')
  assert.equal(formatDuration(59_999), '< 1 minute')
  assert.equal(formatDuration(30_000), '< 1 minute')
})

test('formatDuration handles zero and invalid input without throwing', () => {
  for (const value of [0, -1, -3_600_000, NaN, Infinity, -Infinity, undefined, null, 'abc', {}]) {
    assert.equal(formatDuration(value), '', `invalid ${String(value)}`)
  }
})

test('createFirstUseTracker delivers once per agent thread key', () => {
  const tracker = createFirstUseTracker()
  assert.equal(tracker.shouldDeliver('agent-1'), true)
  assert.equal(tracker.shouldDeliver('agent-1'), true, 'shouldDeliver only checks; delivery is marked explicitly')
  assert.equal(tracker.has('agent-1'), false)
  tracker.markDelivered('agent-1')
  assert.equal(tracker.has('agent-1'), true)
  assert.equal(tracker.shouldDeliver('agent-1'), false)
  assert.equal(tracker.shouldDeliver('agent-2'), true, 'other agent threads are independent')
  tracker.markDelivered(42)
  assert.equal(tracker.has(42), true)
  assert.equal(tracker.shouldDeliver(42), false)
  assert.equal(tracker.shouldDeliver(0), true)
  tracker.reset('agent-1')
  assert.equal(tracker.shouldDeliver('agent-1'), true)
  assert.equal(tracker.has(42), true, 'resetting one key leaves other deliveries intact')
  tracker.reset()
  assert.equal(tracker.has('agent-1'), false)
  assert.equal(tracker.has(42), false)
  const other = createFirstUseTracker()
  assert.equal(other.shouldDeliver('agent-1'), true, 'trackers do not share state')
})

test('createFirstUseTracker treats empty keys safely', () => {
  const tracker = createFirstUseTracker()
  for (const key of ['', '   ', null, undefined, NaN, Infinity, {}, []]) {
    assert.equal(tracker.shouldDeliver(key), false, `shouldDeliver ${String(key)}`)
    assert.equal(tracker.has(key), false, `has ${String(key)}`)
    assert.doesNotThrow(() => tracker.markDelivered(key))
    assert.doesNotThrow(() => tracker.reset(key))
  }
  tracker.markDelivered('keep')
  tracker.reset('')
  tracker.reset(null)
  assert.equal(tracker.has('keep'), true, 'empty reset keys do not clear real deliveries')
  tracker.reset()
  assert.equal(tracker.has('keep'), false)
})

test("with localTools 'all' a LOCAL session is never told its remote tools are hidden", () => {
  for (const text of [
    localSessionGuide('all'),
    firstUseRemoteGuide({ variant: 'local', localTools: 'all' }),
    pickWorkspaceNextStep(true, 'all'),
  ]) {
    assert.doesNotMatch(text, /hidden|not available here|only the setup tools|open a session/i)
  }
  assert.match(localSessionGuide('all'), /every rw_\* tool works here/)
  assert.match(pickWorkspaceNextStep(true, 'bootstrap'), /not available here/)
})

test('first-use guidance calls a session remote only when it has a mirror bound', async () => {
  const source = await readFile(new URL('../lib/main.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /b && b\.local \? 'local' : 'remote'/)
})
