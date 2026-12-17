import test from 'node:test'
import assert from 'node:assert/strict'
import { own1, start, theirs, mine } from '../helpers/desk-ask-rig.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { registerSink, setForeground } from '../../ui/lib/notice/notify.mjs'
import { ARM_MS, POLL_MS } from '../../ui/lib/notice/perm-ask.mjs'

const idle = { ...mine, psm: '' }
const answered = { ...theirs, psm: '' }

function banner(t) {
  let cur = null
  const gone = []
  t.after(registerSink('系統通知', { show: m => { cur = m.text }, withdraw: k => { cur = null; gone.push(k) } }))
  setForeground(() => false)
  t.after(() => setForeground(null))
  return { gone, current: () => (cur === null ? null : { text: cur }) }
}

test('#4365 沒在看的那位在等：背景通知寫誰在等；視窗頂端不再有橫幅', async t => {
  const host = banner(t)
  const a = start(t, { friend: idle, roster: [idle, theirs], entry: true })
  await a.tick(0)
  assert.equal(host.current()?.text, '小丁 等待選擇')
  assert.deepEqual(a.opened, [])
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

test('#4365 那位不在等了：背景通知撤掉', async t => {
  const host = banner(t)
  const a = start(t, { friend: idle, roster: [idle, theirs], entry: true })
  await a.tick(0)
  assert.equal(host.current().text, '小丁 等待選擇')
  await a.rosterIs([idle, answered])
  assert.equal(host.current(), null)
  assert.deepEqual(host.gone, ['ask_pending'])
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

test('#4365 清單頁：窄版停在名單時，目前分頁那位在等也要發背景通知；兩欄並排就不另外發', async t => {
  const host = banner(t)
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const boot = mountComponent({ render: () => null })
  t.after(() => boot.unmount())
  const { useDeskAsk } = await import('../../ui/pages/list/use-desk-ask.mjs')
  let paneOnly
  const m = mountComponent({
    setup() {
      const { ref, reactive } = globalThis.Vue
      paneOnly = ref('list')
      useDeskAsk({ view: ref('chat'), ui: reactive({ active: 'f3' }), friends: ref([theirs]), pendingRows: ref([]), selfNode: 'me', signedIn: () => false, say: () => {}, hub: { on: () => {} }, paneOnly })
      return () => null
    },
  })
  t.after(() => m.unmount())
  assert.equal(host.current()?.text, '小丁 等待選擇')
  paneOnly.value = ''
  await globalThis.Vue.nextTick()
  assert.equal(host.current(), null, '兩欄並排：看得到那位，不另外發')
})

test('#4803 守門：視窗頂端橫幅宿主不再畫等待選擇；總表那一列沒有橫幅入口', () => {
  assert.match(jsSource('ui/pages/list/list.html'), /<asn-banner-host only="context_near_full"><\/asn-banner-host>/)
  assert.doesNotMatch(jsSource('ui/pages/list/list.html'), /only="ask_pending/)
  assert.match(jsSource('ui/lib/notice/message-table.mjs'), /key: 'ask_pending',\s*adjustable: false, place: \['E'\], also: \[\], entry: '',/)
})
