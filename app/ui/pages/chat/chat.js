import { LineIcon } from '../../lib/chat/line-icons.mjs'
import { blockContextMenu } from '../../lib/core/nomenu.mjs'
import { guardBlankScreen } from '../../lib/core/blank-guard.mjs'
import { guardImeKeys } from '../../lib/core/ime-keys.mjs'
import { keepHandlersOnClockBack } from '../../lib/core/clock-back.mjs'
import { ChatPane } from '../../lib/chat/chatpane.mjs'
import { splitPane } from '../../lib/chat/split-chat.mjs'
import { avatarSrc, selfAvatarSrc } from '../../lib/avatar/avatar.mjs'
import { currentAvatarStyle, loadAvatarStyle, syncAvatarStyle } from '../../lib/avatar/avatar-style.mjs'
import { normalizeLook } from '../../lib/roster/merge.mjs'
import { effectiveLook, initSkin, normalizeSkin } from '../../lib/settings/skin.mjs'
import { plain } from '../../lib/chat/text.mjs'
import { draftKeyOf, draftsOf } from '../../lib/chat/draft-store.mjs'
import { followWindowDraft } from '../../lib/chat/window-drafts.mjs'
import { createJumpTake } from '../../lib/chat/jump-post.mjs'
import { createHeldLog, goneText, holdRoom } from '../../lib/chat/gone-text.mjs'
import { nickWithDevice } from '../../lib/roster/twin-device.mjs'
import { memberFriendId } from '../../lib/rooms/groups.mjs'
import { createMic } from '../../lib/voice/mic.mjs'
import { browserAudio } from '../../lib/voice/tts-player.mjs'
import { createVoiceUi } from '../../lib/voice/voice-ui.mjs'
import { CALL_BEAT_MS } from '../../lib/call/call-beats.mjs'
import { usageAccountFromShare } from '../../lib/usage/usage-account.mjs'
import { RESIZE_DIRS, createWindowHub, ctl, emit, initFrame, invoke, permAskApi, photoApi, resizeFrom, shotApi, termViewApi, usageApi, windowApi } from '../../lib/core/tauri.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'
import { createDeskAsk } from '../../lib/notice/desk-ask.mjs'
import { createAskQuiet } from '../../lib/notice/ask-quiet.mjs'
import { roomCardBridge } from '../../lib/rooms/card-submit.mjs'
import { installBanner, installNoticeD } from '../../lib/notice/notify-sinks.mjs'
import { pendingHandover } from '../../lib/launch/open-wait.mjs'
import { setForgetter } from '../../lib/partner/archive.mjs'
import { opShare } from '../../lib/partner/op-share.mjs'
import { rosterLook } from '../../lib/partner/roster-look.mjs'
import { AsnAskBox } from '../../parts/ask-box.mjs'
import { AsnDropHint } from '../../parts/drop-hint.mjs'
import { createPaneDrop } from '../../lib/chat/file-drop.mjs'
import { attachWaitMs } from '../../lib/photo/attach-time.mjs'
import { pageResult } from '../../lib/notice/notify.mjs'
import { pageNetwork, pageScreen, windowScreen } from '../../shells/page-screen.mjs'
import { caps } from '../../shells/current-shell.mjs'
import { transportsFor } from '../../shells/transports.mjs'
installUiLog({ source: 'chat' })

const { createApp, ref, computed, onMounted, reactive, watch } = Vue
const { deskAsk: deskAskApi, chatBar: chatBarApi } = transportsFor(caps).desktopOnly ?? {}
const { remoteView, remoteInput: remoteInputApi } = transportsFor(caps)
await initFrame()
const id = new URLSearchParams(location.search).get('id') ?? ''
setForgetter(f => { void emit('asn:cmd', { op: 'forget', id: f.id }); return true })

installNoticeD({ reactive })

const app = createApp({
  setup() {
    const snap = ref(null), log = ref([])
    const f = computed(() => snap.value?.friends.find(x => x.id === id) ?? null)
    const gone = computed(() => goneText(id, snap.value !== null, snap.value?.signedIn, snap.value?.roomsRead, snap.value?.roomsFail))
    const roster = computed(() => snap.value?.friends ?? [])
    if (id.startsWith('pending:')) watch(f, (now, was) => {
      if (now || !was) return
      const to = pendingHandover([was], [], roster.value)[0].to
      if (to && document.hasFocus()) void emit('asn:cmd', { op: 'open-chat', id: to })   // 人不在這扇窗就不另開，免得搶走正在打字的程式
      ctl('close')
    })
    const me = computed(() => snap.value?.me ?? { nick: '我', status: 'online' })
    const skin = ref(initSkin())
    new MutationObserver(() => { skin.value = normalizeSkin(document.documentElement.dataset.skin) }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-skin'] })
    const look = computed(() => effectiveLook(skin.value, normalizeLook(snap.value?.ui)))
    const avatars = ref({})
    const friendAv = computed(() => (f.value ? avatarSrc(f.value, { avatars: avatars.value }) : ''))
    const meAv = computed(() => selfAvatarSrc({ selfNode: snap.value?.selfNode ?? '', windowName: snap.value?.windowName ?? '', avatars: avatars.value }))
    const eventHub = createWindowHub()
    const voice = createVoiceUi({ invoke, hub: eventHub, createMic, createAudio: browserAudio, reactive })
    eventHub.subscribe('asn:avatars', a => { avatars.value = a ?? {} })
    eventHub.subscribe('asn:avatar-style', syncAvatarStyle)
    eventHub.subscribe('asn:state', s => { snap.value = holdRoom(id, s, snap.value) })
    const heldLog = createHeldLog()
    const paneEl = ref(null)
    const jump = createJumpTake({ pane: () => (f.value ? paneEl.value : null), tell: token => emit('asn:cmd', { op: 'jumped', id, token }) })
    watch(() => [log.value, f.value, paneEl.value], () => void jump.land(), { flush: 'post' })
    eventHub.subscribe('asn:log', p => { if (p.id === id) { jump.hear(p); log.value = heldLog(p) } })
    followWindowDraft({ hub: eventHub, emit, drafts: draftsOf(app), key: () => draftKeyOf(f.value), watch })
    const cards = ref([])
    const roomUnread = ref('')
    eventHub.subscribe('asn:room', p => { if (p.id === id) { cards.value = p.cards ?? []; roomUnread.value = typeof p.unreadable === 'string' ? p.unreadable : '' } })
    opShare.onTell = e => { void emit('asn:cmd', { op: 'op-going', id: e.friendId, going: e }) }
    eventHub.subscribe('asn:state', s => { opShare.load(s.opsGoing) })
    rosterLook.read = async () => snap.value
    const sayHello = async () => {
      try { await eventHub.readyFor(['asn:avatars', 'asn:state', 'asn:log', 'asn:room']) } catch (e) { console.warn(`[ASN] 對話視窗的事件沒掛好（asn:avatars／asn:state／asn:log／asn:room），照送 hello：${e?.message ?? e}`) }
      emit('asn:cmd', { op: 'hello', id })
    }
    onMounted(() => {
      void sayHello()
      window.addEventListener('focus', () => emit('asn:cmd', { op: 'read', id }))
    })
    // 通話中每 20 秒告訴名單視窗一聲（它的「自動念」這時要暫停，免得回信念兩次）
    let callTimer = null
    const callState = active => {
      clearInterval(callTimer); callTimer = null
      emit('asn:call', { id, active })
      if (active) callTimer = setInterval(() => emit('asn:call', { id, active: true }), CALL_BEAT_MS)
    }
    const selfNode = computed(() => snap.value?.selfNode ?? '')
    const usageAccount = fr => usageAccountFromShare(fr, snap.value?.usageAccounts, caps.accountRoster)
    const compactLimit = computed(() => snap.value?.compactLimit ?? null)
    const beingViewed = computed(() => snap.value?.beingViewed ?? [])
    const loadOlder = (fid, opts) => new Promise(resolve => {
      let off = () => {}, timer = null, over = false
      const done = r => { if (over) return; over = true; clearTimeout(timer); off(); resolve(r) }
      off = eventHub.subscribe('asn:older', r => { if (r?.id === fid && r.toSeq === opts?.toSeq) done(r) })
      timer = setTimeout(() => done({ more: true, added: 0, error: true }), 60_000)
      void (async () => {
        try { await eventHub.readyFor(['asn:older']) } catch (e) { console.warn(`[ASN] 事件 asn:older 沒掛好，照送：${e?.message ?? e}`) }
        if (!over) emit('asn:cmd', { op: 'older', id: fid, ...(Number.isInteger(opts?.toSeq) ? { toSeq: opts.toSeq } : {}), ...(opts?.trim === true ? { trim: true } : {}) })
      })()
    })
    const openMember = (key, partnerId) => {
      const id = memberFriendId(key, partnerId, snap.value?.friends ?? [])
      if (!id) return false
      emit('asn:cmd', { op: 'open-chat', id })
      return true
    }
    let attachSeq = 0
    const attach = async (photo, caption, done, _owner, left) => {
      const token = `${Date.now().toString(36)}-${++attachSeq}`
      let off = () => {}, timer = null, over = false
      const finish = r => { if (over) return; over = true; clearTimeout(timer); off(); if (typeof done === 'function') done(r) }
      off = eventHub.subscribe('asn:attach-done', r => { if (r?.token === token) finish({ ok: r.ok !== false, error: r.error ?? '', ...(r.noted === true ? { noted: true } : {}) }) })
      timer = setTimeout(() => finish({ ok: false, error: '等太久沒有結果，請看對話裡有沒有出現' }), attachWaitMs(photo))
      try { await eventHub.readyFor(['asn:attach-done']) } catch (e) { console.warn(`[ASN] 事件 asn:attach-done 沒掛好，照送（聽不到就只能等逾時）：${e?.message ?? e}`) }
      if (over) return
      emit('asn:cmd', { op: 'attach', id, photo, caption, token, left })
    }
    const barRecord = e => emit('asn:cmd', { op: 'bar-record', id: e?.friendId || id, text: e?.text, rid: e?.rid, look: e?.look })
    const paneScreen = windowScreen(pageScreen, () => windowApi.chatVisible(id))
    const deskAsk = createDeskAsk({
      friend: () => (f.value && !f.value.room ? f.value : null), friends: () => roster.value,
      selfNode: () => selfNode.value, signedIn: () => snap.value?.signedIn === true, screen: paneScreen, pane: () => paneEl.value,
      local: { offer: deskAskApi?.partnerAskOffer ?? (async () => null), choose: deskAskApi?.partnerAskChoose ?? (async () => null) }, remote: permAskApi, ops: chatBarApi, say: barRecord, hub: eventHub,
      quiet: createAskQuiet({ tell: e => emit('asn:cmd', { op: 'ask-quiet', ...e }) }),
    })
    const fileDrop = createPaneDrop({ target: window, shown: () => f.value, paneOf: () => paneEl.value, fail: text => pageResult(text, 'fail') })
    return {
      ...deskAsk,
      fileDrop: fileDrop.state,
      ...roomCardBridge({ hub: eventHub, id, emit, ref }),
      paneScreen,
      ...splitPane({ id, remoteView, hub: eventHub, emit, snap: () => snap.value, bar: () => paneEl.value?.abEl, computed }), remoteInputApi,
      gone,
      pageNetwork,
      paneEl,
      openMember,
      cards, roomUnread, roomRetry: () => emit('asn:cmd', { op: 'room-retry', id }), actUnsent: (n, key) => emit('asn:cmd', { op: 'unsent', id, n, key }),
      groupMenu: op => emit('asn:cmd', { op: 'group-menu', id, what: op }),
      groupDecide: (cardId, approve) => emit('asn:cmd', { op: 'group-decide', id, cardId, approve }),
      skin, termViewApi, eventHub, callState, f, roster, me, chatBarApi, selfNode, loadOlder, log, look, friendAv, meAv, avatars, voice, photoApi, shotApi, usageApi, usageAccount, compactLimit, beingViewed, plain, nickWithDevice, ctl, RESIZE_DIRS, resizeFrom,
      viewedStop: vid => emit('asn:cmd', { op: 'viewed-stop', id: vid }),
      send: (text, opts) => emit('asn:cmd', { op: 'send', id, text, voice: opts?.voice === true, replySeq: opts?.replySeq }),
      nudge: () => emit('asn:cmd', { op: 'nudge', id }),
      barRecord,
      attach,
      toggleDp: () => emit('asn:cmd', { op: 'dp' }),
    }
  },
})
app.component('chat-pane', ChatPane)
app.component('asn-ask-box', AsnAskBox)
app.component('AsnDropHint', AsnDropHint)
installBanner(app)
app.component('line-icon', LineIcon)
await loadAvatarStyle(currentAvatarStyle())
app.mount('#app')
guardBlankScreen(document.getElementById('app'))
blockContextMenu(document)
guardImeKeys(window)
keepHandlersOnClockBack(window)
