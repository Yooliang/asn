// 別台電腦連到這台的夥伴終端（看畫面或打字）：底部訊息列寫什麼、本機切到「終端」時要結束哪幾條、沒有對話窗格時要打開哪位夥伴。
// 純邏輯：不碰畫面、不碰 Tauri，node 與瀏覽器都能跑。資料來自 Rust 的 term-being-viewed 事件：
// [{ id（連線編號）, who（誰，後台設備名＋指紋前 8 碼）, window（夥伴視窗名，只當顯示）, input（是不是打字）, partnerId（夥伴代號，可能是空的） }]
// 認哪位夥伴一律拿 partnerId 比，不拿視窗名比（名字會改，守門檔 name-key-guard 也不准）。
import { currentLang } from '../i18n/lang.mjs'
import { t } from '../i18n/t.mjs'
import { oneLine } from '../chat/text.mjs'

/** 條上固定尾巴的動詞：只要有人打字就寫「操控」，全部只看才寫「查看」 */
export const VIEWED_VERB = Object.freeze({
  get view() { return t('term_viewed.view') },
  get type() { return t('term_viewed.type') },
})

/** 後台沒給名字時的說法（Rust 端一定會給；這裡只是不讓畫面出現空白） */
export const viewedNoName = () => t('term_viewed.no_name')

const asList = list => (Array.isArray(list) ? list : []).filter(v => v && typeof v.id === 'string' && v.id !== '')

/**
 * 底部訊息列要寫的字。沒有人連線回 null。
 *   一位在看：「{名} 正在遠端查看」；一位在打字：「{名} 正在遠端操控」
 *   多位：「{第一位名}等 {n} 人正在遠端操控」；有人打字就寫操控、打字的排前面，全部只看才寫查看
 * 同一台電腦同時連這台的幾位夥伴只算一個人（有任何一條在打字就算在打字）。順序先打字的、再看的；同組照連線編號排，字不會因為事件順序跳動。
 * 回 { text, tail }：tail 是一行放不下時不截的固定尾巴（只截名字，見 bar-status.mjs 的 barTextParts）。
 * 一位時名字與「正在遠端…」之間的那個空白算在名字那一段，不放在 tail 開頭：條是 flex，每一段都是獨立的區塊，區塊開頭的空白會被瀏覽器吃掉，
 * 名字就會貼著「正在遠端…」；名字那一段（.bar-text）的樣式是 white-space:pre，行尾的空白才留得住。
 */
export function viewedBarLine(list) {
  const rows = asList(list).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  if (!rows.length) return null
  const people = new Map()
  for (const v of rows) {
    const who = oneLine(v.who) || viewedNoName()
    people.set(who, { who, typing: Boolean(people.get(who)?.typing) || v.input === true })
  }
  const all = [...people.values()]
  const ordered = [...all.filter(p => p.typing), ...all.filter(p => !p.typing)]
  const verb = ordered[0].typing ? VIEWED_VERB.type : VIEWED_VERB.view
  const tail = ordered.length === 1 ? verb : t('term_viewed.many', { n: ordered.length, verb })
  return { text: ordered[0].who + (ordered.length === 1 || currentLang() !== 'zh-Hant' ? ' ' : '') + tail, tail }
}

/** 連到這位夥伴（夥伴代號）的連線編號；沒有代號就一條都不認（不靠名字猜） */
export function viewedIdsOf(list, partnerId) {
  if (typeof partnerId !== 'string' || partnerId === '') return []
  return asList(list).filter(v => v.partnerId === partnerId).map(v => v.id)
}

/**
 * 這次事件裡新出現的連線所指的夥伴（連線來時要自動打開對話的對象）。
 * prev＝上一份名單、next＝這一份；friendIdOf(夥伴代號)＝名單上這位夥伴的對話代號（沒有就回空字串）。
 * 只看「這次才出現」的連線（連線編號不在上一份）：本來就連著的不再算；別台又多連一位也算新出現，照樣回那位夥伴的對話代號。
 * 同時出現好幾條時依連線編號排序，取第一條認得的夥伴。回對話代號，沒有就回空字串。
 * 「已經有窗格看得到就不開」「同一位正在開就不重複開」不在這裡，由 createViewedOpener 負責。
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

/** 名單上現在還有沒有連到這位夥伴（對話代號）的連線；沒帶夥伴代號、名單上沒有這位的都不算 */
function viewedStillOn(list, id, friendIdOf) {
  return asList(list).some(v => typeof v.partnerId === 'string' && v.partnerId !== '' && friendIdOf(v.partnerId) === id)
}

/**
 * 連線來時「要不要把被連那位夥伴的對話叫出來」的整個流程（名單頁只負責把真的名單、問視窗、開對話的函式交進來）。回 async (prev, next)：
 *   1. 這次新出現的連線指到名單上哪位夥伴（viewedOpenTarget）；沒有就什麼都不做；
 *   2. 同一位夥伴已經在開了（同一台電腦又連進來一條、事件幾乎同時到）就不再開；開完或失敗才算結束，之後再有新連線照常處理；
 *   3. 問「有沒有窗格看得到底部條」，看得到就不開（紅字已經看得到）；
 *   4. 上一步要等視窗回答，回來時連線可能已經結束：回來後再確認名單上這位夥伴現在還有連線，沒有就不開；
 *   5. 開對話。任何一步丟例外都不往外丟、寫一行 log（原文），不讓別台連線的事件處理壞掉。
 * current()＝現在的連線名單；friendIdOf、shown()（有沒有窗格看得到，可以是 async）、open(id)（開對話，可以是 async）、log(說明, 原文)
 */
export function createViewedOpener({ current, friendIdOf, shown, open, log }) {
  const opening = new Set()
  return async function openViewedChat(prev, next) {
    const id = viewedOpenTarget(prev, next, friendIdOf)
    if (!id || opening.has(id)) return
    opening.add(id)
    try {
      if (await shown()) return
      if (!viewedStillOn(current(), id, friendIdOf)) return
      await open(id)
    } catch (e) { log('[ASN] 別台連線時沒能打開那位夥伴的對話', String(e?.message ?? e)) }
    finally { opening.delete(id) }
  }
}
