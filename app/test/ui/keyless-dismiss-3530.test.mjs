import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildLocalNotices, createLocalNoticeStore, readDismissed } from '../../ui/lib/notice/notice-local.mjs'
import { createKeylessWatch } from '../../ui/lib/partner/keyless-watch.mjs'

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const memStore = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)) } }
const OLD = { removable: ['舊甲'], config: ['舊乙'] }
const NONE = { removable: [], config: [] }

function openAsn(storage, replies) {
  const queue = [...replies]
  const watch = createKeylessWatch({ status: async () => queue.shift(), remove: async () => ({}) })
  const store = createLocalNoticeStore({ storage })
  const sync = async () => {
    await watch.refresh()
    store.prune({ keyless: watch.st.loaded ? watch.st : null, unnumberedList: [] })
    return buildLocalNotices({ keyless: watch.st, dismissed: store.st })
  }
  return { store, sync }
}

test('_3530_關掉後重開_先收到還沒查的空清單不清記錄_查完仍是同一批不再提醒', async () => {
  const storage = memStore()
  const first = openAsn(storage, [{ running: true, keyless: OLD, keyless_checked: true }])
  const [row] = await first.sync()
  assert.ok(row, '前提：第一次開有這則通知')
  first.store.dismiss(row)
  const again = openAsn(storage, [
    { running: false, keyless: NONE, keyless_checked: false },
    { running: true, keyless: NONE, keyless_checked: false },
    { running: true, keyless: OLD, keyless_checked: true },
  ])
  assert.deepEqual(await again.sync(), [], '橋還沒在跑')
  assert.equal(readDismissed(storage).keyless, row.batch, '橋還沒在跑：關掉的記錄不能被清掉')
  assert.deepEqual(await again.sync(), [], '橋剛起來還沒查')
  assert.equal(readDismissed(storage).keyless, row.batch, '還沒查過：關掉的記錄不能被清掉')
  assert.equal((await again.sync()).length, 0, '查完仍是同一批：不再提醒')
})

test('_3530_舊版後端沒有是否查過的欄位_當成還沒查過_不清記錄', async () => {
  const storage = memStore()
  const first = openAsn(storage, [{ running: true, keyless: OLD, keyless_checked: true }])
  first.store.dismiss((await first.sync())[0])
  const old = openAsn(storage, [{ running: true, keyless: NONE }, { running: true, keyless: OLD }])
  await old.sync()
  await old.sync()
  assert.notEqual(readDismissed(storage).keyless, '', '沒有欄位的空清單不能拿來清記錄')
})

test('_3530_查過了真的沒有才清記錄_同一位之後又壞了照舊再提醒', async () => {
  const storage = memStore()
  const asn = openAsn(storage, [
    { running: true, keyless: OLD, keyless_checked: true },
    { running: true, keyless: NONE, keyless_checked: true },
    { running: true, keyless: OLD, keyless_checked: true },
  ])
  asn.store.dismiss((await asn.sync())[0])
  assert.deepEqual(await asn.sync(), [])
  assert.equal(readDismissed(storage).keyless, '', '查過了、沒有：記錄清掉')
  assert.equal((await asn.sync()).length, 1, '修好後又壞了：再提醒')
})

test('_3530_守門_畫面讀的欄位名與電腦版回報的同字_名單同步只在查過時才拿清單去清記錄', () => {
  assert.match(read('src-tauri/src/bridge/mod.rs'), /pub keyless_checked: bool,/)
  assert.match(read('ui/lib/partner/keyless-watch.mjs'), /s\?\.keyless_checked === true/)
  assert.match(read('ui/pages/list/core-roster.mjs'), /keyless: keyless\.loaded \? keyless : null/)
})
