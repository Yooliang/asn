// #2746 存檔位置表（前端查詢那一半）：附件編號 → 'here'（存過、檔案還在原位）｜'moved'（存過、檔案被搬走或刪掉）。
// 單張圖、檔案卡、看大圖三處共用同一份對照；這支測純邏輯（每批上限、不重查、查不準維持上一次、亂序與競爭）。
// 掛上真的對話區的行為在 save-reveal-in-att-actions.test.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SAVED_BATCH_MAX, createSavedStates } from '../../ui/lib/photo/saved-state.mjs'

// 編號用真的附件編號長相（uuid v4），不是 a／b／c
const ids = n => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`)
const tick = () => new Promise(r => setTimeout(r, 0))

// 假的 Rust：table 是「有記錄的編號 → 狀態」；沒記錄的編號不出現在回應裡（合約：沒記錄＝從沒存過）
const fakeQuery = (table, calls) => async batch => { calls.push([...batch]); return batch.filter(id => table.has(id)).map(id => ({ id, state: table.get(id) })) }
const makeStore = (table, extra = {}) => {
  const calls = [], changes = []
  const store = createSavedStates({ query: fakeQuery(table, calls), onChange: (id, st) => changes.push([id, st]), ...extra })
  return { store, calls, changes }
}

test('每批最多 50 筆：120 個附件分成 50、50、20，每個編號只問一次', async () => {
  assert.equal(SAVED_BATCH_MAX, 50)
  const all = ids(120)
  const { store, calls } = makeStore(new Map())
  await store.sync(all)
  assert.deepEqual(calls.map(b => b.length), [50, 50, 20])
  assert.ok(calls.every(b => b.length <= SAVED_BATCH_MAX))
  assert.deepEqual(calls.flat(), all, '照順序、不重複、不漏')
})

test('同一批沒變就不重查；新增的才查，而且只查新增的那幾個', async () => {
  const all = ids(5)
  const { store, calls } = makeStore(new Map())
  await store.sync(all)
  await store.sync(all)
  await store.sync([...all].reverse())
  assert.equal(calls.length, 1, '同樣的編號再問一次不會再打到後端')
  const more = ids(7)
  await store.sync(more)
  assert.deepEqual(calls.at(-1), more.slice(5), '只查新來的 2 個')
})

test('查到什麼就是什麼：here、moved 進對照；沒有記錄的編號沒有鍵（從沒存過）', async () => {
  const [a, b, c] = ids(3)
  const { store, changes } = makeStore(new Map([[a, 'here'], [b, 'moved']]))
  await store.sync([a, b, c])
  assert.equal(store.get(a), 'here')
  assert.equal(store.get(b), 'moved')
  assert.equal(store.get(c), undefined)
  assert.deepEqual(changes, [[a, 'here'], [b, 'moved']], '沒記錄的編號不通知畫面')
})

test('查不準（unknown）：維持上一次的樣子，沒有上一次就什麼都不顯示', async () => {
  const [a, b] = ids(2)
  const table = new Map([[a, 'here'], [b, 'unknown']])
  const { store, changes } = makeStore(table)
  await store.sync([a, b])
  assert.equal(store.get(a), 'here')
  assert.equal(store.get(b), undefined, '第一次就查不準：不多顯示任何東西')
  table.set(a, 'unknown')
  await store.refresh()
  assert.equal(store.get(a), 'here', '之後查不準：還是上一次的 here')
  table.set(a, 'moved')
  await store.refresh()
  assert.equal(store.get(a), 'moved')
  table.set(a, 'unknown')
  await store.refresh()
  assert.equal(store.get(a), 'moved', '上一次是 moved 就維持 moved（原本的存檔鈕不會又消失）')
  assert.deepEqual(changes, [[a, 'here'], [a, 'moved']], '值沒變就不通知')
})

test('查詢失敗（逾時、讀不到）：維持上一次的樣子，不丟例外，下一次還會再查', async () => {
  const [a] = ids(1)
  let boom = false
  const calls = []
  const store = createSavedStates({ query: async batch => { calls.push(batch); if (boom) throw new Error('逾時'); return [{ id: a, state: 'here' }] }, onChange: () => {} })
  await store.sync([a])
  assert.equal(store.get(a), 'here')
  boom = true
  await store.refresh()
  assert.equal(store.get(a), 'here', '失敗不把 here 弄掉')
  boom = false
  await store.refresh()
  assert.equal(calls.length, 3, '失敗的那一次不算「問過了」，之後照樣再問')
  const fresh = createSavedStates({ query: async () => { throw new Error('讀不到') } })
  await fresh.sync([a])
  assert.equal(fresh.get(a), undefined)
  await fresh.sync([a])
  assert.equal(fresh.get(a), undefined)
})

test('refresh（視窗取得焦點）：把目前要看的編號整批重查，檔案被搬走就變 moved、搬回來又變 here', async () => {
  const all = ids(3)
  const table = new Map(all.map(id => [id, 'here']))
  const { store, calls } = makeStore(table)
  await store.sync(all)
  assert.equal(calls.length, 1)
  table.set(all[1], 'moved')
  await store.refresh()
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], all, '整批重查')
  assert.equal(store.get(all[1]), 'moved')
  table.set(all[1], 'here')
  await store.refresh()
  assert.equal(store.get(all[1]), 'here')
})

test('回應裡沒有的編號＝後端沒有這筆記錄：之前標過的 here 會被清掉', async () => {
  const [a] = ids(1)
  const table = new Map([[a, 'here']])
  const { store, changes } = makeStore(table)
  await store.sync([a])
  table.delete(a)
  await store.refresh()
  assert.equal(store.get(a), undefined)
  assert.deepEqual(changes.at(-1), [a, undefined])
})

test('存檔成功直接標 here；比它早送出、晚回來的查詢結果不能把它蓋掉', async () => {
  const [a] = ids(1)
  let release
  const gate = new Promise(r => { release = r })
  const store = createSavedStates({ query: async () => { await gate; return [] }, onChange: () => {} })
  const p = store.sync([a])          // 這一次查詢在存檔之前就送出了，答案是「沒有記錄」
  await tick()
  store.mark(a)                      // 使用者剛好把它存好
  assert.equal(store.get(a), 'here')
  release()
  await p
  assert.equal(store.get(a), 'here', '舊的答案不採信')
  const rows = []
  const store2 = createSavedStates({ query: async b => { rows.push(b); return [{ id: a, state: 'here' }] } })
  store2.mark(a)
  await store2.sync([a])
  assert.equal(rows.length, 0, '剛標好的不必馬上再問一次')
  await store2.refresh()
  assert.equal(rows.length, 1, '下一次焦點才會重查')
})

test('兩次查詢亂序回來：只認最後送出的那一次', async () => {
  const [a] = ids(1)
  const pending = []
  const store = createSavedStates({ query: () => new Promise(r => pending.push(r)), onChange: () => {} })
  const first = store.sync([a])
  await tick()
  const second = store.refresh()
  await tick()
  assert.equal(pending.length, 2)
  pending[1]([{ id: a, state: 'moved' }])   // 新的先回來
  await second
  pending[0]([{ id: a, state: 'here' }])    // 舊的才回來
  await first
  assert.equal(store.get(a), 'moved')
})

test('後端回來的東西不盡可信：不是陣列、狀態不認得、不是這一批的編號，一律不採信也不丟例外', async () => {
  const [a, b] = ids(2)
  const answers = [
    null,
    { id: a, state: 'here' },
    [{ id: a, state: 'weird' }, { id: 42, state: 'here' }, null, 'x', { id: ids(3)[2], state: 'here' }],
  ]
  let n = 0
  const store = createSavedStates({ query: async () => answers[n++] })
  await store.sync([a, b])
  await store.refresh()
  await store.refresh()
  assert.equal(store.get(a), undefined)
  assert.equal(store.get(b), undefined)
  assert.equal(store.get(ids(3)[2]), undefined, '沒問過的編號不會憑空出現')
})

test('recheck：開資料夾失敗之後針對那一個編號再問一次，不受「問過了」擋', async () => {
  const [a, b] = ids(2)
  const table = new Map([[a, 'here'], [b, 'here']])
  const { store, calls } = makeStore(table)
  await store.sync([a, b])
  table.set(a, 'moved')
  await store.recheck([a])
  assert.deepEqual(calls.at(-1), [a], '只問那一個')
  assert.equal(store.get(a), 'moved')
  assert.equal(store.get(b), 'here')
})

// ---- 第二版：「可以直接開啟檔案」（Rust 回 can_open，放行清單由 Rust 決定，前端只照單全收） ----
const asked = (table, calls = []) => async batch => { calls.push([...batch]); return batch.filter(id => table.has(id)).map(id => ({ id, ...table.get(id) })) }

test('#2746 第二版：can_open 為 true 且狀態是 here 才記成 canOpen；沒給、不是布林 true、搬走了一律 false', async () => {
  const [a, b, c, d, e] = ids(5)
  const table = new Map([
    [a, { state: 'here', can_open: true }], [b, { state: 'here', can_open: false }], [c, { state: 'here' }],
    [d, { state: 'moved', can_open: true }], [e, { state: 'here', can_open: 'true' }],
  ])
  const store = createSavedStates({ query: asked(table) })
  await store.sync([a, b, c, d, e])
  assert.deepEqual([a, b, c, d, e].map(id => store.canOpen(id)), [true, false, false, false, false])
  assert.deepEqual([a, b, c, d, e].map(id => store.get(id)), ['here', 'here', 'here', 'moved', 'here'], '狀態照舊，canOpen 另外問')
  assert.equal(store.canOpen(ids(6)[5]), false, '沒查過、沒存過的編號：不能開')
  assert.equal(store.canOpen(undefined), false)
})

test('#2746 第二版：onChange 帶 canOpen；只有 canOpen 變了也要通知畫面（可開 → 不可開），沒變就不吵', async () => {
  const [a] = ids(1)
  const table = new Map([[a, { state: 'here', can_open: true }]])
  const changes = []
  const store = createSavedStates({ query: asked(table), onChange: (id, st, open) => changes.push([id, st, open]) })
  await store.sync([a])
  await store.refresh()
  assert.deepEqual(changes, [[a, 'here', true]], '同樣的答案不重複通知')
  table.set(a, { state: 'here', can_open: false })
  await store.refresh()
  table.set(a, { state: 'moved' })
  await store.refresh()
  table.delete(a)
  await store.refresh()
  assert.deepEqual(changes, [[a, 'here', true], [a, 'here', false], [a, 'moved', false], [a, undefined, false]])
  assert.equal(store.canOpen(a), false)
})

test('#2746 第二版：查不準（unknown）或查詢失敗時，canOpen 也維持上一次的樣子', async () => {
  const [a] = ids(1)
  const table = new Map([[a, { state: 'here', can_open: true }]])
  let boom = false
  const store = createSavedStates({ query: async batch => { if (boom) throw new Error('逾時'); return asked(table)(batch) } })
  await store.sync([a])
  table.set(a, { state: 'unknown', can_open: false })
  await store.refresh()
  assert.equal(store.canOpen(a), true, 'unknown：維持上一次的可開')
  boom = true
  await store.refresh()
  assert.equal(store.canOpen(a), true, '查詢失敗：維持上一次的可開')
  assert.equal(store.get(a), 'here')
})

test('#2746 第二版：剛存好（mark）→ here 但先當作不能直接開；recheck 之後才依 Rust 的答案補上 canOpen', async () => {
  const [a, b] = ids(2)
  const table = new Map([[a, { state: 'here', can_open: true }], [b, { state: 'here', can_open: false }]])
  const calls = []
  const store = createSavedStates({ query: asked(table, calls) })
  store.mark(a); store.mark(b)
  assert.deepEqual([store.get(a), store.canOpen(a)], ['here', false], '還沒問 Rust：保守當作不能直接開')
  assert.equal(calls.length, 0, 'mark 本身不去問')
  await store.recheck([a, b])
  assert.deepEqual([store.canOpen(a), store.canOpen(b)], [true, false])
  table.set(a, { state: 'moved' })
  await store.refresh()
  store.mark(a)   // 又存了一次：之前是搬走，現在重新是 here，canOpen 回到先不信
  assert.deepEqual([store.get(a), store.canOpen(a)], ['here', false])
})

test('#2746 第二版：比 mark 更早送出的查詢答案不能把 canOpen 設回去（舊答案說可開，剛存好的路徑可能已經是別的副檔名）', async () => {
  const [a] = ids(1)
  let release
  const gate = new Promise(r => { release = r })
  const store = createSavedStates({ query: async () => { await gate; return [{ id: a, state: 'here', can_open: true }] } })
  const p = store.sync([a])
  await tick()
  store.mark(a)
  release(); await p
  assert.equal(store.canOpen(a), false, '舊答案不採信')
})
