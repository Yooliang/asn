// 手機的存檔位置（#2746）：存好之後記下外殼匯出的「項目位址」，之後批次問外殼「這幾個項目還在不在」。
// 對話區（ChatPane）只拿得到給人看的位置字串與 here／moved／unknown 的結果，從頭到尾不知道有「位址」這回事；
// 位址只在這個檔、Rust 的存檔位置表、外殼三處流動，而且只用來查「還在不在」，不拿去開任何東西。
//
// 流程：
// 1. save：Rust 存進 App 私有資料夾 → 外殼複製到「下載/ASN」並回 { label, uri } → 位址以附件編號暫放在這裡（exported），回給畫面的仍是 label。
// 2. savedRecord：畫面存好後呼叫；從暫放取出位址一併交給 Rust 記，取用後刪掉。
// 3. savedState：先問 Rust（一批最多 50）拿到記錄與位址；有位址的批次問外殼：
//    gone → 'moved'（畫面回到「點一下下載並另存」）、here → 'here'、unknown 或整個呼叫失敗（外殼不存在、例外、回應壞掉）→ 'unknown'（畫面維持上一次的樣子，絕不當成 moved）；
//    沒有位址的舊記錄維持 Rust 回的 here（不要一升級就全部變可下載）。搬到別的資料夾，項目仍在，仍是 here（不追蹤位置）。
// 純邏輯：不碰 Tauri、不碰 window；Rust 指令與外殼都由外面傳進來。
export const STILL_THERE_BATCH = 50 // 每批最多問幾個（和 Rust、外殼 ExportedItem.BATCH_MAX 一致）
const STATE_OF = { here: 'here', gone: 'moved' }   // 外殼的答案 → 畫面的狀態；其餘一律 unknown

const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n))
const uniqueStrings = list => [...new Set((Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && x))]

/** 外殼 exportFile 的回報（JSON 字串）→ { label, uri }；空字串、壞 JSON、沒有給人看的位置一律 null（視為匯出失敗）。uri 沒給就是 ''（舊記錄式的 here） */
export function parseExportResult(raw, log = () => {}) {
  if (typeof raw !== 'string' || !raw) return null
  let o = null
  try { o = JSON.parse(raw) } catch { /* 下一行統一處理並寫記錄 */ }
  if (!o || typeof o !== 'object' || typeof o.label !== 'string' || !o.label.trim()) {
    log(`外殼匯出的回報看不懂，當作匯出失敗：${raw.slice(0, 200)}`)
    return null
  }
  return { label: o.label, uri: typeof o.uri === 'string' ? o.uri : '' }
}

/** 外殼 exportedStillThere 的回報（JSON 字串）→ [{ uri, state }]；不是陣列、壞 JSON 都是 null（整批當作查不準） */
export function parseStillThere(raw, log = () => {}) {
  let a = null
  try { a = typeof raw === 'string' ? JSON.parse(raw) : null } catch { /* 下一行統一處理並寫記錄 */ }
  if (!Array.isArray(a)) {
    log(raw === undefined ? '外殼沒有回應「項目還在不在」（沒有這個方法，或呼叫時出錯），這批先當作查不準' : `外殼回報「項目還在不在」的格式看不懂，這批先當作查不準：${String(raw).slice(0, 200)}`)
    return null
  }
  return a
}

/**
 * api：手機的 Rust 出口（`mobilePhotoApi`：save、savedState、savedRecord(id, label, uri)）。
 * exportSaved(path)：把 Rust 存好的檔交給外殼匯出，成功回 { label, uri }、使用者取消回 null、失敗丟給人看的白話錯誤（`savePhotoOnPhone`）。
 * stillThere(uris)：問外殼，回 [{ uri, state: 'here'|'gone'|'unknown' }]（`bridge.exportedStillThere`）；外殼不存在回 null 或丟例外都算整批查不準。
 */
export function createPhoneSaved({ api, exportSaved, stillThere, log = () => {} }) {
  const exported = new Map()   // 附件編號 → 外殼剛匯出的項目位址：從存好到 savedRecord 之間暫放，取用後刪掉

  async function save(id, name) {
    exported.delete(id)
    const out = await exportSaved(await api.save(id, name))
    if (!out) return null
    if (out.uri) exported.set(id, out.uri)
    return out.label   // 畫面只拿給人看的位置
  }

  async function savedRecord(id, label) {
    const uri = exported.get(id)
    exported.delete(id)
    return api.savedRecord(id, label, uri)
  }

  // 一批位址問外殼 → Map(位址 → 'here'|'gone'|'unknown')；沒問到的、回應對不上的、整個呼叫失敗的都不在 Map 裡（呼叫端當 unknown）
  async function ask(uris) {
    const answers = new Map()
    for (const batch of chunks(uris, STILL_THERE_BATCH)) {
      let got = null
      try { got = await stillThere(batch) } catch (e) { log(`問外殼「項目還在不在」失敗，這批先當作查不準：${e?.message ?? e}`); continue }
      if (!Array.isArray(got)) { if (got !== null && got !== undefined) log('外殼回報「項目還在不在」的形狀不對，這批先當作查不準'); continue }
      batch.forEach((uri, i) => { if (got[i]?.uri === uri) answers.set(uri, got[i].state) })   // 照順序對、位址也要對得上才採信
    }
    return answers
  }

  async function savedState(ids) {
    const rows = []
    for (const batch of chunks(uniqueStrings(ids), STILL_THERE_BATCH)) {
      const got = await api.savedState(batch)   // Rust 查不到就讓例外往外丟：畫面維持上一次的樣子
      if (Array.isArray(got)) rows.push(...got.filter(r => r && typeof r.id === 'string'))
    }
    const answers = await ask(uniqueStrings(rows.map(r => r.uri)))
    // 回給畫面的只有 id、state、can_open：位址不外流，手機一律不能直接開檔案
    return rows.map(r => ({
      id: r.id,
      state: typeof r.uri === 'string' && r.uri ? (STATE_OF[answers.get(r.uri)] ?? 'unknown') : r.state,
      can_open: false,
    }))
  }

  return { save, savedRecord, savedState }
}
