// The agent how-to for dsh-remote, registered as a virtual skill so agents can
// load it from the skill catalog. Injected prompt text points here instead of
// repeating the whole guide. The body is generic: no hosts, users, addresses
// or approval links.

/** Stable skill name agents load. */
export const HOWTO_SKILL_NAME = 'dsh-remote-howto'

const HOWTO_SKILL_DESCRIPTION =
  'How to work on remote machines with dsh-remote: which rw_* tool does what, connecting and Tailscale approval, '
  + 'LOCAL vs mirror-bound sessions, remote vs local desktop tools, long jobs, file sync, and what never to do.'

/** Markdown body; kept short enough to load in one read. */
export const HOWTO_SKILL_BODY = [
  '# Remote machines with dsh-remote',
  '',
  '## Which tool',
  '- Connect: `rw_machines` lists saved machines. `rw_connect(machineId=...)` or `rw_connect(host=..., username=...)`. Then `rw_pick_workspace(path=<absolute remote dir>)`, which creates the local mirror.',
  '- Commands: `rw_exec`. Use `run_in_background=true` for long jobs (see below).',
  '- Single files: `rw_read_file`, `rw_write_file`, `rw_edit`, `rw_append`, `rw_stat`, `rw_list_dir`, `rw_search`, `rw_mkdir`, `rw_move`, `rw_remove`, `rw_download`, `rw_upload`.',
  '- Whole trees: `rw_sync` pulls remote into the local mirror. `rw_push` uploads the mirror to the remote.',
  '- Shared directory: `rw_mount`. `direction="push"` shares a local directory into the remote. `direction="pull"` mounts a remote directory here. Mounts move files only; they never run commands.',
  '- Tunnel: `rw_tailcat(action="status")` shows the persistent SSH route. `action="renew"` extends it.',
  '- Status: `rw_info` shows the bound host, workspace, mirror and host-key state.',
  '',
  '## Connect flow',
  '1. Call `rw_machines`, then `rw_connect`.',
  '2. No saved username for the machine: ask the user which one to use, then save it. Do not guess names such as root.',
  '3. Tailscale check or approval link in the result: show the link once, pass the exact text to the user, say it needs approval, and stop. Ask the user to say when it is approved. Do not poll, probe or retry in a loop. After approval, retry `rw_connect` once.',
  '4. After connecting, `rw_pick_workspace`. Remote tools then work in a session bound to the mirror.',
  '',
  '## LOCAL vs mirror-bound sessions',
  '- A session with no mirror is LOCAL. It sees only the setup tools (`rw_machines`, `rw_connect`, `rw_pick_workspace`, `rw_tailcat`, `rw_mount`). `rw_exec` and the file tools are hidden there.',
  '- You cannot open a new session. Tell the user the mirror path that `rw_pick_workspace` printed, and ask them to open a session there. Or ask them to set `localTools` to `all`, which exposes the remote tools in this session.',
  '- Do not work around a hidden tool with raw ssh or scp.',
  '',
  '## Desktop tools',
  '- Bare `cu_*` tools (`cu_status`, `cu_screenshot`, `cu_mouse`, `cu_keyboard`, ...) drive THIS machine\'s desktop.',
  '- `cu_*_remote_access` tools drive the remote desktop only. Never mix the two in one task.',
  '',
  '## Long jobs',
  '- `rw_exec(run_in_background=true)` returns a jobId. Read output with `job_output` and stop with `job_kill`.',
  '- Background jobs need the DSH jobs service. A job ends at its timeoutMs.',
  '- A command that outlives timeoutMs is moved to a background job, unless `promoteOnTimeout=false` (then it is killed).',
  '',
  '## File sync',
  '- The local mirror is a copy. Auto-push may be on, so check `rw_info` before assuming. Upload explicitly with `rw_push` when needed.',
  '- Prefer the single-file tools for one file. Use `rw_sync` and `rw_push` for trees.',
  '- Built-in local file tools see only the mirror, which stays empty until `rw_sync`.',
  '',
  '## Never',
  '- Never run ssh, scp, sftp or rsync yourself, and never turn off host-key checking (`StrictHostKeyChecking=no`, `UserKnownHostsFile=/dev/null`). A guard in this plugin blocks those shell calls.',
  '- Never guess usernames or search shell history, cookies, keychains or credential files to get in.',
  '- Never probe LAN addresses, the tailnet CLI or login pages to get around an approval prompt.',
  '- Never print or copy tokens, bearer addresses or ticket values.',
  '- After two identical failures, stop. Report the exact error and ask the user.',
  '- Never use `rw_mount` to run commands.',
].join('\n')

/**
 * Register the how-to as a model-invocable virtual skill when the DSH skills
 * service exists. Inert otherwise. Registration uses the injected effect so
 * disposal follows the plugin lifecycle.
 *
 * @param {object} ctx - the plugin context (`inject`).
 */
export function registerHowtoSkill(ctx) {
  if (!ctx || typeof ctx.inject !== 'function') return
  ctx.inject(['skills'], (inner) => {
    const skills = typeof inner.get === 'function' ? inner.get('skills') : inner.skills
    if (typeof skills?.register !== 'function') return
    inner.effect(() => skills.register({
      name: HOWTO_SKILL_NAME,
      source: 'dsh-remote',
      description: HOWTO_SKILL_DESCRIPTION,
      whenToUse: 'Before the first remote tool call in a session, or when a remote tool refuses or asks for approval.',
      content: HOWTO_SKILL_BODY,
    }), 'dsh-remote.howto-skill')
  })
}
