// #2746 手機版：存好時記下外殼給的項目位址、顯示附件時批次問外殼「這幾個項目還在不在」（lib/mobile/mobile-saved.mjs）。
// 擁有者 12-06：「記錄下來之後那個位置如果沒東西就應該可以被下載，如果東西存在那就是變成可以開啟資料夾」。
// 這支測純邏輯（用真的 androidBridge、createPhoneSaved 加假的 Rust 與假的外殼，見 helpers/phone-shell.mjs）；掛上真的對話區的行為在 mobile-saved-pane-2746.test.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { androidBridge, savePhotoOnPhone } from '../../ui/lib/mobile/mobile.mjs'
import { STILL_THERE_BATCH, createPhoneSaved, parseExportResult, parseStillThere } from '../../ui/lib/mobile/mobile-saved.mjs'
import { itemUri, phoneStack } from '../helpers/phone-shell.mjs'

// 附件編號用真的長相（uuid v4），檔名用真的中文檔名
const AID = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = AID(1), B = AID(2), C = AID(3)
const NAME = '十二月電費單.pdf'

// ---------- 外殼回報的解析 ----------

test('exportFile 的回報：JSON 的位置與位址都拿到；位址沒給就是空字串', () => {
  assert.deepEqual(parseExportResult(JSON.stringify({ label: '下載/ASN/a.pdf', uri: itemUri(7) })), { label: '下載/ASN/a.pdf', uri: itemUri(7) })
  assert.deepEqual(parseExportResult('{"label":"下載/ASN/a.pdf"}'), { label: '下載/ASN/a.pdf', uri: '' })
  assert.deepEqual(parseExportResult('{"label":"下載/ASN/a.pdf","uri":42}'), { label: '下載/ASN/a.pdf', uri: '' }, '位址不是字串就當沒有')
})

test('exportFile 的回報看不懂＝匯出失敗（空字串、壞 JSON、沒有位置、不是物件），看不懂的留一行記錄', () => {
  const logs = []
  assert.equal(parseExportResult('', m => logs.push(m)), null)
  assert.equal(parseExportResult(undefined, m => logs.push(m)), null)
  assert.equal(logs.length, 2, '空字串、沒有回應也各留一行（#2751：不再靜默）')
  logs.length = 0
  for (const bad of ['下載/ASN/a.pdf', '{"label":', '{"uri":"x"}', '{"label":"  "}', '{"label":3}', 'null', '[]', '"abc"']) {
    assert.equal(parseExportResult(bad, m => logs.push(m)), null, bad)
  }
  assert.equal(logs.length, 8, '每個看不懂的都留一行')
  assert.ok(logs.every(l => l.includes('外殼匯出的回報看不懂')))
  assert.ok(logs[0].includes('下載/ASN/a.pdf'), '原文進記錄')
})

test('exportedStillThere 的回報：陣列才算；壞 JSON、不是陣列、外殼沒回應都是 null 並留記錄', () => {
  const logs = []
  assert.deepEqual(parseStillThere('[{"uri":"u","state":"here"}]', m => logs.push(m)), [{ uri: 'u', state: 'here' }])
  assert.deepEqual(parseStillThere('[]', m => logs.push(m)), [])
  assert.deepEqual(logs, [])
  for (const bad of ['不是 JSON', '{"a":1}', 'null', undefined, 7]) assert.equal(parseStillThere(bad, m => logs.push(m)), null, String(bad))
  assert.equal(logs.length, 5)
})

test('外殼橋：exportFile 回 JSON、exportedStillThere 送 JSON 字串陣列；外殼沒有這些方法或丟例外＝null，不外洩', () => {
  const sent = []
  const b = androidBridge({ AsnAndroid: { vibrate() {}, exportFile: () => '{"label":"下載/ASN/a.pdf","uri":"' + itemUri(5) + '"}', exportedStillThere: j => (sent.push(j), '[{"uri":"' + itemUri(5) + '","state":"gone"}]') } }, { log: () => {} })
  assert.deepEqual(b.exportFile('/x/a.pdf'), { label: '下載/ASN/a.pdf', uri: itemUri(5) })
  assert.deepEqual(b.exportedStillThere([itemUri(5)]), [{ uri: itemUri(5), state: 'gone' }])
  assert.deepEqual(sent, [JSON.stringify([itemUri(5)])], '外殼收到的是 JSON 字串（不是陣列物件）')
  const old = androidBridge({ AsnAndroid: { vibrate() {} } }, { log: () => {} })
  assert.equal(old.exportedStillThere([itemUri(5)]), null, '舊外殼沒有這個方法')
  const boom = androidBridge({ AsnAndroid: { vibrate() {}, exportedStillThere() { throw new Error('boom') }, exportFile() { throw new Error('boom') } } }, { log: () => {} })
  assert.equal(boom.exportedStillThere([itemUri(5)]), null)
  assert.equal(boom.exportFile('/x/a.pdf'), null)
})

test('另存：外殼回的 JSON 壞掉＝存檔失敗，出原本那句白話錯誤、不假裝存好了', async () => {
  const bad = androidBridge({ AsnAndroid: { vibrate() {}, exportFile: () => '{"label":' } }, { log: () => {} })
  await assert.rejects(() => savePhotoOnPhone('/x/a.pdf', bad), e => e.message === '檔案已下載，但沒辦法放進「下載」資料夾')
  const none = androidBridge({ AsnAndroid: { vibrate() {}, exportFile: () => '{"uri":"' + itemUri(1) + '"}' } }, { log: () => {} })
  await assert.rejects(() => savePhotoOnPhone('/x/a.pdf', none), /下載/, '沒有給人看的位置也算失敗')
})

// ---------- 存好：位址暫放、畫面只拿位置字串、記錄時一併交給 Rust ----------

test('存好後畫面只拿到給人看的位置字串；位址在記錄時才交給 Rust，用完就刪', async () => {
  const s = phoneStack()
  const shown = await s.api.save(A, NAME)
  assert.equal(shown, `下載/ASN/${NAME}`, '回給畫面的只有 label')
  assert.equal(typeof shown, 'string')
  assert.deepEqual(s.calls.rustRecord, [], '還沒記，記是畫面存好之後才呼叫的')
  await s.api.savedRecord(A, shown)
  assert.deepEqual(s.calls.rustRecord, [[A, shown, itemUri(1001)]], '位址跟著這個附件編號交給 Rust')
  await s.api.savedRecord(A, shown)
  assert.deepEqual(s.calls.rustRecord[1], [A, shown, undefined], '取用後就刪掉，不會被下一次記錄重複帶走')
})

test('位址跟附件編號走：兩個附件各自的位址不會對調', async () => {
  const s = phoneStack()
  const la = await s.api.save(A, '甲.pdf'), lb = await s.api.save(B, '乙.pdf')
  await s.api.savedRecord(B, lb)
  await s.api.savedRecord(A, la)
  assert.deepEqual(s.calls.rustRecord, [[B, lb, itemUri(1002)], [A, la, itemUri(1001)]])
})

test('重新存檔：同一個附件再存一次，記錄換成新的位址與位置（系統改名成「檔名 (1)」也照實記）', async () => {
  const s = phoneStack()
  await s.api.savedRecord(A, await s.api.save(A, NAME))
  const again = await s.api.save(A, NAME)   // 舊的項目還在，系統把新的改名
  assert.equal(again, '下載/ASN/十二月電費單 (1).pdf', '位置用系統實際存下的名字')
  await s.api.savedRecord(A, again)
  assert.deepEqual(s.calls.rustRecord.map(c => c.slice(1)), [[`下載/ASN/${NAME}`, itemUri(1001)], ['下載/ASN/十二月電費單 (1).pdf', itemUri(1002)]])
  assert.equal(s.table.get(A).uri, itemUri(1002), 'Rust 那一筆換成新的位址')
})

test('使用者取消或外殼匯出失敗：沒有位址可記，也不留上一次的位址', async () => {
  const s = phoneStack()
  await s.api.savedRecord(A, await s.api.save(A, NAME))
  s.mode.cancel = true
  assert.equal(await s.api.save(A, NAME), null, '取消＝沒有存')
  s.mode.cancel = false
  s.mode.exportFail = true
  await assert.rejects(() => s.api.save(A, NAME), /下載/)
  await s.api.savedRecord(A, '下載/ASN/x.pdf')
  assert.equal(s.calls.rustRecord.at(-1)[2], undefined, '失敗之後不能還拿著舊的位址去記')
})

test('沒有外殼（一般瀏覽器）：存檔出白話錯誤', async () => {
  const s = phoneStack({ shell: false })
  await assert.rejects(() => s.api.save(A, NAME), /下載/)
})

// ---------- 查詢：Rust 的記錄加外殼的確認 ----------

const savedAs = async (s, id, name) => { await s.api.savedRecord(id, await s.api.save(id, name)) }
const stateOf = async (s, ids) => Object.fromEntries((await s.api.savedState(ids)).map(r => [r.id, r.state]))

test('外殼說項目還在＝here；被刪掉＝moved（畫面回到下載）；搬到別的資料夾仍是 here', async () => {
  const s = phoneStack()
  await savedAs(s, A, '甲.pdf'); await savedAs(s, B, '乙.pdf'); await savedAs(s, C, '丙.pdf')
  assert.deepEqual(await stateOf(s, [A, B, C]), { [A]: 'here', [B]: 'here', [C]: 'here' })
  s.deleteInFiles('乙.pdf')
  s.moveInFiles('丙.pdf')
  assert.deepEqual(await stateOf(s, [A, B, C]), { [A]: 'here', [B]: 'moved', [C]: 'here' })
})

test('查不準一律 unknown，絕不當成 moved：外殼說 unknown、丟例外、沒有這個方法、回壞掉的字、回的順序亂了', async () => {
  for (const still of ['unknown', 'throw', 'garbage', 'missing', 'wrong-order']) {
    const s = phoneStack()
    await savedAs(s, A, '甲.pdf'); await savedAs(s, B, '乙.pdf')
    s.deleteInFiles('乙.pdf')   // 真的被刪了也一樣：查不準就是查不準
    s.mode.still = still
    const got = await stateOf(s, [A, B])
    assert.deepEqual(got, { [A]: 'unknown', [B]: 'unknown' }, `外殼 ${still}`)
  }
})

test('整個外殼不存在（一般瀏覽器）：有位址的也是 unknown，不丟例外', async () => {
  const s = phoneStack()
  await savedAs(s, A, '甲.pdf')
  const noShell = createPhoneSaved({ api: s.rust, exportSaved: async () => null, stillThere: () => null, log: () => {} })
  assert.deepEqual((await noShell.savedState([A])).map(r => r.state), ['unknown'])
  const throwing = createPhoneSaved({ api: s.rust, exportSaved: async () => null, stillThere: () => { throw new Error('橋壞了') }, log: () => {} })
  assert.deepEqual((await throwing.savedState([A])).map(r => r.state), ['unknown'])
  const asyncThrowing = createPhoneSaved({ api: s.rust, exportSaved: async () => null, stillThere: async () => { throw new Error('橋壞了') }, log: () => {} })
  assert.deepEqual((await asyncThrowing.savedState([A])).map(r => r.state), ['unknown'])
})

test('舊記錄沒有位址：維持 here，不問外殼（不能一升級就全部變成可下載）', async () => {
  const s = phoneStack()
  s.table.set(A, { label: '下載/ASN/舊的報告.pdf' })   // 上一版記下的：只有位置文字
  assert.deepEqual(await s.api.savedState([A]), [{ id: A, state: 'here', can_open: false }])
  assert.deepEqual(s.calls.still, [], '沒有位址就沒有東西可問')
})

test('記錄時沒有位址（外殼沒給、或位址被 Rust 判格式不對而丟掉）：維持 here', async () => {
  const s = phoneStack()
  await s.api.savedRecord(A, '下載/ASN/甲.pdf')   // 沒有暫放的位址
  await s.rust.savedRecord(B, '下載/ASN/乙.pdf', 'file:///data/data/tw.yooliang.asn/secret.db')   // 假 Rust 照真的規則擋掉，當作沒有
  assert.equal(s.table.get(B).uri, undefined)
  assert.deepEqual(await stateOf(s, [A, B]), { [A]: 'here', [B]: 'here' })
  assert.deepEqual(s.calls.still, [], '沒有位址就不問外殼')
})

test('沒存過的附件不會出現；只有有位址的才送去問外殼，一批裡新舊記錄混著也對', async () => {
  const s = phoneStack()
  await savedAs(s, A, '甲.pdf')
  s.table.set(B, { label: '下載/ASN/舊的.pdf' })
  s.deleteInFiles('甲.pdf')
  assert.deepEqual(await s.api.savedState([A, B, C]), [{ id: A, state: 'moved', can_open: false }, { id: B, state: 'here', can_open: false }])
  assert.deepEqual(s.calls.still, [[itemUri(1001)]], '只送有位址的那一個')
})

test('回給畫面的列沒有位址：畫面（ChatPane）看不到 uri，手機也一律不能直接開檔案', async () => {
  const s = phoneStack()
  await savedAs(s, A, '甲.pdf')
  const rows = await s.api.savedState([A])
  assert.deepEqual(rows, [{ id: A, state: 'here', can_open: false }])
  assert.ok(rows.every(r => !('uri' in r)))
  assert.ok((await s.rust.savedState([A]))[0].uri, '假的 Rust 確實有把位址交還（上一行是被手機入口拿掉的）')
})

test('一批大於 50：Rust 與外殼都是每批最多 50，不漏不重，答案對得上各自的附件', async () => {
  assert.equal(STILL_THERE_BATCH, 50)
  const s = phoneStack()
  const ids = Array.from({ length: 120 }, (_, i) => AID(i + 1))
  for (const id of ids) await savedAs(s, id, `檔案${id.slice(-3)}.pdf`)
  s.deleteInFiles('檔案007.pdf'); s.deleteInFiles('檔案060.pdf'); s.deleteInFiles('檔案120.pdf')
  const rows = await s.api.savedState(ids)
  assert.deepEqual(s.calls.rustState.map(b => b.length), [50, 50, 20])
  assert.deepEqual(s.calls.still.map(b => b.length), [50, 50, 20])
  assert.equal(new Set(s.calls.still.flat()).size, 120, '每個位址只問一次')
  assert.deepEqual(rows.map(r => r.id), ids, '順序照傳入')
  assert.deepEqual(rows.filter(r => r.state === 'moved').map(r => r.id), [AID(7), AID(60), AID(120)])
  assert.ok(rows.filter(r => r.state !== 'moved').every(r => r.state === 'here'))
})

test('整批查詢的某一批失敗，只有那一批是 unknown，其他批照常', async () => {
  const s = phoneStack()
  const ids = Array.from({ length: 60 }, (_, i) => AID(i + 1))
  for (const id of ids) await savedAs(s, id, `檔案${id.slice(-3)}.pdf`)
  let n = 0
  const phone = createPhoneSaved({ api: s.rust, exportSaved: async () => null, stillThere: uris => (++n === 2 ? (() => { throw new Error('忙') })() : s.bridge.exportedStillThere(uris)), log: () => {} })
  const rows = await phone.savedState(ids)
  assert.deepEqual(rows.slice(0, 50).map(r => r.state), Array(50).fill('here'))
  assert.deepEqual(rows.slice(50).map(r => r.state), Array(10).fill('unknown'))
})

test('Rust 查不到就讓例外往外丟（畫面維持上一次的樣子）；空清單與重複編號不出錯', async () => {
  const s = phoneStack()
  assert.deepEqual(await s.api.savedState([]), [])
  assert.deepEqual(await s.api.savedState(undefined), [])
  await savedAs(s, A, '甲.pdf')
  assert.equal((await s.api.savedState([A, A, A])).length, 1, '同一個編號只算一次')
  s.rust.savedState = async () => { throw new Error('逾時') }
  await assert.rejects(() => s.api.savedState([A]), /逾時/)
})
