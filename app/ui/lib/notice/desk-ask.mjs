import { createAskSession } from './ask-session.mjs'
import { createAskView } from './ask-view.mjs'
import { createAskQuiet } from './ask-quiet.mjs'
import { createDeskAskApi, isOwnPartner } from './desk-ask-api.mjs'
import { createDeskHands } from './desk-hands.mjs'
import { waitsChoice } from './ask-box.mjs'
import { bindBanner } from './banner-bind.mjs'
import { withoutAsn } from '../roster/roster.mjs'
import { plain } from '../chat/text.mjs'
import { nickWithDevice } from '../roster/twin-device.mjs'
import { bellJobs } from '../rooms/bell-rooms.mjs'

export const LOCAL_ASK_MS = 3_000

function bindAskEntry({ shownId, friends, session }) {
  const { watch } = globalThis.Vue
  const { pq, quiet } = session
  const waiter = () => {
    const skip = [shownId(), pq.busy ? pq.friendId : '']
    return withoutAsn(friends()).find(f => !skip.includes(f.id) && !quiet.has(f.id) && waitsChoice(f))
  }
  const read = () => {
    const f = waiter()
    return f ? { on: true, slots: { peer: plain(nickWithDevice(f)) } } : { on: false }
  }
  bindBanner(watch, 'ask_pending', read)
}

export function createDeskAsk({ friend, friends, selfNode, signedIn, screen, pane, local, remote, ops = null, say, hub, hands = false, entry = null, openPage, quiet = createAskQuiet(), pace = null }) {
  const own = () => isOwnPartner(friend(), selfNode())
  const session = createAskSession({
    api: createDeskAskApi({ friend, selfNode, local, remote }),
    chat: friend, friends, deviceName: () => '', screen, say, openPage, quiet,
    signedIn: () => own() || signedIn(),
    blocked: () => screen.covered() || !!pane()?.termBar?.on,
    pace,
  })
  const answerTerm = () => { const b = pane()?.termBar; return b?.ready && !b.lookOnly ? b : null }
  const { askBox, askBody, handOf, mark } = createAskView({
    friend, friends, session,
    canOpen: () => !!answerTerm(),
    viaRemote: () => !!answerTerm()?.remote,
    ops,
    scroll: () => pane()?.scrollDown?.(),
  })
  const probe = hands ? createDeskHands({ friends, viewing: friend, selfNode, signedIn, screen, local, remote, mark, asked: quiet.asked }) : null
  setInterval(async () => { await screen.refresh?.(); if (own()) void session.checkPermReqs(); void probe?.tick() }, LOCAL_ASK_MS)
  hub.on('relay-bell', p => {
    if (bellJobs(p).rest) void session.checkPermReqs()
    if (!p?.kind || p.kind === 'perm_req') probe?.bell()
  })
  if (entry) bindAskEntry({ ...entry, friends, session })
  const openAskTerm = () => { const p = pane(); if (p?.termBar?.ready && !p.termBar.on) p.toggleTerm() }
  const boxOn = () => (session.pq.cur ? session.pq.friendId : '')
  return { askBox, askBody, openAskTerm, handOf, boxOn }
}
