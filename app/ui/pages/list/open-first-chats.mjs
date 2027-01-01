import { PANEL_KINDS, isPanelTab } from '../../lib/settings/panels.mjs'
import { normalizeCatKey } from '../../lib/settings/settings-cats.mjs'
import { isRoomChat, roomIdOf } from '../../lib/mobile/mobile-rooms.mjs'
import { planRestore } from '../../lib/chat/session.mjs'
import { orderTabs } from '../../lib/roster/ctabs.mjs'
import { pageResult } from '../../lib/notice/notify.mjs'
import { openChatLinkWhenReady } from '../../lib/web/web-chat-link.mjs'
import { sessionStore } from '../../lib/settings/local-prefs.mjs'
import { isWeb } from '../../shells/current-shell.mjs'
import { withoutNoticeTabs } from '../../lib/notice/notice.mjs'
import { watch } from './boot.mjs'
import { info, savedMe } from './startup-prefs.mjs'
import { core, hub, openedRooms, readIfWatched, pollOpenWindows, pushLog, roomFriends, narrowBack, sess, sync, ui } from './core-roster.mjs'
import { openChat, openPanel } from './chat-open.mjs'

const restorePlan = () => planRestore(sess.saved, { friends: core.friends, rooms: roomFriends.value, pinned: ui.pinnedChat, rosterLoaded: core.rosterLoaded, roomsLoaded: hub.st.loaded, roomsErr: hub.st.err, roomsLate: hub.st.late, roomsSigned: hub.st.signed })

async function restoreOpenSession(r) {
  if (JSON.stringify(r.pinned) !== JSON.stringify(ui.pinnedChat)) ui.pinnedChat = r.pinned
  for (const k of PANEL_KINDS) if (!ui.panel[k]) ui.panel[k] = k === 'setting' ? normalizeCatKey(r.panel[k]) : r.panel[k]
  let rooms = []
  if (ui.mode === 'merged') {
    const saved = withoutNoticeTabs(r.tabs)
    const tabs = orderTabs([...saved, ...ui.tabs.filter(id => !saved.includes(id))], ui.pinnedChat)
    ui.tabs = tabs
    if (!ui.active || !tabs.includes(ui.active)) ui.active = (tabs.includes(r.active) ? r.active : '') || (tabs.includes(savedMe.lastChat) ? savedMe.lastChat : '') || tabs.at(-1) || ''
    rooms = tabs.filter(isRoomChat)
    for (const id of rooms) openedRooms.add(id)
    for (const id of tabs) if (!isPanelTab(id)) pushLog(id)
    if (ui.active && !isPanelTab(ui.active) && !isRoomChat(ui.active)) { void readIfWatched(ui.active); void core.syncHistory(ui.active) }
    narrowBack.catchUp()
  } else {
    for (const id of withoutNoticeTabs(r.windows)) await openChat(id)
    for (const kind of r.panelWindows) await openPanel(kind, ui.panel[kind])
  }
  sess.ready = true
  sync()
  for (const id of rooms) { await hub.open(roomIdOf(id), id === ui.active ? {} : { mark: false }); pushLog(id) }
  if (rooms.length) sync()
}

export function openFirstChats() {
  if (isWeb && !info.shot) openChatLinkWhenReady({
    storage: sessionStore(), open: openChat, fail: text => pageResult(text, 'fail'),
    friendsReady: () => core.rosterLoaded === true, roomsReady: () => hub.st.loaded === true && !hub.st.err,
    ids: () => ({ friends: [...core.friends.values()], roomIds: roomFriends.value.map(r => r.id) }),
    on: fn => { core.on('state', fn); watch(() => [hub.st.loaded, hub.st.err], fn) },
  })
  if (!info.shot) {
    let restoring = false
    const go = () => { if (restoring) return; const r = restorePlan(); if (!r) return; restoring = true; void restoreOpenSession(r) }
    go(); core.on('state', go)
    watch(() => [hub.st.loaded, hub.st.err, hub.st.late], go)
    setInterval(() => void pollOpenWindows(), 3000)
  }
}
