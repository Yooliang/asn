import { createDeskAsk } from '../../lib/notice/desk-ask.mjs'
import { createAskQuiet } from '../../lib/notice/ask-quiet.mjs'
import { rowAskPicker } from '../../lib/notice/desk-ask-api.mjs'
import { linkApi, permAskApi } from '../../lib/core/tauri.mjs'
import { deskAskApi, opDialogApi } from './ops-transport.mjs'
import { windowPorts as windowApi } from '../../shells/current-shell.mjs'
import { pageScreen, windowScreen } from '../../shells/page-screen.mjs'

const { shallowReactive } = Vue

export function useDeskAsk({ view, ui, friends, pendingRows, selfNode, signedIn, say, hub, paneOnly, quiet = createAskQuiet(), pace = null }) {
  const panes = shallowReactive({})
  const setPane = (id, el) => { if (el) panes[id] = el; else delete panes[id] }
  const rows = () => pendingRows?.value ?? []
  const paneRefs = new Map()
  const paneRef = id => paneRefs.get(id) ?? paneRefs.set(id, el => setPane(id, el)).get(id)
  const viewing = () => (view.value === 'chat' ? friends.value.find(f => f.id === ui.active && !f.room) ?? rows().find(f => f.id === ui.active) ?? null : null)
  const shownId = () => (paneOnly.value === 'list' ? '' : viewing()?.id ?? '')
  const screen = windowScreen(pageScreen, windowApi.mainVisible)
  const openPage = (url, failText) => linkApi.openLink(url).then(() => '', () => failText)
  const local = { offer: deskAskApi?.partnerAskOffer ?? (async () => null), choose: deskAskApi?.partnerAskChoose ?? (async () => null) }
  const ask = createDeskAsk({
    friend: viewing, friends: () => friends.value, selfNode: () => selfNode, signedIn, screen, say, hub, hands: true, entry: { shownId },
    pane: () => panes[ui.active] ?? null, local, remote: permAskApi, ops: opDialogApi, openPage, quiet, pace,
  })
  let rowAsk = null
  const picker = rowAskPicker({ rows, selfNode: () => selfNode, viewingId: () => viewing()?.id ?? '', boxOn: () => rowAsk?.boxOn() ?? '', remote: permAskApi })
  rowAsk = createDeskAsk({
    friend: picker.friend, friends: rows,
    selfNode: () => selfNode, signedIn, screen, say, hub, pane: () => null, local, remote: picker.remote, openPage, quiet, pace,
  })
  const paneOf = id => panes[id] ?? null
  return { ...ask, rowAskBox: rowAsk.askBox, rowAskBody: rowAsk.askBody, setPane, paneRef, paneOf }
}
