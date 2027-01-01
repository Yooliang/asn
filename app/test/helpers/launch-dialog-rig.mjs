import { Vue, answers, listHtml, settle, win } from './list-page-rig.mjs'
import { waitFor } from './wait-for.mjs'

export const FAR = 'n_bbbb2222'
const now = () => new Date().toISOString()
const idOf = who => `p_${Buffer.from(who).toString('hex').padEnd(20, '0').slice(0, 20)}`
export const roster = { live: [], away: [] }
const row = (id, label, live, away) => ({
  id, name: label, kind: 'claude', machine: '電腦', last_seen_at: now(), created_at: now(), archived_keys: [],
  offline_agents: away.map(a => ({ name: a, engine: 'claude', partner_id: idOf(`old${a}`) })),
  agents: live.map(a => ({ name: a, status: 'idle', engine: 'claude', partner_id: idOf(a) })),
  asn: [{ window_name: 'ASN', status: 'online', version: '0.4.24' }],
})
const profiles = [{ id: 'claude', label: 'Claude', engine: 'claude' }, { id: 'gemini', label: 'Gemini', engine: 'gemini' }]
const machine = (node, label) => ({ node, name: label, platform: 'linux', online: true, launcher: { profiles, cwd_allow: ['/work/a'] } })
export const sent = []
Object.assign(answers, {
  relay_list: () => ({ members: [row('self', '這台', roster.live, roster.away), row(FAR, '書房', [], [])] }),
  relay_launchers: () => ({ machines: [machine('self', '這台'), machine(FAR, '書房')], launches: [] }),
  relay_send: a => { sent.push(a); return { ok: true, id: `m${sent.length}` } },
  ai_cli_detect: () => ({ tools: [{ id: 'claude', installed: true, binary_found: true, path: '/x/claude' }, { id: 'codex', installed: true, binary_found: true, path: '/x/codex' }] }),
  launch_cwd_candidates: () => ['/work/a', '/work/b'],
  bridge_status: () => ({ enabled: true, running: true, term_server: true, term_server_active: true }),
})

export const pd = await import('../../ui/pages/list/partner-dialog.mjs')
export const page = await import('../../ui/pages/list/core-roster.mjs')
export const ls = await import('../../ui/pages/list/launch-state.mjs')
const at = await import('../../ui/pages/list/ads-terms.mjs')
await import('../../ui/pages/list/buddy-menu.mjs')
const kit = await import('../../ui/lib/core/ui-kit.mjs')
const { AsnDialog } = await import('../../ui/lib/core/dialog.mjs')
const { AsnLaunchStage } = await import('../../ui/parts/launch-stage.mjs')
const { AsnChoiceCard } = await import('../../ui/parts/choice-card.mjs')
const { LAUNCH_ACTION_TEXT } = await import('../../ui/lib/launch/launch-stage.mjs')
export const dlg = pd.partnerDlg

export async function openRig(t) {
  const alive = setInterval(() => {}, 1000).ref()
  await page.core.start().catch(() => {})
  const template = listHtml.match(/<asn-dialog v-if="partnerDlg.open"[\s\S]*?<\/asn-dialog>/)[0].replaceAll('&amp;', '&')
  const box = win.document.body.appendChild(win.document.createElement('div'))
  const app = Vue.createApp({ components: { ...kit, AsnDialog, AsnLaunchStage, AsnChoiceCard }, setup: () => ({ ...pd, ...at, launchDeviceRows: pd.launchDeviceRowsList, launchDisableReason: pd.launchDisableReasonFor, LAUNCH_DEVICES_TEXT: { none: '' }, rosterGap: null, selfNode: 'self', PARTNER_NAME_MAX: 60, CWD_EMPTY_HINT: '', LAUNCH_ACTION_TEXT }), template })
  app.mount(box)
  t.after(() => { clearInterval(alive); app.unmount(); box.remove() })
  await ls.refreshCliTools()
  await ls.refreshLaunchers()
  await settle()
}

const $ = sel => win.document.querySelector(sel)
export const button = head => [...win.document.querySelectorAll('.partner-dlg button')].find(b => b.textContent.trim().startsWith(head))
export async function press(...heads) {
  for (const head of heads) {
    const b = button(head)
    if (!b || b.disabled) throw new Error(`按不到「${head}」：${$('.partner-dlg')?.textContent.replace(/\s+/g, ' ')}`)
    b.click()
    await settle()
  }
}
export const field = label => $(`.partner-dlg [aria-label="${label}"]`)
export async function fill(label, value, event = 'input') {
  field(label).value = value
  field(label).dispatchEvent(new win.Event(event))
  await settle()
}
export async function openForm({ who = '', first = '', node = '' } = {}) {
  pd.openPartnerDlg(node)
  await settle()
  await press('下一步', '下一步')
  if (who) await fill('夥伴名字', who)
  if (first) await fill('第一句話', first)
}
export async function online(live, away = roster.away) {
  Object.assign(roster, { live, away })
  await page.core.refreshRoster()
  await settle()
}
export function holdLaunch(cmd = 'partner_launch_local', bodyOf = a => a.req) {
  const asked = []
  answers[cmd] = a => new Promise((ok, no) => asked.push({ body: bodyOf(a), ok: async v => { ok(v); await settle() }, no: async e => { no(e); await settle() } }))
  return asked
}
export const opening = () => ls.launchPending.value.map(p => p.agent)
export async function reset() {
  pd.closePartnerDlg()
  ls.closeLaunchNotice()
  ls.launchPending.value = []
  ls.launchTrack.value = []
  sent.length = 0
  await online([], [])
}
export { answers, settle, waitFor }
