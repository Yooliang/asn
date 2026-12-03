// #2479：夥伴資料檔（目錄存檔）一直讀不成時，收信會暫停；橋讀不成滿 5 分鐘就讓 Status 的 partner_directory_fail 變真，
// 主畫面沿用「夥伴資料同步不上」那條橫幅元件，多一種文案（沒有「重試」：橋每輪自己重讀）。恢復就收掉。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PartnerSyncBar, PARTNER_DIRECTORY_ACTION, PARTNER_DIRECTORY_TEXT, PARTNER_SYNC_TEXT, createPartnerSyncWatch } from '../ui/lib/partner-sync-bar.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
const noWait = () => Promise.resolve()

// 假的橋：directory＝夥伴資料檔讀不成滿門檻；同步失敗的欄位故意也放著，確認兩種文案各看各的欄位
function fakeBridge() {
  const b = { directory: false, syncFail: false }
  b.status = async () => ({ partner_directory_fail: b.directory, partner_sync_fail: b.syncFail, partner_sync_retrying: false })
  return b
}

test('橋回報資料檔讀不成才出現、讀成了就收掉；同步失敗的旗標不會讓這一種文案出現', async () => {
  const b = fakeBridge()
  const w = createPartnerSyncWatch({ status: b.status, retry: async () => ({}), delay: noWait })
  await w.refresh()
  assert.equal(w.st.directory, false, '沒事不出現')
  b.syncFail = true
  await w.refresh()
  assert.equal(w.st.directory, false, '只看自己的欄位')
  assert.equal(w.st.show, true, '同步失敗那一條照舊')
  b.syncFail = false
  b.directory = true
  await w.refresh()
  assert.equal(w.st.directory, true)
  assert.equal(w.st.show, false, '兩種文案各自獨立')
  b.directory = false
  await w.refresh()
  assert.equal(w.st.directory, false, '讀成了就收')
})

test('取不到狀態（舊版後端、橋沒在跑）不顯示', async () => {
  const b = fakeBridge()
  b.directory = true
  let broken = false
  const w = createPartnerSyncWatch({ status: async () => { if (broken) throw new Error('沒有這個指令'); return b.status() }, retry: async () => ({}), delay: noWait })
  await w.refresh()
  assert.equal(w.st.directory, true)
  broken = true
  await w.refresh()
  assert.equal(w.st.directory, false)
  assert.equal(w.st.show, false)
})

test('舊版橋的狀態沒有這個欄位：不出現', async () => {
  const w = createPartnerSyncWatch({ status: async () => ({ partner_sync_fail: false }), retry: async () => ({}), delay: noWait })
  await w.refresh()
  assert.equal(w.st.directory, false)
})

test('用既有橫幅元件 AsnNote 的 warn 橫幅版加一種文案；文案是使用者的話：講現象、影響、怎麼辦，不含檔名與代號', () => {
  const t = PartnerSyncBar.template
  // #2425 守門：warn 一定要附動作；沒有「重試」可按，動作是開記錄資料夾（回報時要附記錄）
  assert.match(t, /<asn-note v-if="directory" kind="warn" banner>\{\{ PARTNER_DIRECTORY_TEXT \}\}<template #action><asn-button level="text" @click="\$emit\('open-log'\)">\{\{ PARTNER_DIRECTORY_ACTION \}\}<\/asn-button><\/template><\/asn-note>/)
  assert.equal(PARTNER_DIRECTORY_ACTION, '開啟記錄資料夾')
  assert.match(t, /<asn-note v-if="show" kind="warn" banner>/, '原本那一條還在')
  assert.notEqual(PARTNER_DIRECTORY_TEXT, PARTNER_SYNC_TEXT)
  assert.match(PARTNER_DIRECTORY_TEXT, /收信暫停/)
  assert.match(PARTNER_DIRECTORY_TEXT, /重開 ASN/)
  assert.match(PARTNER_DIRECTORY_TEXT, /回報/)
  assert.doesNotMatch(PARTNER_DIRECTORY_TEXT, /partner|json|HTTP|bridge\.log|ui\.log|version|\\|\//i)
  assert.equal(PartnerSyncBar.props.directory.type, Boolean)
})

test('沒有新增畫面元件或樣式 class：註冊的還是原來那個 partner-sync-bar', () => {
  const js = read('ui/list.js')
  assert.equal(js.match(/app\.component\('partner-sync-bar'/g).length, 1)
  assert.doesNotMatch(js, /partner-directory-bar|PartnerDirectoryBar/)
  assert.match(read('ui/list.html'), /<partner-sync-bar [^>]*:directory="partnerSync\.directory"/)
})

test('接線：Rust 端 Status 帶這個欄位、橋有設旗標與恢復；門檻 5 分鐘；log 只寫原因類別與持續多久', () => {
  const mod = read('src-tauri/src/bridge/mod.rs')
  assert.match(mod, /pub partner_directory_fail: bool/)
  assert.match(mod, /partner_directory_fail: g\.running\.as_ref\(\)\.is_some_and\(\|r\| r\.directory_health\.failing\(\)\)/)
  const stall = read('src-tauri/src/bridge/core/identity/stall.rs')
  assert.match(stall, /const STALL_TELL_MS: u64 = 300_000/)
  assert.match(stall, /self\.identity\.health\.set_failing\(true\)/)
  assert.match(stall, /self\.identity\.health\.set_failing\(false\)/)
  const lines = stall.split('\n').filter(l => /self\.log\.line\(/.test(l)).join('\n')
  assert.doesNotMatch(lines, /work_dir|PARTNER_DIRECTORY_FILE|\{e\}|\{file\}/, 'log 不寫路徑與系統原文')
})
