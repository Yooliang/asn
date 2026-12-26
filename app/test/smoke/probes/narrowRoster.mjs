import { PID, fid } from '../smoke-codes.mjs'
import { storeWithMe } from '../smoke-me.mjs'
import { SLEEP_JS, VIS_OFFSET_JS } from '../smoke-probe-js.mjs'

const live = (name, status, label) => ({ name, status, cwd_label: label })
const closed = (node, name) => ({ name, status: 'offline', online: false, engine: 'claude', cwd_label: null, partner_id: PID(node, name) })
const MEMBERS = [
  { id: 'Q', name: '辦公室', agents: [live('demo', 'idle', 'demo'), live('小工', 'busy', 'work')], offline_agents: [closed('Q', '閒置')] },
  { id: 'R', name: '書房電腦', agents: [live('阿明', 'idle', 'home')] },
]
const PINS = { pins: [fid('Q', 'demo'), fid('Q', '小工'), fid('Q', '閒置')].map((id, i) => ({ id, at: 1_763_000_000_000 + i })), unpinned: [], rev: 3 }
const ROOMS = [{ id: 'g1', name: '產品小組', members: [{ member: 'Q~demo', name: 'demo' }, { member: 'Q~小工', name: '小工' }, { member: 'R~阿明', name: '阿明' }], mine: [{ member: 'Q~demo', unread: 0 }], last_seq: 1, last_body: '明天十點開會。', last_from_name: '小工', last_from_kind: 'ai', created_at: '2026-10-29T00:00:00Z' }]
const ROOM_MSGS = [{ seq: 1, from: 'Q~小工', at: '2026-11-13T01:00:00Z', body: '明天十點開會。', relation: 'other', from_kind: 'ai', from_name: '小工' }]

const LAST_LINE = '報表整理好了，放在共用資料夾。'
const historyAt = now => [{ id: '00000000-0000-4000-8000-0000000f0001', dir: 'them', body: LAST_LINE, created_at: new Date(now - 600_000).toISOString() }]

export const narrowRosterProbeSource = () => `(async () => { try {
  ${SLEEP_JS}
  ${VIS_OFFSET_JS}
  let heads = [];
  for (let i = 0; i < 80 && heads.length < 3; i++) { heads = [...document.querySelectorAll('#app.win .list-pane .list .g-head')].filter(vis).map(e => e.textContent.trim()); if (heads.length < 3) await sleep(100) }
  const W = window.innerWidth, list = document.querySelector('#app.win .list-pane .list');
  if (!heads.some(t => t.includes('群組對話（1）'))) return { ok: false, why: '寬 ' + W + '：名單沒有「群組對話（1）」分區：' + heads.join('／') };
  if (!heads.some(t => t.includes('釘選（3）')) || !heads.some(t => t.includes('書房電腦'))) return { ok: false, why: '寬 ' + W + '：名單沒有列出釘選與各設備分區：' + heads.join('／') };
  const rows = [...list.querySelectorAll('.buddy')].filter(vis);
  const room = rows.find(r => r.querySelector('.b-nick')?.textContent.trim() === '產品小組');
  if (!room) return { ok: false, why: '寬 ' + W + '：群組對話分區沒有「產品小組」' };
  if (!room.textContent.includes('(3 人)')) return { ok: false, why: '寬 ' + W + '：群組那一列沒有人數「(3 人)」：' + room.textContent.trim() };
  if (!room.querySelector('.b-psm')?.textContent.includes('明天十點開會。')) return { ok: false, why: '寬 ' + W + '：群組那一列沒有最後一句：' + room.textContent.trim() };
  const friends = rows.filter(r => r !== room);
  let lines = [];
  for (let i = 0; i < 80 && lines.length < friends.length; i++) { lines = friends.filter(r => r.querySelector('.b-last')?.textContent.trim() === ${JSON.stringify(LAST_LINE)}); if (lines.length < friends.length) await sleep(100) }
  if (lines.length !== friends.length) return { ok: false, why: '寬 ' + W + '：' + friends.length + ' 位夥伴只有 ' + lines.length + ' 列顯示最後一句' };
  const dots = [...list.querySelectorAll('.pin-dot')].filter(vis);
  if (dots.length !== 3) return { ok: false, why: '寬 ' + W + '：釘選了三位夥伴，名單上的釘選徽章有 ' + dots.length + ' 個' };
  const colors = new Set(dots.map(d => getComputedStyle(d).backgroundColor));
  if (colors.size !== 3) return { ok: false, why: '寬 ' + W + '：釘選徽章應有綠、紅、灰三種顏色，實際 ' + colors.size + ' 種' };
  for (const r of rows) { const rr = r.getBoundingClientRect(); if (rr.right > W + 0.5 || rr.left < -0.5) return { ok: false, why: '寬 ' + W + '：「' + r.textContent.trim().slice(0, 12) + '」那一列超出視窗' } }
  return { ok: true, why: '寬 ' + W + '：群組對話分區、群組人數、三色釘選徽章都在，' + rows.length + ' 列不超出視窗' };
} catch (e) { return { ok: false, why: '探測丟出例外：' + (e && e.message) } } })()`

const scene = width => ({ name: `list-narrow-roster-${width}`, page: 'pages/list/list.html', width, height: 780, state: { signedIn: true, narrowRoster: true }, ready: '#app.win .list-pane .list .g-head', probe: { narrowRoster: true }, shot: `list-narrow-roster-${width}.png` })

export default {
  key: 'narrowRoster',
  kind: '窄版夥伴清單的釘選與群組',
  source: () => narrowRosterProbeSource(),
  scenarios: [scene(360), scene(412)],
  table: (scenario, t) => (scenario.state?.narrowRoster
    ? {
        relay_list: { members: MEMBERS },
        store_load: storeWithMe(t, { winMode: 'merged', chatPins: PINS }),
        relay_rooms: { rooms: ROOMS },
        relay_room_read: { messages: ROOM_MSGS },
        android_room_read: { messages: ROOM_MSGS },
        relay_chat_history: { messages: historyAt(Date.now()) },
        relay_group: { by: 'action', values: { group_confirm_list: { confirms: [] } }, fallback: null },
      }
    : undefined),
}
