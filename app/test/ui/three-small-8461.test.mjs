import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { EMPTY_PINS, pinChat, unpinChat } from '../../ui/lib/chat/chat-pins.mjs'
import { normalizeSearchQuery, rosterOrder } from '../../ui/lib/chat/search.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { lastWords } from '../../ui/lib/mobile/mobile.mjs'
import { roomItems } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { pageAway } from '../../ui/lib/notice/browser-notify.mjs'
import { notifyPlan } from '../../ui/lib/notice/notify-plan.mjs'
import { CARDS_MAX, cardRoomText } from '../../ui/lib/rooms/card-limit.mjs'
import { AsnCollabPanel } from '../../ui/parts/collab-panel.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { INVITE_CARDS_HINT, INVITE_CARDS_REFUSED, cardsRefused, createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { placeGroups } from '../../ui/lib/roster/dims.mjs'
import { isNarrow } from '../../ui/lib/roster/merge.mjs'
import { withRoomsGroup } from '../../ui/lib/roster/narrow-chat-tab.mjs'
import { withPinnedGroup } from '../../ui/lib/roster/pinned-group.mjs'
import { withUnreadGroup } from '../../ui/lib/roster/unread-group.mjs'
import { createWebTabs } from '../../ui/lib/web/web-tabs.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { withCodes } from '../fake-relay.mjs'
import { memStore } from '../helpers.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { mountComponent } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}
const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const squash = el => (el?.textContent ?? '').replace(/\s+/g, '')

const ROOMS = roomItems(['家人', '專案甲', '財務', '測試群', '閒聊'].map((name, i) => ({ id: `g${String(i).padStart(12, '0')}`, name, last_at: new Date(Date.UTC(2026, 11, 27, 10 - i)).toISOString(), last_seq: 3, mine: [], members: [] })))
const DEVICE = { key: 'H', kind: 'device', label: '書房', items: [] }
const TABS = read('../../ui/pages/list/use-tabs-prefs.mjs').replace(/\r\n/g, '\n')
const slice = (from, to) => {
  const start = TABS.indexOf(from), end = TABS.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, `名單頁找不到「${from}」這一段`)
  return TABS.slice(start, end)
}
const PLACED = [slice('const narrowRooms = computed(', '\n'), slice('const lastOf = id =>', 'const partnerGroups = computed(')].join('\n')
const roomsOnPhone = pins => {
  const env = {
    computed: fn => ({ get value() { return fn() } }), byProject: { value: false }, isNarrow, ui: { mode: 'merged' }, win: { width: 380 },
    hub: { rows: () => ROOMS }, query: { value: '' }, plain: t => t, lastWords, core: { viewOf: () => [] }, shown: { value: [DEVICE] },
    chatPins: { value: pins }, chatAll: { value: [] }, shownDim: { value: 'device' }, dims: { groupOrder: [], sortBy: 'recent' },
    withPinnedGroup, placeGroups, withUnreadGroup, withRoomsGroup, normalizeSearchQuery, rosterOrder,
  }
  return new Function(...Object.keys(env), `${PLACED}\nreturn placedGroups()`)(...Object.values(env)).find(g => g.key === 'rooms').items.map(r => r.nick)
}
const FINANCE = ROOMS[2].chatId, CHITCHAT = ROOMS[4].chatId

test('#8461 手機與窄視窗：釘選的群組排到群組那一組最前面，先釘的在前，取消就回原位', () => {
  assert.deepEqual(roomsOnPhone(EMPTY_PINS), ['家人', '專案甲', '財務', '測試群', '閒聊'])
  const one = pinChat(EMPTY_PINS, FINANCE, 1000).state
  assert.deepEqual(roomsOnPhone(one), ['財務', '家人', '專案甲', '測試群', '閒聊'])
  const two = pinChat(one, CHITCHAT, 2000).state
  assert.deepEqual(roomsOnPhone(two), ['財務', '閒聊', '家人', '專案甲', '測試群'])
  assert.deepEqual(roomsOnPhone(unpinChat(unpinChat(two, FINANCE, 3000), CHITCHAT, 4000)), roomsOnPhone(EMPTY_PINS))
})

test('#8461 卡片上限跟後台 card_quota.ts 同一個數字；畫面這邊只有 card-limit.mjs 寫', () => {
  assert.equal(CARDS_MAX, Number(/export const CARDS_MAX = (\d+);/.exec(read('../../../supabase/functions/_shared/card_quota.ts'))[1]))
  const dir = new URL('../../ui/lib/rooms/', import.meta.url)
  const holds = fs.readdirSync(dir).filter(f => f.endsWith('.mjs') && new RegExp(`CARDS_MAX|\\b${CARDS_MAX}\\b`).test(fs.readFileSync(new URL(f, dir), 'utf8')))
  assert.deepEqual(holds, ['card-limit.mjs'])
})

test('#8461 補卡前那一句：最多幾張、現在幾張、最多再補幾張；到頂、超過、讀不到、直接改成', () => {
  assert.equal(cardRoomText(95), '最多 99 張，現在 95 張，最多再補 4 張。')
  assert.equal(cardRoomText(0), '最多 99 張，現在 0 張，最多再補 99 張。')
  assert.equal(cardRoomText(99), '最多 99 張，現在 99 張，不能再補了。')
  assert.equal(cardRoomText(120), '最多 99 張，現在 120 張，不能再補了。')
  assert.equal(cardRoomText(95, 'set'), '最多 99 張，現在 95 張。')
  assert.equal(cardRoomText(null), '最多 99 張。')
  assert.doesNotMatch(INVITE_CARDS_HINT, /99/, '邀請頁平常不寫上限；超過時退回的那句才寫（#9247）')
})

test('#8461 張數被退回：後台的代號和電腦版自己擋下的那幾句，都認得出來，換成有數字的說明', () => {
  const rust = read('../../src-tauri/src/relay/builders.rs')
  const said = [...rust.matchAll(/"((?:卡片|補卡)張數要是[^"]*|預設張數不對)"/g)].map(m => m[1])
  assert.equal(new Set(said).size, 3)
  for (const why of ['HTTP 400 bad_request', ...said]) assert.equal(cardsRefused(new Error(why)), true, why)
  for (const why of ['HTTP 409 cards_over_max', 'HTTP 403 forbidden']) assert.equal(cardsRefused(new Error(why)), false, why)
  assert.equal(INVITE_CARDS_REFUSED, '卡片張數要是 0 到 99 的整數，請改小一點再送。')
})

const HUMAN = 'x:22222222-2222-2222-2222-222222222222', PID = 'p_0123456789abcdef0123'
const ROOM = { name: '財務小組', is_host: true, members: [
  { key: '~u:11111111-1111-1111-1111-111111111111', display_label: '阿德', member_kind: 'human', mine: true, role: 'owner' },
  { key: HUMAN, display_label: '王小姐', member_kind: 'human' },
  { key: 'H~財務', display_label: '財務', member_kind: 'ai', kind: 'window', mine: true },
] }

test('#8461 成員與設定的補卡：按之前就看得到數字，換卡種、換成「直接改成」跟著換；補太多被退回時張數重讀', async () => {
  let ask = 95, flow
  const invoke = async (cmd, { action }) => {
    if (action === 'group_note_list') return { notes: [{ key: HUMAN, cards: [{ ai: 'H~財務', name: '財務', partner_id: PID, ask, exec: 0 }] }] }
    if (action === 'group_card_grant') throw new Error('group_card_grant HTTP 409 cards_over_max')
    return {}
  }
  const m = mountComponent(GroupSheet, Vue => {
    flow = createGroupFlow({ api: createGroupApi(invoke), copy: async () => {}, openRoom() {}, refreshRooms: async () => {}, getFriends: () => [], getRoom: () => ROOM, logOf: () => [], reactive: Vue.reactive })
    return { flow }
  })
  const all = sel => m.findAll(sel, m.document.body), room = () => squash(all('#gs-grant-room')[0])
  try {
    flow.openManage('g1'); await settle(m)
    all('.gs-cardrow button')[0].click(); await settle(m)
    assert.equal(room(), '最多99張，現在95張，最多再補4張。')
    assert.equal(all('.gs-fs .gs-num')[0].getAttribute('aria-describedby'), 'gs-grant-room')
    all('.gs-fs input[type=radio]')[1].click(); await settle(m)
    assert.equal(room(), '最多99張，現在0張，最多再補99張。')
    all('.gs-fs input[type=radio]')[0].click(); all('.gs-fs input[type=radio]')[3].click(); await settle(m)
    assert.equal(room(), '最多99張，現在95張。')
    all('.gs-fs input[type=radio]')[2].click()
    ask = 98
    flow.state.grant.count = '4'
    await flow.submitGrant(); await settle(m)
    assert.equal(squash(all('.gs-status')[0]), '補完會超過99張的上限，請少補一點。')
    assert.equal(room(), '最多99張，現在98張，最多再補1張。')
    assert.equal(flow.state.grant.count, '4')
  } finally { m.unmount() }
})

test('#8461 協作頁的補卡：清單和找到的人都看得到數字，換卡種跟著換；補太多被退回時張數重讀', async () => {
  let ask = 95
  const cards = () => ({ ai_name: '財務', partner_id: PID, ask, exec: 0, room: 'g1', member: HUMAN })
  const api = { act: async action => {
    if (action === 'group_card_empty_list') return { defaults: { ask: 10, exec: 3 }, rows: [{ ...cards(), name: '王小姐', empty: ['exec'], empty_at: null }] }
    if (action === 'group_card_find') return { people: [{ name: '王小姐', cards: [cards()] }] }
    throw new Error('group_card_grant HTTP 409 cards_over_max')
  } }
  const m = mountComponent(AsnCollabPanel, { api })
  const room = () => squash(m.find('.collab-grant .collab-room'))
  const press = async (sel, text) => { await m.trigger(m.findAll(sel).find(b => squash(b) === text), 'click'); await settle(m) }
  try {
    await settle(m)
    await press('.collab-need button', '補卡')
    assert.equal(room(), '最多99張，現在0張，最多再補99張。')
    await press('.collab-grant button', '詢問卡')
    assert.equal(room(), '最多99張，現在95張，最多再補4張。')
    ask = 98
    await press('.collab-grant .asn-actions button', '補卡')
    assert.match(squash(m.find('.collab-grant')), /補完會超過99張的上限，請少補一點。/)
    assert.equal(room(), '最多99張，現在98張，最多再補1張。')
    await press('.collab-grant .asn-actions button', '取消')
    await m.trigger(m.find('.collab-need input'), 'change', { value: '王' }); await settle(m)
    await press('.collab-need button', '補卡')
    await press('.collab-grant button', '詢問卡')
    assert.equal(room(), '最多99張，現在98張，最多再補1張。')
  } finally { m.unmount() }
})

const HOST = withCodes({ id: 'w1', name: '書房電腦', kind: 'claude', agents: [{ name: '小助手', status: 'idle', engine: 'claude', detail: null }], offline_agents: [], archived_keys: [] })
const CHAT = `w1/${HOST.agents[0].partner_id}`

async function browser() {
  const channels = [], state = { box: [], n: 0, at: 1_000_000 }
  const join = () => {
    const c = { onmessage: null, postMessage: d => { for (const o of channels) if (o !== c) o.onmessage?.({ data: structuredClone(d) }) } }
    channels.push(c)
    return c
  }
  const open = async (name, account = 'n1') => {
    const mod = await import(`../../ui/lib/web/web-looking.mjs?tab=${name}-${Math.random()}`)
    const tabs = createWebTabs({ channel: join(), scope: () => account, clock: () => state.at })
    mod.setLookingTabs(tabs)
    const page = { tabs, chat: CHAT, focus: false, alive: true, heard: [], subs: { shown: [], focus: [], blur: [] }, beat: null }
    const doc = { visibilityState: 'visible', hasFocus: () => page.focus }
    const on = what => fn => { page.subs[what].push(fn) }
    mod.tellLooking(() => (pageAway(doc) ? '' : page.chat), { screen: { onVisibility: on('shown'), onFocus: on('focus'), onBlur: on('blur') }, every: fn => { page.beat = fn } })
    page.turn = focus => { page.focus = focus; for (const fn of page.subs[focus ? 'focus' : 'blur']) fn() }
    page.hide = () => { doc.visibilityState = 'hidden'; for (const fn of page.subs.shown) fn() }
    page.core = new AsnCore({
      transport: { list: async () => ({ members: [HOST] }), inbox: () => tabs.inbox(async () => ({ messages: [...state.box] })), ack: ids => tabs.ack(ids, async own => { state.box = state.box.filter(x => !own.includes(x.id)) }) },
      store: memStore(), selfNode: 'n1', windowName: '網頁', isChatVisible: async () => page.focus, log: () => {},
    })
    tabs.onMail(() => { if (page.alive) void page.core.pull('bell') })
    page.core.on('notify', n => {
      const plan = notifyPlan(n, { caps: capsWeb, notifyPrefs: { msg: true, nudge: true, file: true }, browserOn: true, tabHidden: pageAway(doc), seenElsewhere: mod.lookedAtElsewhere(n.friend?.id) })
      page.heard.push([Boolean(plan.browser), plan.sound])
    })
    await page.core.refreshRoster()
    return page
  }
  const letter = async (...pages) => {
    state.n++
    for (const p of pages) p.heard.length = 0
    state.box = [{ id: `00000000-0000-4000-8000-0000000000${String(state.n).padStart(2, '0')}`, from_node: 'w1', from_agent: '小助手', from_partner_id: HOST.agents[0].partner_id, to_agent: '網頁', body: `第 ${state.n} 封`, created_at: new Date().toISOString() }]
    for (const p of pages) if (p.alive) await p.core.pull('bell')
    await new Promise(r => setTimeout(r, 20))
    return pages.map(p => p.heard)
  }
  const pass = ms => { for (let left = ms; left > 0; left -= 1000) { state.at += 1000; if (state.at % 2000 === 0) for (const p of open.pages) if (p.alive) p.beat() } }
  open.pages = []
  return { open: async (...a) => { const p = await open(...a); open.pages.push(p); return p }, letter, pass }
}
const POP = [true, 'msg']

test('#8461 兩個分頁：有一頁正看著那段對話，背景那頁不跳也不響，不管誰先收到，看多久都一樣', async () => {
  const b = await browser(), front = await b.open('front'), back = await b.open('back')
  front.turn(true)
  assert.deepEqual((await b.letter(front, back))[1], [])
  assert.deepEqual((await b.letter(back, front))[0], [[false, null]])
  b.pass(60_000)
  assert.deepEqual((await b.letter(back, front))[0], [[false, null]])
  const late = await b.open('late')
  b.pass(2000)
  assert.deepEqual((await b.letter(late, front))[0], [[false, null]], '後來才開的分頁也知道')
})

test('#8461 兩個分頁：沒有人在看，或看的是別段對話、別的帳號，照舊只跳一次', async () => {
  const b = await browser(), front = await b.open('front'), back = await b.open('back')
  assert.deepEqual(await b.letter(back, front), [[POP], []])
  front.chat = 'w1/p_00000000000000000009'
  front.turn(true)
  assert.deepEqual((await b.letter(back, front))[0], [POP])
  const other = await b.open('other', 'n2')
  front.turn(false)
  other.turn(true)
  assert.deepEqual((await b.letter(back))[0], [POP])
})

test('#8461 看著的那頁切到背景、關掉馬上恢復會跳；當掉的最多五秒就恢復', async () => {
  for (const [how, gone] of [
    ['換到別的視窗', (b, p) => p.turn(false)],
    ['切到背景', (b, p) => p.hide()],
    ['關掉', (b, p) => { p.alive = false; p.tabs.leaving() }],
    ['當掉', (b, p) => { p.alive = false; b.pass(5000) }],
  ]) {
    const b = await browser(), front = await b.open('front'), back = await b.open('back')
    front.turn(true)
    assert.deepEqual((await b.letter(back))[0], [[false, null]], how)
    gone(b, front)
    assert.deepEqual((await b.letter(back))[0], [POP], how)
  }
})

test('#8461 只開一頁、不是網頁版：照舊會跳', async () => {
  const b = await browser(), only = await b.open('only')
  only.turn(true)
  only.turn(false)
  assert.deepEqual((await b.letter(only))[0], [POP])
  const plain = await import('../../ui/lib/web/web-looking.mjs?tab=desktop')
  assert.equal(plain.lookedAtElsewhere(CHAT), false)
})

test('#8461 接線：網頁啟動把分頁交換交給 web-looking，名單頁只在網頁版說自己正看著哪一段', () => {
  assert.match(jsSource('ui/lib/web/web-boot.mjs'), /setLookingTabs\(tabs\)/)
  const open = jsSource('ui/pages/list/chat-open.mjs')
  assert.match(open, /if \(isWeb\) \{\n {2}const lookingAt = \(\) => \(narrowColumn\(\) === 'list' \|\| pageAway\(document\) \? '' : ui\.active\)\n {2}watch\(\(\) => \[narrowColumn\(\), ui\.active\], tellLooking\(lookingAt, \{ screen: pageScreen \}\)\)\n\}/)
})
