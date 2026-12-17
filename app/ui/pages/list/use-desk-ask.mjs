// 名單視窗（合併模式的對話）接上對話裡的選項框（asn#2439）：只接這一頁的東西，框與保護在 lib/notice/。
import { createDeskAsk } from '../../lib/notice/desk-ask.mjs'
import { permAskApi } from '../../lib/core/tauri.mjs'
import { deskAskApi, opDialogApi } from './ops-transport.mjs'
import { windowPorts as windowApi } from '../../shells/current-shell.mjs'
import { pageScreen, windowScreen } from '../../shells/page-screen.mjs'

const { shallowReactive } = Vue

export function useDeskAsk({ view, ui, friends, pendingRows, selfNode, signedIn, say, hub, open, paneOnly }) {
  const panes = shallowReactive({})
  const setPane = (id, el) => { if (el) panes[id] = el; else delete panes[id] }
  const paneRefs = new Map()
  const paneRef = id => paneRefs.get(id) ?? paneRefs.set(id, el => setPane(id, el)).get(id)
  const viewing = () => (view.value === 'chat' ? friends.value.find(f => f.id === ui.active && !f.room) ?? pendingRows.value.find(f => f.id === ui.active) ?? null : null)
  const shownId = () => (paneOnly.value === 'list' ? '' : viewing()?.id ?? '')
  const ask = createDeskAsk({
    friend: viewing, friends: () => friends.value, selfNode: () => selfNode, signedIn, screen: windowScreen(pageScreen, windowApi.mainVisible), say, hub, hands: true, entry: { shownId, open },
    pane: () => panes[ui.active] ?? null,
    local: { offer: deskAskApi?.partnerAskOffer ?? (async () => null), choose: deskAskApi?.partnerAskChoose ?? (async () => null) }, remote: permAskApi, ops: opDialogApi,
  })
  const paneOf = id => panes[id] ?? null
  return { ...ask, setPane, paneRef, paneOf }
}
