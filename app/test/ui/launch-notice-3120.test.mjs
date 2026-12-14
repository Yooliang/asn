import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { createLaunchNotice } from '../../ui/lib/launch/launch-notice.mjs'
import { AsnNoticeList, buildLocalNotices, createLocalNoticeStore } from '../../ui/lib/notice/notice-local.mjs'
import { AsnNoticePage } from '../../ui/parts/notice-page.mjs'
import { trackLaunch } from '../../ui/lib/mobile/launch-track.mjs'
import { initialLaunch, launchErrorText, launchProgressView } from '../../ui/lib/mobile/mobile-launch.mjs'
import { withReached } from '../../ui/lib/launch/launch-stage.mjs'
import { resolveTyped } from '../../ui/lib/partner-id.mjs'
import { PAGE_TAB, guidePage, launchPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { isNewNotice, noticeLastAt, noticeUnread, tabDot } from '../../ui/lib/mobile/mobile.mjs'
import { PID, fid } from '../fake-relay.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'

const TEXT = '開新夥伴「小書」還沒看到結果，可能已經開好了，請先看名單。'
const friend = (node = 'H', extra = {}) => ({ id: fid(node, '小書'), node, partnerId: PID(node, '小書'), agent: '小書', nick: '小書', status: 'online', ...extra })
const source = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function cut(rel, from, to) {
  const text = source(rel)
  const a = text.indexOf(from), b = text.indexOf(to, a)
  assert.ok(a >= 0 && b >= 0, `${rel} 裡找不到：${a < 0 ? from : to}`)
  return text.slice(a, b + to.length)
}
const evaluate = (code, deps, result) => new Function(...Object.keys(deps), `${code.replace(/^export /gm, '')}\nreturn ${result}`)(...Object.values(deps))

function phone({ V = Vue, tab = 'chats', page = null, friends = [], launch = async () => ({ id: 'L2' }), row = () => ({ status: 'ok' }), refresh = async () => {}, formError = '' } = {}) {
  const hooks = { tick() {}, stall: false }
  const went = [], released = []
  const nav = V.reactive({ tab })
  const fourthPage = V.ref(page)
  const roster = V.ref(friends)
  const unnumberedList = V.ref([]), nodeNames = V.ref({})
  const lch = V.reactive({ ...initialLaunch(), node: 'H', name: '小書' })
  const banner = V.ref(null)
  const cloudSt = { created: false }, lchDraft = V.ref(false)
  const fourthNav = { noticeArrived: () => released.push(true), flattenPage() {}, closePage() {} }

  const boot = evaluate(
    cut('pages/m/boot.mjs', 'export const localDismiss =', 'launchResultNotice.act(row, id)'),
    { reactive: V.reactive, computed: V.computed, createLocalNoticeStore, createLaunchNotice, buildLocalNotices, unnumberedList, nodeNames, goTab: t => went.push(t) },
    '{ localDismiss, launchResultNotice, localNotices, dismissLocalNotice, actLocalNotice }')

  let next = []
  const core = { rosterLoaded: true, snapshot: () => ({ friends: next, conn: 'on', unnumberedList: unnumberedList.value, nodeOrder: [], nodeNames: {} }) }
  const runSync = evaluate(
    /^ *const sync = \(\) => \{.*\}$/m.exec(source('pages/m/boot.mjs'))[0],
    { core, friends: roster, conn: V.ref(), unnumberedList, localDismiss: boot.localDismiss, launchResultNotice: boot.launchResultNotice, nodeOrder: V.ref(), nodeNames, nodeFacts: V.ref(), nodeAsn: V.ref(), nodeAsnLast: V.ref(), nodeCloudOnline: V.ref(), refreshLast() {} },
    'sync')
  const sync = list => { next = list; runSync() }

  const chats = evaluate(
    cut('pages/m/use-chats.mjs', 'const noticeDot = computed(', 'launchResultNotice.viewing(nav.tab))'),
    { computed: V.computed, watch: V.watch, noticeUnread, noticeLastAt, isNewNotice, tabDot, friends: roster, unreadTotal: V.ref(0), playUpdateVersion: () => '', rel: null, info: {}, cloudSt, lchDraft, fourthNav, nav, launchResultNotice: boot.launchResultNotice },
    '{ tabHasDot }')

  let clock = 1_000_000
  const api = { launch, launchers: async () => { const r = row(); return { launches: r ? [{ id: lch.id, ...r }] : [] } } }
  const sleep = async ms => { if (hooks.stall) await new Promise(() => {}); clock += ms; hooks.tick() }
  const ops = evaluate(
    cut('pages/m/use-ops-requests.mjs', 'const onLaunchPage =', 'finally { lch.busy = false }\n    }\n'),
    { nav, PAGE_TAB, fourthPage, trackLaunch: (t, o) => trackLaunch(t, { ...o, now: () => clock, sleep }), mobileLaunchApi: api, friends: roster, lchData: { machines: {} }, core: { refreshRoster: refresh }, lch, withReached, launchResultNotice: boot.launchResultNotice, resolveTyped, banner, lchFormErr: V.ref(formError), lchReq: V.ref({ model: '' }), launchProgressView, fourthNav, launchErrorText },
    '{ followLaunch, submitLaunch }')

  const giveUp = async () => {
    Object.assign(lch, { phase: 'progress', id: 'L1', stopped: false })
    const info = console.info
    console.info = () => {}
    try { await ops.followLaunch({ id: 'L1', node: 'H', name: '小書', model: '' }) } finally { console.info = info }
    await V.nextTick()
  }
  return { nav, lch, banner, roster, unnumberedList, cloudSt, lchDraft, went, released, hooks, boot, chats, ops, sync, giveUp, rows: () => boot.localNotices.value }
}

test('#3120 ① 追到上限、沒看到那位、人不在進度頁：通知分頁最上面多一列', async () => {
  const h = phone({ tab: 'chats' })
  h.unnumberedList.value = [{ node: 'Z', name: '甲' }]
  await h.giveUp()
  assert.equal(h.lch.stopped, true)
  assert.deepEqual(h.rows().map(r => r.kind), ['launch', 'unnumbered'])
  const [r] = h.rows()
  assert.deepEqual([r.title, r.lines, r.note, r.actions.map(a => a.label), r.dismissible], [TEXT, [], '', ['看名單'], true])
})

test('#3120 ① 人在別的內頁（不是開新夥伴的進度頁）一樣寫', async () => {
  const h = phone({ tab: PAGE_TAB, page: guidePage() })
  await h.giveUp()
  assert.deepEqual(h.rows().map(r => r.title), [TEXT])
})

test('#3120 ① 人在進度頁時不寫：畫面上已經看得到那句', async () => {
  const h = phone({ tab: PAGE_TAB, page: launchPage() })
  await h.giveUp()
  assert.equal(h.lch.stopped, true)
  assert.deepEqual(h.rows(), [])
})

test('#3120 ① 沒追到上限不寫：那台回報失敗、名單上看到了、這次追蹤已被換掉', async () => {
  const failed = phone({ row: () => ({ status: 'failed', detail: '找不到資料夾' }) })
  await failed.giveUp()
  assert.equal(failed.lch.vphase, 'failed')
  assert.deepEqual(failed.rows(), [])
  const seen = phone({ friends: [friend()] })
  await seen.giveUp()
  assert.equal(seen.banner.value?.nick, '小書')
  assert.deepEqual(seen.rows(), [])
  const replaced = phone()
  replaced.hooks.tick = () => Object.assign(replaced.lch, { id: 'L9', stopped: true })
  await replaced.giveUp()
  assert.deepEqual(replaced.rows(), [])
})

test('#3120 ① 追蹤丟例外停下：沒看到那位才寫，名單上其實已經有就不寫', async () => {
  const broken = async () => { throw new Error('名單壞掉了') }
  const unseen = phone({ refresh: broken })
  await unseen.giveUp()
  assert.deepEqual(unseen.rows().map(r => r.title), [TEXT])
  const there = phone({ refresh: broken, friends: [friend()] })
  await there.giveUp()
  assert.equal(there.lch.stopped, true)
  assert.deepEqual(there.rows(), [])
})

test('#3120 ② 名單出現同一台、同名、在線的夥伴才清掉', async () => {
  const h = phone()
  await h.giveUp()
  for (const [label, f] of [['別台的同名', friend('K')], ['離線', friend('H', { status: 'offline' })], ['還沒開好', friend('H', { pending: true })]]) {
    h.sync([f])
    assert.equal(h.rows().length, 1, label)
  }
  h.sync([friend()])
  await Vue.nextTick()
  assert.deepEqual(h.rows(), [])
  assert.equal(h.chats.tabHasDot('notice'), false, '列不見了紅點一起熄')
})

test('#3120 ③ 重新送出開新夥伴就清掉；沒送出去的不清', async () => {
  const refused = phone({ launch: async () => { throw new Error('launch HTTP 500') } })
  await refused.giveUp()
  await refused.ops.submitLaunch()
  assert.ok(refused.lch.error)
  assert.equal(refused.rows().length, 1, '送出失敗')
  const blocked = phone({ formError: '那台不在線' })
  await blocked.giveUp()
  await blocked.ops.submitLaunch()
  assert.equal(blocked.rows().length, 1, '表單擋下')
  const sent = phone()
  await sent.giveUp()
  sent.hooks.stall = true
  await sent.ops.submitLaunch()
  assert.equal(sent.lch.id, 'L2')
  assert.deepEqual(sent.rows(), [])
})

test('#3120 底部「通知」照未讀的規則亮紅點：看過通知分頁就熄、那一列還在；第四格變回「通知」', async () => {
  const h = phone({ tab: 'chats' })
  assert.equal(h.chats.tabHasDot('notice'), false)
  await h.giveUp()
  assert.equal(h.chats.tabHasDot('notice'), true)
  assert.equal(h.chats.tabHasDot(PAGE_TAB), true)
  assert.equal(h.released.length, 1)
  h.nav.tab = 'notice'
  await Vue.nextTick()
  assert.equal(h.chats.tabHasDot('notice'), false)
  assert.equal(h.rows().length, 1)
  h.nav.tab = 'chats'
  await Vue.nextTick()
  assert.equal(h.chats.tabHasDot('notice'), false)
  const looking = phone({ tab: 'notice' })
  await looking.giveUp()
  assert.equal(looking.chats.tabHasDot('notice'), false, '人正在看通知分頁')
  for (const hold of [x => { x.cloudSt.created = true }, x => { x.lchDraft.value = true }]) {
    const x = phone()
    hold(x)
    await x.giveUp()
    assert.equal(x.released.length, 0, '金鑰還在畫面上、或表單填到一半：第四格不動')
    assert.equal(x.chats.tabHasDot(PAGE_TAB), true)
  }
})

test('#3120 手機通知分頁的樣板：「看名單」進夥伴分頁且那一列留著，「關掉」才消失', async () => {
  const tag = /<asn-notice-page :rows="localNotices"[\s\S]*?<\/asn-notice-page>/.exec(source('pages/m/m.html'))[0]
  let h
  const m = mountComponent({
    components: { AsnNoticePage: { ...AsnNoticePage, components: { AsnNoticeList } } },
    template: `<div>${tag}</div>`,
    setup() {
      h = phone({ V: globalThis.Vue, tab: 'notice' })
      return { ...h.boot, noticeChat: null, meForChat: null, noticeLog: [], avOf: () => '', meAv: '', photoApi: null, friends: h.roster, loadOlder: null, noticeGos: [], goNotice() {}, fixedLook: {} }
    },
  })
  try {
    assertNoEl(m, '.ln-row')
    await h.giveUp()
    await m.nextTick()
    assert.equal(m.find('.ln-title').textContent, TEXT)
    assert.deepEqual(m.findAll('.ln-row button').map(b => b.textContent.trim()), ['看名單', '關掉'])
    await m.trigger(m.findByText('看名單'), 'click')
    assert.deepEqual(h.went, ['list'])
    assert.equal(m.findAll('.ln-row').length, 1)
    await m.trigger(m.findByText('關掉'), 'click')
    assertNoEl(m, '.ln-row')
    assert.equal(h.boot.launchResultNotice.st.pending, null)
  } finally { m.unmount() }
})
