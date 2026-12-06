// 附件存檔位置的查詢結果（#2746）：附件編號 → 'here'（存過、檔案還在原位）｜'moved'（存過、檔案被搬走或刪掉）。
// 從沒存過的附件沒有這個鍵。單張圖、檔案卡、看大圖三處共用同一份（對話區只建一個），不各查各的。
// 純邏輯，不碰畫面與 Tauri；怎麼向後端問由外面傳進來的 query 決定（電腦與手機各有自己的指令，回傳形狀相同）。
// 規則：每批最多 SAVED_BATCH_MAX 個、問過的編號不重問（視窗取得焦點時 refresh 整批重查）、
// 查不準（unknown）或查詢失敗就維持上一次的樣子、存好的當下直接標 here。
// 第二版：每個編號另外記「可以直接開啟檔案」（canOpen）——只照後端回的 can_open（只有 here 才可能是 true；放行清單由 Rust 決定，前端不自己看副檔名）；
// 剛存好（mark）先當作 false，等 recheck 問過後端才補上。

export const SAVED_BATCH_MAX = 50   // 每批最多問幾個（與 Rust 端的批次上限一致）
const ANSWERS = new Set(['here', 'moved', 'unknown'])

const cleanIds = ids => [...new Set((Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && id))]

/**
 * query(ids)：回 [{ id, state: 'here'|'moved'|'unknown' }]，只有「有記錄」的編號會出現；丟例外＝這次查不到。
 * 回應的 can_open：true＝檔案還在、而且是可以直接開啟的那種（只有 state 是 here 才算數）。
 * onChange(id, state, canOpen)：某個編號的結果變了，狀態或 canOpen 任一個變了都會通知（state 為 undefined＝沒有記錄了）。
 * 回傳：get(id)｜canOpen(id)｜sync(ids)＝只查還沒問過的｜refresh()＝整批重查｜recheck(ids)＝指定編號重查｜mark(id)＝剛存好
 */
export function createSavedStates({ query, onChange = () => {}, max = SAVED_BATCH_MAX } = {}) {
  const known = new Map()    // 編號 → { state: 'here' | 'moved', canOpen }（目前採信的結果）
  const asked = new Set()    // 問過、答案還算數的編號；問失敗的會拿掉，下一次還會再問
  const version = new Map()  // 編號 → 被 mark 的次數：查詢送出後它又被標過，那次的答案就過期了
  const latest = new Map()   // 編號 → 最後一次問它的查詢序號：亂序回來時只認最新送出的
  let want = []              // 最近一次要看的編號（refresh 用）
  let seq = 0
  const verOf = id => version.get(id) ?? 0

  function put(id, state, canOpen = false) {
    if (state === undefined) { if (known.delete(id)) onChange(id, undefined, false); return }
    const open = state === 'here' && canOpen === true   // 搬走了、查不準的不可能是「可以直接開」
    const was = known.get(id)
    if (was?.state === state && was.canOpen === open) return
    known.set(id, { state, canOpen: open })
    onChange(id, state, open)
  }

  async function ask(batch) {
    const n = ++seq
    const sent = batch.map(verOf)
    for (const id of batch) latest.set(id, n)
    let rows
    try { rows = await query(batch) } catch {
      // 查不到（逾時、讀不到）：維持上一次的樣子，畫面不多說什麼；原文已由 invoke 出口寫進 ui.log。拿掉「問過」的記號，下一次還會再問
      for (const id of batch) if (latest.get(id) === n) asked.delete(id)
      return
    }
    if (!Array.isArray(rows)) { for (const id of batch) if (latest.get(id) === n) asked.delete(id); return }   // 回應形狀不對：當作沒查到
    const got = new Map()
    for (const r of rows) if (r && typeof r.id === 'string' && ANSWERS.has(r.state)) got.set(r.id, r)
    batch.forEach((id, i) => {
      if (latest.get(id) !== n || verOf(id) !== sent[i]) return   // 有更新的查詢，或查的期間剛存好：這個答案過期了
      const row = got.get(id)
      if (row?.state === 'unknown') return                         // 查不準：維持上一次的樣子（canOpen 也一樣）
      put(id, row?.state, row?.can_open)                           // here／moved；沒出現在回應裡＝後端沒有這筆記錄
    })
  }

  async function run(ids) {
    for (let i = 0; i < ids.length; i += max) await ask(ids.slice(i, i + max))
  }

  async function sync(ids) {
    want = cleanIds(ids)
    const fresh = want.filter(id => !asked.has(id))
    for (const id of fresh) asked.add(id)
    await run(fresh)
  }

  return {
    get: id => known.get(id)?.state,
    canOpen: id => known.get(id)?.canOpen === true,
    sync,
    // 視窗取得焦點：檔案可能在視窗外被搬走或搬回來，把目前要看的整批重查
    refresh: async () => { asked.clear(); await sync(want) },
    // 指定的編號不管問過沒有都再問一次（例如開資料夾失敗之後確認檔案是不是真的不見了）
    async recheck(ids) {
      const list = cleanIds(ids)
      for (const id of list) asked.add(id)
      await run(list)
    },
    // 剛存好：直接標 here，不等重查；比這一刻更早送出的查詢答案不再採信。
    // 存好的路徑可能已經是別的副檔名（另存對話框可以改名），能不能直接開還沒問過後端，先當作不能（呼叫端接著 recheck 補上）
    mark(id) {
      if (typeof id !== 'string' || !id) return
      version.set(id, verOf(id) + 1)
      asked.add(id)
      put(id, 'here', false)
    },
  }
}
