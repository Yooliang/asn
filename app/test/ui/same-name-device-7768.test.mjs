import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fid, withCodes } from '../fake-relay.mjs'
import { memStore } from '../helpers.mjs'
import { mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { AsnCore } = await import('../../ui/lib/core/core.mjs')
const { barFor } = await import('../../ui/lib/notice/ask-box.mjs')
const { buildLocalNotices } = await import('../../ui/lib/notice/notice-local.mjs')
const { notifyPlan } = await import('../../ui/lib/notice/notify-plan.mjs')
const { notifyToast } = await import('../../ui/lib/notice/toast-notify.mjs')
const { AsnDeviceBuddy } = await import('../../ui/parts/device-buddy.mjs')
const { AsnPhoneChatHead } = await import('../../ui/parts/phone-frame.mjs')
const { narrowHeadView } = await import('../../ui/lib/roster/narrow-chat-view.mjs')
const { nickWithDevice } = await import('../../ui/lib/roster/twin-device.mjs')

const machine = (id, name, agents, more = {}) => withCodes({ id, name, kind: 'claude', agents: agents.map(a => ({ name: a, status: 'idle', engine: 'claude', detail: null })), offline_agents: [], archived_keys: [], ...more })
const PAIR = [machine('w1', '書房電腦', ['小助手', '記帳員']), machine('w2', '客廳筆電', ['小助手'])]

async function open(t, members) {
  const w = { members, notes: [] }
  const core = new AsnCore({ transport: { list: async () => ({ members: w.members }), inbox: async () => ({ messages: [] }), ack: async () => {} }, store: memStore(), selfNode: 'ME', windowName: 'ME-ASN', log: () => {} })
  core.on('notify', n => w.notes.push(n))
  await core.start()
  t.after(() => core.stop())
  const names = () => [...core.friends.values()].filter(f => f.partnerId).map(nickWithDevice).sort()
  return Object.assign(w, { core, names, at: (node, name) => core.friends.get(fid(node, name)) })
}

test('#7768 兩台各有一位同名夥伴：名字後面補設備名，沒有同名的照舊', async t => {
  const w = await open(t, PAIR)
  assert.deepEqual(w.names(), ['小助手（客廳筆電）', '小助手（書房電腦）', '記帳員'].sort())
})

test('#7768 設備沒取名：寫「電腦（代號末 4 碼）」，兩台都沒名字也分得出來', async t => {
  const w = await open(t, [{ ...PAIR[0], id: 'nq0000a1b2', name: '' }, { ...PAIR[1], id: 'nq0000c3d4', name: '' }])
  const got = w.names().filter(n => n.startsWith('小助手'))
  assert.deepEqual(got, [...new Set(got)])
  assert.match(got.join(), /A1B2/i)
  assert.match(got.join(), /C3D4/i)
})

test('#7768 其中一位改名、封存，或同名的兩位在同一台：只寫名字', async t => {
  const w = await open(t, PAIR)
  w.members = [PAIR[0], { ...PAIR[1], agents: [{ ...PAIR[1].agents[0], name: '小幫手' }] }]
  await w.core.refreshRoster()
  assert.deepEqual(w.names(), ['小助手', '小幫手', '記帳員'].sort())
  w.members = PAIR
  await w.core.refreshRoster()
  assert.ok(w.names().includes('小助手（書房電腦）'))
  w.members = [PAIR[0], { ...PAIR[1], archived_keys: [PAIR[1].agents[0].partner_id] }]
  await w.core.refreshRoster()
  assert.equal(nickWithDevice(w.at('w1', '小助手')), '小助手')
  const same = await open(t, [{ ...PAIR[0], agents: [PAIR[0].agents[0], { ...PAIR[0].agents[1], name: '小助手' }] }])
  assert.deepEqual(same.names(), ['小助手', '小助手'])
})

test('#7768 對話標題和設備頁的列：同名的寫出是哪一台', async t => {
  const w = await open(t, PAIR)
  const friend = w.at('w2', '小助手')
  const pane = mountComponent({ inheritAttrs: false, setup: (_, { attrs }) => () => Vue.h(ChatPane, { ...attrs }) }, V => V.reactive({ friend, log: [], phone: false, active: true }))
  const row = mountComponent(AsnDeviceBuddy, { friend })
  const head = mountComponent(AsnPhoneChatHead, { friend, avatar: '', view: narrowHeadView({ friend }) })
  t.after(() => { pane.unmount(); row.unmount(); head.unmount() })
  assert.equal(pane.find('.to-line').textContent.trim(), '小助手（客廳筆電）')
  assert.equal(head.find('.m-title').textContent, '小助手（客廳筆電）')
  assert.match(head.find('.m-plate-sub').textContent, /客廳筆電/)
  assert.equal(row.find('.b-nick').textContent, '小助手（客廳筆電）')
})

test('#7768 通知和頂端那一條：標題寫出是哪一台', async t => {
  const w = await open(t, PAIR)
  const friend = w.at('w1', '小助手')
  const titles = []
  const sinks = { F: { show: m => titles.push([m.title, m.text].join('|')) }, D: { show() {} } }
  for (const kind of ['msg', 'login', 'nudge', 'context']) notifyToast({ kind, friend, line: '你好', pct: 90 }, {}, { sinks })
  notifyToast({ kind: 'msg', digest: true, count: 3, friend }, {}, { sinks })
  assert.equal(titles.length, 5)
  for (const x of titles) assert.match(x, /小助手（書房電腦）/)
  const plan = notifyPlan({ kind: 'msg', friend, line: '你好' }, { caps: { desktopToast: false, notifySound: false, vibrate: false, browserNotify: true }, browserOn: true, tabHidden: true })
  assert.equal(plan.browser.nick, '小助手（書房電腦）')
  assert.match(barFor([{ window: '小助手', partnerId: friend.partnerId, node: 'w1', options: [], full: [] }], [friend])?.text ?? '', /小助手（書房電腦）/)
  assert.ok(buildLocalNotices({ asks: [friend] }).some(r => r.title === '小助手（書房電腦） 等待選擇'))
})

test('#7768 上下文快滿：核心寫的那一句也寫出是哪一台', async t => {
  const w = await open(t, PAIR)
  w.members = [PAIR[0], { ...PAIR[1], agents: [{ ...PAIR[1].agents[0], context_pct: 91 }] }]
  await w.core.refreshRoster()
  await new Promise(r => setTimeout(r, 0))
  assert.match(w.notes.find(n => n.kind === 'context')?.line ?? '', /小助手（客廳筆電）/)
})

test('#7768 對話分頁、對話清單、獨立對話視窗與它的標題，都用同一個帶設備名的名字', () => {
  const read = f => readFileSync(new URL('../../ui/' + f, import.meta.url), 'utf8')
  const list = read('pages/list/list.html')
  const tab = list.slice(list.indexOf('v-for="t in tabItems"'), list.indexOf('class="ctab-x"') + 200)
  assert.equal(tab.split('plain(nickWithDevice(t))').length - 1, 4)
  assert.doesNotMatch(tab, /plain\(t\.nick\)/)
  assert.match(list, /:name="emo\(nickWithDevice\(x\.friend\)\)"/)
  assert.ok(list.includes(`:name="emo(g.kind === 'device' ? c.nick : nickWithDevice(c))"`))
  assert.match(read('pages/chat/chat.html'), /plain\(nickWithDevice\(f\)\) \+ ' - 對話'/)
  assert.match(read('pages/list/chat-open.mjs'), /openChat\(id, `\$\{plain\(nickWithDevice\(f\)\)\} - 對話`\)/)
  assert.match(read('lib/notice/desk-ask.mjs'), /peer: plain\(nickWithDevice\(f\)\)/)
})
