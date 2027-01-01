import { Vue, answers, listHtml, settle, win } from './list-page-rig.mjs'

const now = new Date().toISOString()
const pidOf = id => `p_${Buffer.from(id).toString('hex').slice(0, 20)}`
const agent = (id, name) => ({ name, status: 'idle', engine: 'claude', detail: null, partner_id: pidOf(id) })
const base = { last_seen_at: now, created_at: now, archived_keys: [], offline_agents: [] }
const computer = (id, name, over = {}) => ({ id, name, kind: 'claude', machine: '電腦', online: true, ...base, agents: [agent(id, '小白')], asn: [{ window_name: 'ASN', status: 'online', version: '0.4.20' }], ...over })
const cloud = (id, name, over = {}) => ({ id, name, kind: 'cloud', machine: '雲端代理', online: true, ...base, agents: [agent(id, '雲端夥伴')], asn: [], ...over })
const away = (member, name) => ({ ...member, online: false, agents: [], asn: [], offline_agents: [agent(member.id, name)] })

export const PC_ON = 'n_pcon1111', PC_OFF = 'n_pcoff222', CLOUD_ON = 'n_clon3333', CLOUD_OFF = 'n_cloff444', CLOUD_OK = 'n_clok5555'
export const MEMBERS = [
  computer(PC_ON, '工作機'),
  away(computer(PC_OFF, '舊電腦'), '小黑'),
  cloud(CLOUD_ON, '蚵仔煎'),
  away(cloud(CLOUD_OFF, 'Muse'), '雲端夥伴'),
  cloud(CLOUD_OK, '會開夥伴的雲端代理'),
]
const launcher = { profiles: [{ id: 'claude', label: 'Claude', engine: 'claude' }], cwd_allow: ['/root/x'], max_per_hour: 6 }
export const reporting = new Set([PC_ON, CLOUD_OK])
export const launchersBody = () => ({ machines: MEMBERS.map(m => ({ node: m.id, name: m.name, platform: 'linux', online: m.online, launcher: reporting.has(m.id) ? launcher : null })), launches: [] })
answers.relay_list = () => ({ members: MEMBERS })
answers.relay_launchers = launchersBody
answers.android_launchers = launchersBody

export const pd = await import('../../ui/pages/list/partner-dialog.mjs')
export const page = await import('../../ui/pages/list/core-roster.mjs')
export const ls = await import('../../ui/pages/list/launch-state.mjs')
const at = await import('../../ui/pages/list/ads-terms.mjs')
const kit = await import('../../ui/lib/core/ui-kit.mjs')
const { AsnDialog } = await import('../../ui/lib/core/dialog.mjs')
const { AsnLaunchStage } = await import('../../ui/parts/launch-stage.mjs')
const { AsnChoiceCard } = await import('../../ui/parts/choice-card.mjs')

await page.core.start().catch(() => {})
await page.core.refreshRoster()
await ls.refreshLaunchers()
await settle()

export async function openDialog(t) {
  const template = listHtml.match(/<asn-dialog v-if="partnerDlg.open"[\s\S]*?<\/asn-dialog>/)[0].replaceAll('&amp;', '&')
  const box = win.document.body.appendChild(win.document.createElement('div'))
  const app = Vue.createApp({
    components: { ...kit, AsnDialog, AsnLaunchStage, AsnChoiceCard },
    setup: () => ({ ...pd, ...at, launchDeviceRows: pd.partnerDeviceRows, launchDisableReason: pd.launchDisableReasonFor, LAUNCH_DEVICES_TEXT: { none: '' }, rosterGap: null, selfNode: 'self', PARTNER_NAME_MAX: 60, CWD_EMPTY_HINT: '', LAUNCH_ACTION_TEXT: {} }),
    template,
  })
  app.mount(box)
  t.after(() => { pd.partnerDlg.open = false; app.unmount(); box.remove() })
  pd.openPartnerDlg()
  await settle()
}
export const shownNodes = () => [...win.document.querySelectorAll('.pdevice')].map(b => b.getAttribute('data-node')).filter(n => n !== 'self')
export const reasonOf = node => win.document.querySelector(`.pdevice[data-node="${node}"] .asn-why`)?.textContent.trim() ?? ''
export const reportLater = async (t, node) => {
  reporting.add(node)
  t.after(() => reporting.delete(node))
  await ls.refreshLaunchers()
  await settle()
}
