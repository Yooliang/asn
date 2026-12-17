// 名單視窗（合併模式的對話）接上對話裡的選項框（asn#2439）：只接這一頁的東西，框與保護在 lib/notice/。
import { createDeskAsk } from '../../lib/notice/desk-ask.mjs'
import { pendingAskRow } from '../../lib/notice/ask-box.mjs'
import { permAskApi } from '../../lib/core/tauri.mjs'
import { deskAskApi } from './ops-transport.mjs'
import { windowPorts as windowApi } from '../../shells/current-shell.mjs'
import { pageScreen, windowScreen } from '../../shells/page-screen.mjs'

const { shallowReactive } = Vue

export function useDeskAsk({ view, ui, friends, pendingRows, selfNode, signedIn, say, hub, open, paneOnly }) {
  const panes = shallowReactive({})
  const setPane = (id, el) => { if (el) panes[id] = el; else delete panes[id] }
  const rows = () => pendingRows?.value ?? []
  const paneRefs = new Map()
  const paneRef = id => paneRefs.get(id) ?? paneRefs.set(id, el => setPane(id, el)).get(id)
  const viewing = () => (view.value === 'chat' ? friends.value.find(f => f.id === ui.active && !f.room) ?? rows().find(f => f.id === ui.active) ?? null : null)
  const shownId = () => (paneOnly.value === 'list' ? '' : viewing()?.id ?? '')
  const screen = windowScreen(pageScreen, windowApi.mainVisible)
  const local = { offer: deskAskApi?.partnerAskOffer ?? (async () => null), choose: deskAskApi?.partnerAskChoose ?? (async () => null) }
  const ask = createDeskAsk({
    friend: viewing, friends: () => friends.value, selfNode: () => selfNode, signedIn, screen, say, hub, hands: true, entry: { shownId, open },
    pane: () => panes[ui.active] ?? null, local, remote: permAskApi,
  })
  const rowAsk = createDeskAsk({
    friend: () => pendingAskRow(rows(), selfNode, viewing()?.id ?? ''), friends: rows,
    selfNode: () => selfNode, signedIn, screen, say, hub, pane: () => null, local, remote: permAskApi,
  })
  const paneOf = id => panes[id] ?? null
  return { ...ask, rowAskBox: rowAsk.askBox, rowAskBody: rowAsk.askBody, setPane, paneRef, paneOf }
}
