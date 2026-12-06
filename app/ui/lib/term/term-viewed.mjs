// 別台電腦連到這台的夥伴終端（看畫面或打字）：底部訊息列寫什麼、本機切到「終端」時要結束哪幾條、沒有對話窗格時要打開哪位夥伴。
// 純邏輯：不碰畫面、不碰 Tauri，node 與瀏覽器都能跑。資料來自 Rust 的 term-being-viewed 事件：
// [{ id（連線編號）, who（誰，後台設備名＋指紋前 8 碼）, window（夥伴視窗名，只當顯示）, input（是不是打字）, partnerId（夥伴代號，可能是空的） }]
// 認哪位夥伴一律拿 partnerId 比，不拿視窗名比（名字會改，守門檔 name-key-guard 也不准）。

/** 條上固定尾巴的動詞：只要有人打字就寫「操控」，全部只看才寫「查看」 */
export const VIEWED_VERB = Object.freeze({ view: '正在遠端查看', type: '正在遠端操控' })

/** 後台沒給名字時的說法（Rust 端一定會給；這裡只是不讓畫面出現空白） */
export const VIEWED_NO_NAME = '一台電腦'

const oneLine = s => String(s ?? '').replace(/\s+/g, ' ').trim()
const asList = list => (Array.isArray(list) ? list : []).filter(v => v && typeof v.id === 'string' && v.id !== '')

/**
 * 底部訊息列要寫的字。沒有人連線回 null。
 *   一位在看：「{名} 正在遠端查看」；一位在打字：「{名} 正在遠端操控」
 *   多位：「{第一位名}等 {n} 人正在遠端操控」；有人打字就寫操控、打字的排前面，全部只看才寫查看
 * 同一台電腦同時連這台的幾位夥伴只算一個人（有任何一條在打字就算在打字）。順序先打字的、再看的；同組照連線編號排，字不會因為事件順序跳動。
 * 回 { text, tail }：tail 是一行放不下時不截的固定尾巴（只截名字，見 bar-status.mjs 的 barTextParts）
 */
export function viewedBarLine(list) {
  const rows = asList(list).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  if (!rows.length) return null
  const people = new Map()
  for (const v of rows) {
    const who = oneLine(v.who) || VIEWED_NO_NAME
    people.set(who, { who, typing: Boolean(people.get(who)?.typing) || v.input === true })
  }
  const all = [...people.values()]
  const ordered = [...all.filter(p => p.typing), ...all.filter(p => !p.typing)]
  const verb = ordered[0].typing ? VIEWED_VERB.type : VIEWED_VERB.view
  const tail = ordered.length === 1 ? ` ${verb}` : `等 ${ordered.length} 人${verb}`
  return { text: ordered[0].who + tail, tail }
}

/** 連到這位夥伴（夥伴代號）的連線編號；沒有代號就一條都不認（不靠名字猜） */
export function viewedIdsOf(list, partnerId) {
  if (typeof partnerId !== 'string' || partnerId === '') return []
  return asList(list).filter(v => v.partnerId === partnerId).map(v => v.id)
}

/**
 * 這次事件裡新出現的連線所指的夥伴（要自動打開對話的對象）。
 * prev＝上一份名單、next＝這一份；friendIdOf(夥伴代號)＝名單上這位夥伴的對話代號（沒有就回空字串）。
 * 只看「這次才出現」的連線：本來就連著的、別台只是又多連一位，不重複叫出視窗。回對話代號，沒有就回空字串
 */
export function viewedOpenTarget(prev, next, friendIdOf) {
  const had = new Set(asList(prev).map(v => v.id))
  for (const v of asList(next).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (had.has(v.id) || typeof v.partnerId !== 'string' || v.partnerId === '') continue
    const id = friendIdOf(v.partnerId)
    if (id) return id
  }
  return ''
}

/**
 * 這台現在有沒有對話窗格看得到底部訊息列（沒有的話，連線來時要把那位夥伴的對話叫出來）。
 *   整合模式：主視窗看得到、目前分頁是夥伴或群組的對話（不是名單首頁、通知、設定）、窄視窗沒有停在名單
 *   分開模式：有任何一扇夥伴對話視窗開著而且看得到
 */
export function viewedBarShown({ merged, mainVisible, activeIsChat, listOnly, chatsVisible }) {
  return merged ? Boolean(mainVisible) && Boolean(activeIsChat) && !listOnly : Number(chatsVisible) > 0
}
