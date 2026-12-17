import test from 'node:test'
import assert from 'node:assert/strict'
import { own1, start, theirs, mine } from '../helpers/desk-ask-rig.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { AsnBannerHost, createBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { bannerSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { registerSink, setForeground } from '../../ui/lib/notice/notify.mjs'
import { ARM_MS, POLL_MS } from '../../ui/lib/notice/perm-ask.mjs'

const idle = { ...mine, psm: '' }
const answered = { ...theirs, psm: '' }

function banner(t) {
  const host = createBannerHost({ log: () => {} })
  t.after(registerSink('A', bannerSink(host)))
  return host
}

test('#4365 沒在看的那位在等：橫幅寫誰在等、按「前往」開那位、不能按 × 關', async t => {
  const host = banner(t)
  const a = start(t, { friend: idle, roster: [idle, theirs], entry: true })
  await a.tick(0)
  const cur = host.current()
  assert.deepEqual([cur?.text, cur?.action, cur?.closable], ['小丁 等待選擇', '前往', false])
  assert.equal(host.act('ask_pending'), true)
  assert.deepEqual(a.opened, ['f3'])
})

test('#4365 點進那位就撤掉；別位還在等就換成別位；都不在等就沒有', async t => {
  const host = banner(t)
  const a = start(t, { friend: idle, roster: [idle, theirs, own1], entry: true })
  await a.tick(0)
  assert.equal(host.current().text, '小丁 等待選擇')
  await a.show(theirs)
  assert.equal(host.current().text, '小乙 等待選擇', '正在看的那位不算')
  await a.rosterIs([idle, answered, { ...own1, psm: '' }])
  assert.equal(host.current(), null)
})

test('#4365 那位不在等了：橫幅和不在前面時發的背景通知一起撤掉', async t => {
  const host = banner(t)
  const sent = [], gone = []
  t.after(registerSink('系統通知', { show: m => sent.push(m.text), withdraw: k => gone.push(k) }))
  setForeground(() => false)
  t.after(() => setForeground(null))
  const a = start(t, { friend: idle, roster: [idle, theirs], entry: true })
  await a.tick(0)
  assert.deepEqual(sent, ['小丁 等待選擇'])
  assert.equal(host.current().text, '小丁 等待選擇')
  await a.rosterIs([idle, answered])
  assert.equal(host.current(), null)
  assert.deepEqual(gone, ['ask_pending'])
})

test('#4365 在框裡按過之後切走：名單上的字還沒更新也不再跳；安靜期過了還在等才出', async t => {
  const host = banner(t)
  const a = start(t, { friend: theirs, roster: [idle, theirs], entry: true })
  await a.bell({})
  await a.tick(ARM_MS)
  a.ask.askBody.value.acts.press({ n: 1, hold: false })
  await a.tick(0)
  await a.show(idle)
  assert.equal(host.current(), null, '送出中')
  a.world.requests = []
  a.world.recent = [{ id: a.seen.decided[0].id, status: 'done' }]
  await a.tick(POLL_MS)
  await a.tick(POLL_MS)
  assert.equal(host.current(), null, '送成了、名單字還沒更新')
  await a.tick(200_000)
  assert.equal(host.current()?.text, '小丁 等待選擇')
})

test('#4365 清單頁：窄版停在名單時，目前分頁那位在等也要出橫幅', async t => {
  const host = banner(t)
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const boot = mountComponent({ render: () => null })
  t.after(() => boot.unmount())
  const { useDeskAsk } = await import('../../ui/pages/list/use-desk-ask.mjs')
  const opened = []
  let paneOnly
  const m = mountComponent({
    setup() {
      const { ref, reactive } = globalThis.Vue
      paneOnly = ref('list')
      useDeskAsk({ view: ref('chat'), ui: reactive({ active: 'f3' }), friends: ref([theirs]), pendingRows: ref([]), selfNode: 'me', signedIn: () => false, say: () => {}, hub: { on: () => {} }, paneOnly, open: id => opened.push(id) })
      return () => null
    },
  })
  t.after(() => m.unmount())
  assert.equal(host.current()?.text, '小丁 等待選擇')
  host.act('ask_pending')
  assert.deepEqual(opened, ['f3'])
  paneOnly.value = ''
  await globalThis.Vue.nextTick()
  assert.equal(host.current(), null, '兩欄並排：看得到那位，不另外出')
})

test('#4365 窄版停在對話時，對話窗格上方那一個宿主只畫詢問入口', t => {
  const host = banner(t)
  host.show({ key: 'ask_pending', text: '小丁 等待選擇', level: 'warn', priority: 80, action: '前往', onAction: () => {}, closable: false })
  host.show({ key: 'relogin_needed', text: '要重新登入', level: 'danger', priority: 90, action: '前往', onAction: () => {} })
  assert.equal(host.current().key, 'relogin_needed')
  assert.deepEqual([host.current('ask_pending').key, host.current('ask_pending').queued], ['ask_pending', 0])
  assert.equal(host.current('no_such'), null)
  assert.match(jsSource('ui/pages/list/list.html'), /<\/asn-phone-chat-head>\s*<asn-banner-host only="ask_pending context_near_full"><\/asn-banner-host>/)
})

test('#4365 只畫詢問入口的宿主掛起來之後，跟著橫幅出現與撤回', async t => {
  const host = createBannerHost({ log: () => {} })
  const m = mountComponent(AsnBannerHost, { host, only: 'ask_pending' })
  t.after(() => m.unmount())
  const shown = () => m.container.textContent.trim()
  host.show({ key: 'relogin_needed', text: '要重新登入', level: 'danger', priority: 90, action: '前往', onAction: () => {} })
  await m.nextTick()
  assert.equal(shown(), '', '別種橫幅不畫')
  host.show({ key: 'ask_pending', text: '小丁 等待選擇', level: 'warn', priority: 80, action: '前往', onAction: () => {}, closable: false })
  await m.nextTick()
  assert.match(shown(), /^小丁 等待選擇\s*前往$/)
  host.withdraw('ask_pending')
  await m.nextTick()
  assert.equal(shown(), '', '撤回後收掉，不改畫別種')
})

test('#4365 清單頁把開對話的函式與窄版窗格交給詢問入口', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /useDeskAsk\(\{[^}]*open: openChat, paneOnly \}/)
})

test('#4594 還沒進名單的暫時列在等：出橫幅、按「前往」開那一列；正在看它或不再等就撤掉', async t => {
  const host = banner(t)
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const boot = mountComponent({ render: () => null })
  t.after(() => boot.unmount())
  const { useDeskAsk } = await import('../../ui/pages/list/use-desk-ask.mjs')
  const { pendingFriend, withLaunchId } = await import('../../ui/lib/partner/partner.mjs')
  const { waiting } = await import('../helpers/desk-ask-rig.mjs')
  const base = pendingFriend({ node: 'w', device: '辦公室', name: '小甲', profileId: 'claude', mode: 'window', t0: 1 })
  const row = { ...withLaunchId([base], base.id, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee1')[0], stuck: 'permission', psm: waiting }
  const opened = []
  let ui, rows
  const m = mountComponent({
    setup() {
      const { ref, reactive } = globalThis.Vue
      ui = reactive({ active: idle.id })
      rows = ref([row])
      useDeskAsk({ view: ref('chat'), ui, friends: ref([idle]), pendingRows: rows, selfNode: 'me', signedIn: () => false, say: () => {}, hub: { on: () => {} }, paneOnly: ref(''), open: id => opened.push(id) })
      return () => null
    },
  })
  t.after(() => m.unmount())
  assert.equal(host.current()?.text, '小甲 等待選擇')
  assert.equal(host.act('ask_pending'), true)
  assert.deepEqual(opened, [row.id])
  ui.active = row.id
  await globalThis.Vue.nextTick()
  assert.equal(host.current(), null, '正在看那一列，不另外出')
  ui.active = idle.id
  rows.value = [{ ...row, stuck: '', psm: '' }]
  await globalThis.Vue.nextTick()
  assert.equal(host.current(), null, '不再等了就沒有')
})
