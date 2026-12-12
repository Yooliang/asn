// #3530：按了「關掉」，重開 ASN 後不能又跳出來（橋還沒查過時的空清單不能洗掉記錄）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildLocalNotices, createLocalNoticeStore } from '../../ui/lib/notice/notice-local.mjs'
import { createKeylessWatch } from '../../ui/lib/partner/keyless-watch.mjs'

const memStore = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)) } }
const LIST = { removable: ['甲'], config: ['乙'] }
const checked = keyless => ({ keyless, keyless_checked: true, keyless_removing: false, keyless_remove_fail: false })
const boot = (storage, snap) => {
  const watch = createKeylessWatch({ status: async () => snap })
  const store = createLocalNoticeStore({ storage })
  return { watch, store, sync: async () => { await watch.refresh(); store.prune({ keyless: watch.st.loaded ? watch.st : null, unnumberedList: [] }) } }
}

test('_3530_關掉後重開_先收到還沒查的空清單_查完仍同一批_不再提醒', async () => {
  const storage = memStore()
  const first = boot(storage, checked(LIST))
  await first.sync()
  const [row] = buildLocalNotices({ keyless: first.watch.st, dismissed: first.store.st })
  assert.ok(row && row.batch, '前提：關之前有一則通知')
  first.store.dismiss(row)
  assert.equal(first.store.st.keyless, row.batch)

  const reopened = boot(storage, { keyless: { removable: [], config: [] }, keyless_checked: false })
  await reopened.sync()
  assert.equal(reopened.watch.st.loaded, false, '前提：還沒查過不算讀到')
  assert.equal(reopened.store.st.keyless, row.batch, '還沒查過：記錄不能被清')

  const answered = boot(storage, checked(LIST))
  await answered.sync()
  assert.equal(answered.watch.st.loaded, true)
  assert.deepEqual(buildLocalNotices({ keyless: answered.watch.st, dismissed: answered.store.st }), [], '查完仍是同一批：不再提醒')
})

test('_3530_舊版後端沒有已查過欄位_當成還沒查過', async () => {
  const storage = memStore()
  const first = boot(storage, checked(LIST))
  await first.sync()
  first.store.dismiss(buildLocalNotices({ keyless: first.watch.st, dismissed: first.store.st })[0])
  const kept = first.store.st.keyless
  assert.ok(kept, '前提：有記錄')
  const old = boot(storage, { keyless: { removable: [], config: [] }, keyless_removing: false, keyless_remove_fail: false })
  await old.sync()
  assert.equal(old.watch.st.loaded, false)
  assert.equal(old.store.st.keyless, kept)
})

test('_3530_真的修好後又壞掉的同一位_照舊再提醒', async () => {
  const storage = memStore()
  const a = boot(storage, checked(LIST))
  await a.sync()
  a.store.dismiss(buildLocalNotices({ keyless: a.watch.st, dismissed: a.store.st })[0])
  assert.ok(a.store.st.keyless, '前提：有記錄')
  const fixed = boot(storage, checked({ removable: [], config: [] }))
  await fixed.sync()
  assert.equal(fixed.store.st.keyless, '', '查過了確實沒有：記錄清掉')
  const broken = boot(storage, checked(LIST))
  await broken.sync()
  assert.equal(buildLocalNotices({ keyless: broken.watch.st, dismissed: broken.store.st }).length, 1)
})

test('_3530_接線守門_畫面只在查過後才拿清單去清記錄', () => {
  const src = readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /localDismiss\.prune\(\{ keyless: keyless\.loaded \? keyless : null/)
})
