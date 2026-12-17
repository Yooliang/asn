// 電腦對話裡的選項框（asn#2439）：名單視窗（合併模式）與分開的對話視窗都用這一份。
// 詢問狀態與保護（延遲啟用、按住、雜湊）和手機同一份（ask-session.mjs），這裡只決定問誰、接上對話窗格。
import { createAskSession } from './ask-session.mjs'
import { createAskView } from './ask-view.mjs'
import { createDeskAskApi, isOwnPartner } from './desk-ask-api.mjs'
import { createDeskHands } from './desk-hands.mjs'
import { waitsChoice } from './ask-box.mjs'
import { bindBanner } from './banner-bind.mjs'
import { withoutAsn } from '../roster/roster.mjs'
import { plain } from '../chat/text.mjs'

export const LOCAL_ASK_MS = 3_000

function bindAskEntry({ shownId, open, rows, quiet, friends, session }) {
  const { watch } = globalThis.Vue
  const { pq, pqQuietId } = session
  const waiter = () => {
    const skip = [shownId(), pqQuietId.value, pq.busy ? pq.friendId : '', ...(quiet?.() ?? [])]
    return withoutAsn([...friends(), ...(rows?.() ?? [])]).find(f => !skip.includes(f.id) && waitsChoice(f))
  }
  const read = () => {
    const f = waiter()
    return f ? { on: true, slots: { peer: plain(f.nick) } } : { on: false }
  }
  bindBanner(watch, 'ask_pending', read, { onAction: () => { const f = waiter(); if (f) open(f.id) } })
}

export function createDeskAsk({ friend, friends, selfNode, signedIn, screen, pane, local, remote, ops = null, say, hub, hands = false, entry = null }) {
  const own = () => isOwnPartner(friend(), selfNode())
  const session = createAskSession({
    api: createDeskAskApi({ friend, selfNode, local, remote }),
    chat: friend, friends, deviceName: () => '', screen, say,
    signedIn: () => own() || signedIn(),
    blocked: () => screen.covered() || !!pane()?.termBar?.on,
  })
  const { askBox, askBody, handOf, mark } = createAskView({
    friend, friends, session,
    canOpen: () => !!pane()?.termBar?.ready,
    viaRemote: () => !!pane()?.termBar?.remote,
    ops,
    scroll: () => pane()?.scrollDown?.(),
  })
  const probe = hands ? createDeskHands({ friends, viewing: friend, selfNode, signedIn, screen, local, remote, mark }) : null
  setInterval(async () => { await screen.refresh?.(); if (own()) void session.checkPermReqs(); void probe?.tick() }, LOCAL_ASK_MS)
  hub.on('relay-bell', p => {
    void session.checkPermReqs()
    if (!p?.kind) probe?.bell()
  })
  if (entry) bindAskEntry({ ...entry, friends, session })
  const openAskTerm = () => { const p = pane(); if (p?.termBar?.ready && !p.termBar.on) p.toggleTerm() }
  const boxOn = () => (session.pq.cur ? session.pq.friendId : '')
  return { askBox, askBody, openAskTerm, handOf, boxOn, quietId: () => session.pqQuietId.value, busyId: () => (session.pq.busy ? session.pq.friendId : '') }
}
