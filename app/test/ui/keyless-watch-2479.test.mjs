// #2479 C2-2：缺固定編號、沒載入的內建通道舊筆不列成夥伴；名冊裡的可以整批移除（先確認）。手機沒有這條路。
// #2702：橫幅拿掉，改成通知分頁的一則通知（畫面測試在 notice-local-2702.test.mjs）；這支只測狀態與動作（keyless-watch.mjs）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createKeylessWatch } from '../../ui/lib/partner/keyless-watch.mjs'

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const noWait = () => Promise.resolve()

// 假的橋：移除要「做兩次狀態讀取」才做完；unfinished＝做完後哪些還在（模擬一份名冊讀不懂）
function fakeBridge({ removable = ['甲', '乙'], config = [], unfinished = null } = {}) {
  const b = { removable, config, left: 0, fail: false, calls: [] }
  const snap = () => ({ keyless: { removable: b.removable, config: b.config }, keyless_removing: b.left > 0, keyless_remove_fail: b.fail })
  b.status = async () => snap()
  b.remove = async (...args) => { b.calls.push(args); b.left = 2; return snap() }
  b.delay = async () => {
    b.left = Math.max(0, b.left - 1)
    if (b.left === 0) { b.fail = unfinished !== null; b.removable = unfinished ?? [] }
  }
  return b
}
const view = st => ({ removable: [...st.removable], config: [...st.config], removing: st.removing, failed: st.failed })
const NOTHING = { removable: [], config: [], removing: false, failed: false }

test('_2479_c2_橫幅清單照橋回報_取不到或沒有欄位就什麼都沒有', async () => {
  const b = fakeBridge({ config: ['丙'] })
  const w = createKeylessWatch({ status: b.status, remove: b.remove, delay: noWait })
  assert.deepEqual(view(w.st), NOTHING)
  await w.refresh()
  assert.deepEqual(view(w.st), { removable: ['甲', '乙'], config: ['丙'], removing: false, failed: false })
  for (const status of [async () => { throw new Error('沒有這個指令') }, async () => ({ running: true })]) {
    const old = createKeylessWatch({ status, remove: b.remove, delay: noWait })
    await old.refresh()
    assert.deepEqual(view(old.st), NOTHING)
  }
})

test('_2479_c2_移除指令不帶參數_進行中再按與定時讀取都不干擾_做完清單收掉', async () => {
  const b = fakeBridge()
  let during = null
  const w = createKeylessWatch({
    status: b.status, remove: b.remove,
    delay: async () => {
      // 定時讀取剛好撞上：不能把按鈕提早放開
      await w.refresh()
      during ??= view(w.st)
      await b.delay()
    },
  })
  await w.refresh()
  const first = w.remove()
  assert.equal(w.st.removing, true)
  await Promise.all([first, w.remove(), w.remove()])
  assert.deepEqual(b.calls, [[]], '只送一次、沒有參數')
  assert.equal(during?.removing, true)
  assert.deepEqual(view(w.st), NOTHING)
})

test('_2479_c2_要求還沒送到橋時撞上定時讀取_按鈕不提早放開', async () => {
  const b = fakeBridge()
  const waiting = []
  const w = createKeylessWatch({ status: b.status, delay: b.delay, remove: async () => { await new Promise(r => waiting.push(r)); return b.remove() } })
  await w.refresh()
  const first = w.remove()
  await w.refresh()   // 橋還沒收到要求：讀到的是「沒有在移除」
  assert.equal(w.st.removing, true)
  const second = w.remove()
  waiting.forEach(r => r())
  await Promise.all([first, second])
  assert.equal(b.calls.length, 1)
})

test('_2479_c2_移除沒全部成功或要求沒送到_講沒成功_按鈕放開可再按', async () => {
  const half = fakeBridge({ unfinished: ['乙'] })
  const w = createKeylessWatch({ status: half.status, remove: half.remove, delay: half.delay })
  await w.refresh()
  await w.remove()
  assert.deepEqual(view(w.st), { removable: ['乙'], config: [], removing: false, failed: true })
  await w.remove()
  assert.equal(half.calls.length, 2, '放開後可以再按')
  const b = fakeBridge()
  const down = createKeylessWatch({ status: b.status, remove: async () => { throw new Error('收發信功能目前沒有在運作') }, delay: noWait })
  await down.refresh()
  await down.remove()
  assert.deepEqual(view(down.st), { removable: ['甲', '乙'], config: [], removing: false, failed: true })
})

test('_2479_c2_範本的每個工作者都有固定編號_彼此不同', () => {
  const ex = JSON.parse(read('../shared/agents.example.json'))
  assert.ok(ex.workers.length >= 3, '前提：讀得到範本的工作者')
  const ids = ex.workers.map(w => w.worker_id)
  assert.ok(ids.every(id => typeof id === 'string' && id.trim()), JSON.stringify(ids))
  assert.equal(new Set(ids).size, ids.length)
  assert.match(ex._說明, /worker_id/)
})
