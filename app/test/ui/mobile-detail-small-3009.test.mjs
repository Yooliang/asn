// #3009 第 3、4 項：指紋清單讀不到時「指紋」區不能整塊消失；停在移除確認時那台上線，「確定移除」要變灰並說明。
// 畫面掛真的 AsnDeviceDetail，設備列走真的 acctDeviceTree，接線與移除確認那一段直接取自 m.html。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnNote } from '../../ui/lib/core/ui-kit.mjs'
import { ACTION_TEXT, DEVICE_TEXT, canRemoveRow } from '../../ui/lib/device/device-order.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { createRemoteUpdateFlow } from '../../ui/lib/update/remote-update-flow.mjs'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { fid } from '../fake-relay.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { mountComponent } from '../helpers/render.mjs'

const HTML = fs.readFileSync(new URL('../../ui/pages/m/m.html', import.meta.url), 'utf8')
const WIRE = [/:known="[^"]*"/, /:error="kp\.error"/, /:known-error="[^"]*"/, /:note="vp[^"]*"/].map(re => re.exec(HTML)?.[0] ?? '').join(' ')
const CONFIRM = /<template v-else-if="acctSw\.phase === 'rm'">([\s\S]*?)<\/template>/.exec(HTML)?.[1]

const friend = (node, name, status = 'online') => ({ id: fid(node, name), node, agent: name, nick: name, status, kind: 'claude', lastAt: 0 })
const rowOf = (key, status = 'online') => acctDeviceTree({
  selfNode: 'P',
  friends: [friend('Q', 'a', status), { ...friend('C', 'c'), cloudNode: true }],
  nodeOrder: ['P', 'Q', 'C'],
  reports: { C: { loading: false, asnOnline: false, reportedAt: '', msg: '', list: [] } },
}).find(d => d.key === key)

const UNREAD = '暫時讀不到指紋紀錄'

const openDetail = (first, state = {}) => {
  const box = {}
  const Host = {
    components: { AsnDeviceDetail },
    setup() {
      const { reactive, shallowRef } = globalThis.Vue
      box.dev = shallowRef(first)
      box.kp = reactive({ error: '', listError: '' })
      box.vp = reactive({ noteOwn: false, note: '' })
      box.known = shallowRef(state.known ?? null)
      return { dev: box.dev, kp: box.kp, vp: box.vp, curKnown: box.known }
    },
    template: `<div><asn-device-detail layout="stack" :dev="dev" ${WIRE}><template #fp><p class="fp-row">指紋列</p></template><template #after><p class="after-block">引導卡</p></template></asn-device-detail></div>`,
  }
  const m = mountComponent(Host)
  const section = () => m.findAll('h4.m-dv-sech').find(h => h.textContent.trim() === '指紋')?.parentElement ?? null
  return {
    m, box, section,
    inside: () => [...section().querySelectorAll('.m-err, .fp-row')].map(e => e.textContent.trim()),
    errors: () => m.findAll('.m-err').map(e => e.textContent.trim()),
    order: () => m.findAll('.fp-row, .m-err, .after-block').map(e => e.textContent.trim()),
  }
}

test('#3009 認得的電腦清單讀不到：「指紋」區照樣在、原因寫在區裡，頁尾不重複', async () => {
  const v = openDetail(rowOf('Q'))
  try {
    assert.ok(!v.section(), '沒有紀錄、也沒讀失敗：照舊不畫')
    Object.assign(v.box.kp, { error: UNREAD, listError: UNREAD })
    await v.m.nextTick()
    assert.deepEqual(v.inside(), [UNREAD])
    assert.deepEqual(v.errors(), [UNREAD])
    v.box.kp.error = ''   // 進出詳情會清掉操作的錯誤；清單讀不到的狀態不受影響
    await v.m.nextTick()
    assert.deepEqual(v.inside(), [UNREAD])
    v.box.known.value = { node: 'Q', firstSeenMs: 0 }   // 讀回來了
    v.box.kp.listError = ''
    await v.m.nextTick()
    assert.deepEqual(v.inside(), ['指紋列'])
    assert.deepEqual(v.errors(), [])
  } finally { v.m.unmount() }
})

test('#3009 這台自己與雲端沒有指紋區：清單讀不到的原因照舊在頁尾', async () => {
  for (const key of ['P', 'C']) {
    const v = openDetail(rowOf(key))
    try {
      Object.assign(v.box.kp, { error: UNREAD, listError: UNREAD })
      await v.m.nextTick()
      assert.ok(!v.section(), key)
      assert.deepEqual(v.errors(), [UNREAD], key)
    } finally { v.m.unmount() }
  }
})

test('#3009 「確認指紋」失敗的句子緊接著指紋列，不隔著引導卡', async () => {
  const v = openDetail(rowOf('Q'), { known: { node: 'Q', firstSeenMs: 0 } })
  try {
    Object.assign(v.box.vp, { noteOwn: true, note: '沒有確認成功' })
    await v.m.nextTick()
    assert.deepEqual(v.order(), ['指紋列', '沒有確認成功', '引導卡'])
  } finally { v.m.unmount() }
})

test('#3009 清單讀不到的狀態只由讀清單改：成功清掉、失敗記下', () => {
  const js = jsSource('ui/pages/m/m.js')
  assert.match(js, /kp\.list = await knownPeers\.list\(keepForgotten\); kp\.loaded = true; kp\.error = kp\.listError = '' \}/)
  assert.match(js, /kp\.error = kp\.listError = knownErrorText\(e\)/)
  assert.equal(js.match(/listError =/g).length, 2)
})

test('#3009 停在移除確認時那台上線：「確定移除」變灰並寫原因，再離線又可按', async () => {
  // 下面的樣板用假的 setup 掛：另外確認手機頁真的把這三個交給樣板
  assert.match(jsSource('ui/pages/m/m.js'), /return \{[\s\S]*\bacctCanRemove, [^\n]*\bacctRemoveNow\b/)
  const box = {}
  const removed = []
  const Host = {
    components: { AsnNote },
    setup() {
      const { computed, shallowRef } = globalThis.Vue
      box.dev = shallowRef(rowOf('Q', 'offline'))
      return { acctCanRemove: computed(() => canRemoveRow(box.dev.value)), acctRemoveText: '要移除嗎', acctRemoveNow: () => removed.push(1), acctBackToPick: () => {}, DEVICE_TEXT, ACTION_TEXT }
    },
    template: `<div>${CONFIRM}</div>`,
  }
  const m = mountComponent(Host)
  const yes = () => m.findAll('button').find(b => b.textContent.trim() === DEVICE_TEXT.removeYes)
  const why = () => m.findAll('.asn-note').map(e => e.textContent.trim())
  try {
    assert.equal(box.dev.value.online, false, '前提：離線')
    assert.equal(yes().disabled, false)
    assert.deepEqual(why(), [])
    box.dev.value = rowOf('Q', 'online')
    await m.nextTick()
    assert.equal(yes().disabled, true)
    assert.deepEqual(why(), ['離線後才能移除'])
    box.dev.value = rowOf('Q', 'offline')
    await m.nextTick()
    assert.equal(yes().disabled, false)
    assert.deepEqual(why(), [])
  } finally { m.unmount() }
})

// 第 6 項：送出與輪詢那一支（電腦名單也用它）。查詢與送出都由測試決定什麼時候回來
const flowRig = () => {
  const asks = [], sends = []
  const later = (list, extra = {}) => new Promise((resolve, reject) => list.push({ resolve, reject, ...extra }))
  const mine = { value: { A: null, B: null } }, errs = {}
  const flow = createRemoteUpdateFlow({
    mine, errs, errorText: e => `失敗：${e}`, isHidden: () => false,
    api: { remoteStatus: () => later(asks), remoteRequest: node => later(sends, { node }) },
    setTimer: () => 1, clearTimer: () => {},
  })
  const status = (a, b = null) => ({ nodes: [{ id: 'A', update: a }, { id: 'B', update: b }] })
  const states = () => [mine.value.A?.state ?? null, mine.value.B?.state ?? null]
  const turn = () => new Promise(r => setImmediate(r))
  return { flow, asks, sends, errs, status, states, turn }
}

test('#3009 按下「更新」之前、之間發出的查詢晚回來，不蓋掉「已送出」；送完後發的照常套用', async () => {
  const r = flowRig()
  const before = r.flow.refresh()
  const pressed = r.flow.request('A')
  const during = r.flow.refresh()
  r.asks[1].resolve(r.status(null)); await during
  assert.deepEqual(r.states(), ['pending', null], '送出中發的查詢')
  r.sends[0].resolve({}); await r.turn()
  r.asks[0].resolve(r.status(null)); await before
  assert.deepEqual(r.states(), ['pending', null], '按下前發的查詢，送完後才回來')
  r.asks[2].resolve(r.status({ state: 'taken' })); await pressed
  assert.deepEqual(r.states(), ['taken', null])
})

test('#3009 送出失敗：晚回來的舊查詢不能把失敗前的狀態蓋回來', async () => {
  const r = flowRig()
  const before = r.flow.refresh()
  const pressed = r.flow.request('A')
  r.sends[0].reject('沒送到'); await r.turn()
  r.asks[0].resolve(r.status({ state: 'failed', detail: '上一次的' })); await before
  assert.deepEqual([r.states(), r.errs.A], [[null, null], '失敗：沒送到'])
  r.asks[1].resolve(r.status(null)); await pressed
  assert.deepEqual(r.states(), [null, null])
})

test('#3009 同時更新兩台：一台送完的查詢照常套用它自己，另一台還在送就維持「已送出」', async () => {
  const r = flowRig()
  const a = r.flow.request('A')
  const b = r.flow.request('B')
  r.sends[0].resolve({}); await r.turn()
  r.asks[0].resolve(r.status({ state: 'taken' })); await a
  assert.deepEqual(r.states(), ['taken', 'pending'])
  r.sends[1].resolve({}); await r.turn()
  r.asks[1].resolve(r.status({ state: 'taken' }, { state: 'pending' })); await b
  assert.deepEqual(r.states(), ['taken', 'pending'])
})
