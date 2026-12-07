// 電腦對話裡的選項框（asn#2439）：名單視窗（合併模式）與分開的對話視窗都用這一份。
// 詢問狀態與保護（延遲啟用、按住、雜湊）和手機同一份（ask-session.mjs），這裡只決定問誰、接上對話窗格。
import { createAskSession } from './ask-session.mjs'
import { createAskView } from './ask-view.mjs'
import { createDeskAskApi, isOwnPartner } from './desk-ask-api.mjs'

/** 看著自己這台夥伴的對話時多久問一次這台的程式（不打後台） */
export const LOCAL_ASK_MS = 3_000

/**
 * friend：正在看的那一則一對一對話（沒有回 null）；friends：名單；selfNode：這台的節點；signedIn：本人登入著沒有
 * screen：畫面看不看得到、有沒有對話框蓋著（shells/page-screen.mjs 的 windowScreen）；pane：那一則的對話窗格
 * local／remote：見 desk-ask-api.mjs；say：在那位的對話尾端留一行；hub：這個視窗的事件中心（聽門鈴）
 */
export function createDeskAsk({ friend, friends, selfNode, signedIn, screen, pane, local, remote, say, hub }) {
  const own = () => isOwnPartner(friend(), selfNode())
  const session = createAskSession({
    api: createDeskAskApi({ friend, selfNode, local, remote }),
    chat: friend, friends, deviceName: () => '', screen, say,
    signedIn: () => own() || signedIn(),   // 自己這台的框不經後台，不用登入
    blocked: () => screen.covered() || !!pane()?.termBar?.on,   // 有對話框蓋著、或正在看終端：框看不到時不放
  })
  // 順便更新視窗看不看得到：藏起來之後最多這麼久就不再問後台
  setInterval(async () => { await screen.refresh?.(); if (own()) void session.checkPermReqs() }, LOCAL_ASK_MS)
  hub.on('relay-bell', () => { void session.checkPermReqs() })   // 別台把框傳上來會敲門鈴，不等下一輪（同手機）
  const { askBox, askBody } = createAskView({
    friend, session,
    canOpen: () => !!pane()?.termBar?.ready,
    silent: f => f?.awaiting === true,   // 信任資料夾、略過權限：工具列下那行已經在說了
    scroll: () => pane()?.scrollDown?.(),
  })
  const openAskTerm = () => { const p = pane(); if (p?.termBar?.ready && !p.termBar.on) p.toggleTerm() }
  return { askBox, askBody, openAskTerm }
}
