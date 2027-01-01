// 指引／設定的獨立視窗（分離模式）：只顯示，狀態與動作都交給名單視窗裡的樞紐（用事件溝通，跟 chat.js 同一套）。
//   ?kind=guide  ＝ 指引視窗：asn:panel 事件告訴它現在顯示哪一篇
//   ?kind=setting＝ 設定視窗：asn:panel 告訴它顯示哪一類，asn:settings 送來設定快照，改了什麼用 asn:set 送回樞紐
// 設定值、金鑰、存檔都不在這扇視窗；唯一在這裡做的事是把選的圖裁成大頭貼（純畫面運算），裁好再交給樞紐上傳。
import { LineIcon } from '../../lib/chat/line-icons.mjs'
import { blockContextMenu } from '../../lib/core/nomenu.mjs'
import { GuideDoc } from '../../lib/settings/guide-doc.mjs'
import { SettingsPanel } from '../../lib/settings/settings-panel.mjs'
import { PANEL_KINDS, panelItem, panelTitle } from '../../lib/settings/panels.mjs'
import { avatarSrc, selfAvatarSrc } from '../../lib/avatar/avatar.mjs'
import { currentAvatarStyle, loadAvatarStyle, syncAvatarStyle } from '../../lib/avatar/avatar-style.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import { avatarFromFile } from '../../lib/avatar/avatar-canvas.mjs'
import { RESIZE_DIRS, authApi, createWindowHub, ctl, emit, fpShowCancel, initFrame, knownDeviceApi, resizeFrom, siteApi, cloudApi } from '../../lib/core/tauri.mjs'
import { NOTICE_API } from '../../lib/settings/notice-prefs.mjs'
import { LOGIN_URL_HUB } from '../../lib/account/login-url.mjs'
import { TAKEOVER_API } from '../../lib/partner/takeover.mjs'
import { takeoverApi } from './takeover-api.mjs'
import { createReleasesLoader } from '../../lib/update/releases.mjs'
import { createUpdateFeed } from '../../lib/update/update-feed.mjs'
import { remoteUpdatesFrom } from '../../lib/update/remote-update-flow.mjs'
import { usePanelDevice } from './use-panel-device.mjs'
import { withCloudKeys } from '../../lib/settings/wide-device.mjs'
import { AsnCloudClaim } from '../../parts/cloud-claim.mjs'
import { createCloudClaim } from '../../lib/account/cloud-claim.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'
import { winSize } from '../../lib/core/win-size.mjs'
import { guardImeKeys } from '../../lib/core/ime-keys.mjs'
import { keepHandlersOnClockBack } from '../../lib/core/clock-back.mjs'
import { pageScreen } from '../../shells/page-screen.mjs'
import { FpQrCanvas, QR_TEXT, normalizeQr } from '../../lib/device/fp-qr.mjs'
import { FP_SHOW_TEXT, FP_SHOW_WINDOW_MS, applyFpShow, groupFp16 } from '../../lib/device/fp-show.mjs'
import { AsnButton, AsnStatus } from '../../lib/core/ui-kit.mjs'
import { capsDesktop } from '../../shells/caps-desktop.mjs'
export const caps = capsDesktop
import { ATTRS_DESKTOP, applyPlatformAttrs } from '../../shells/platform-attrs.mjs'
import { guardBlankScreen } from '../../lib/core/blank-guard.mjs'
applyPlatformAttrs(document.documentElement, ATTRS_DESKTOP)
installUiLog({ source: 'panel' })

const { createApp, ref, reactive, computed, onMounted } = Vue
await initFrame()
// 視窗之間的事件與 Rust 對這扇視窗送的事件共用這一座；tauri.mjs 與 initFrame 各自另有一座，只訂不相干的事件
const eventHub = createWindowHub()
const qs = new URLSearchParams(location.search)
const q = qs.get('kind')
// ?kind=fpshow＝手機正在核對這台的指紋（#1863）：只由 Rust 的領取迴圈開關，不是分頁、不跟樞紐打招呼
const kind = q === 'fpshow' ? 'fpshow' : PANEL_KINDS.includes(q) ? q : 'guide'

// 核對指紋的視窗：請求編號與到期時間（毫秒）由 Rust 放在網址，新的請求取代舊的時用 asn:fpshow 換；QR 與指紋向本機要
function useFpShow(eventHub) {
  const until0 = Number(qs.get('until'))
  const fps = reactive({ id: qs.get('id') ?? '', until: Number.isFinite(until0) && until0 > 0 ? until0 : Date.now() + FP_SHOW_WINDOW_MS, left: 0, qr: null, fp: '', err: '', busy: false })
  const tickLeft = () => { fps.left = Math.min(FP_SHOW_WINDOW_MS, Math.max(0, fps.until - Date.now())) }   // 最多顯示 5 分鐘（請求的壽命）
  const load = async () => {
    try {
      const qr = normalizeQr(await knownDeviceApi.ownFingerprintQr())
      if (!qr) throw new Error('bad_qr_rows')
      fps.qr = qr
    } catch (e) { console.info('[ASN] 指紋 QR Code 做不出來', String(e?.message ?? e)); fps.err = FP_SHOW_TEXT.pcQrFailed }
    try { fps.fp = groupFp16(String(await knownDeviceApi.ownFingerprint() ?? '').slice(0, 16)) } catch (e) { console.info('[ASN] 這台的指紋讀不到', String(e?.message ?? e)) }
  }
  eventHub.subscribe('asn:fpshow', p => { applyFpShow(fps, p); tickLeft() })   // Rust 對這扇視窗送的（emit_to）：視窗已開著又來新請求
  const fpsCancel = async () => {
    if (fps.busy || !fps.id) return
    fps.busy = true
    try { await fpShowCancel(fps.id) } catch (e) { console.info('[ASN] 取消核對沒送出，直接關窗', String(e?.message ?? e)); ctl('close') }
  }
  tickLeft()
  setInterval(tickLeft, 1000)
  void load()
  return { fps, fpsCancel }
}

const app = createApp({
  setup() {
    const key = ref(''), snap = ref(null), settings = ref(null), avatars = ref({}), localMsg = ref('')
    const item = computed(() => panelItem(kind, key.value))
    const title = computed(() => panelTitle(kind, key.value))
    const st = computed(() => (settings.value ? { ...settings.value, avMsg: localMsg.value || settings.value.avMsg } : null))
    const meAv = computed(() => selfAvatarSrc({ selfNode: snap.value?.selfNode ?? '', windowName: snap.value?.windowName ?? '', avatars: avatars.value }))
    const { releases, reload: reloadReleases } = createReleasesLoader(f => siteApi.siteReleases(f))
    const updateFeed = createUpdateFeed(() => siteApi.updateFeed(), releases)
    const devices = computed(() => (Array.isArray(settings.value?.devices) ? settings.value.devices : []))
    const cloudClaim = createCloudClaim({ api: cloudApi, reactive })
    const device = usePanelDevice({ kind, key, devices: computed(() => withCloudKeys(devices.value, cloudClaim)), openChat: id => emit('asn:cmd', { op: 'open-chat', id }), rel: releases, feed: updateFeed, loadRel: reloadReleases, remote: remoteUpdatesFrom({ state: () => settings.value?.remoteUpdates, send: c => emit('asn:cmd', c) }) })
    const avatarOf = f => avatarSrc(f, { avatars: avatars.value })
    eventHub.subscribe('asn:panel', p => { if (p.kind !== kind) return; key.value = p.key; document.title = panelTitle(kind, p.key); if (p.node) device.aim(p.node) })
    eventHub.subscribe('asn:settings', s => { settings.value = s; localMsg.value = '' })
    eventHub.subscribe('asn:state', s => { snap.value = s })
    eventHub.subscribe('asn:avatar-style', syncAvatarStyle)
    eventHub.subscribe('asn:avatars', a => { avatars.value = a ?? {} })
    let sizeTimer = null
    const fpShow = kind === 'fpshow' ? useFpShow(eventHub) : { fps: null, fpsCancel: () => {} }
    if (kind === 'fpshow') document.title = FP_SHOW_TEXT.pcTitle
    onMounted(async () => {
      if (kind === 'fpshow') return   // 這扇不跟樞紐要內容、不記大小
      // 視窗大小記住：停下來才通知樞紐存檔（樞紐下次開這扇視窗時用）。要在下面的 await 之前掛，掛載到就緒之間調整大小才不會漏記
      window.addEventListener('resize', () => {
        clearTimeout(sizeTimer)
        sizeTimer = setTimeout(() => emit('asn:set', { op: 'panel-size', kind, ...winSize() }), 400)
      })
      // 先等四個接收處都向橋註冊完再打招呼，樞紐回的內容才不會比接收處早到；掛不起來就記一行、照送（跟以前一樣不擋）
      try { await eventHub.readyFor(['asn:panel', 'asn:settings', 'asn:state', 'asn:avatars']) } catch (e) { console.warn(`[ASN] 面板視窗的事件沒掛好（asn:panel／asn:settings／asn:state／asn:avatars），照送 panel-hello：${e?.message ?? e}`) }
      emit('asn:cmd', { op: 'panel-hello', kind })
    })
    const pickFile = async file => {
      localMsg.value = ''
      try { emit('asn:set', { op: 'avatar-upload', value: await avatarFromFile(file) }) } catch (e) { localMsg.value = plainMessage(e) }
    }
    return {
      ...fpShow, FPS: FP_SHOW_TEXT, QR_TEXT,
      kind, key, title: computed(() => (kind === 'fpshow' ? FP_SHOW_TEXT.pcTitle : title.value)), itemTitle: computed(() => item.value?.title ?? ''), guide: computed(() => (kind === 'guide' ? item.value : null)),
      st, meAv, caps, ctl, authApi, RESIZE_DIRS, resizeFrom, pickFile, device, avatarOf, pageScreen, cloudClaim,
      act: (op, value) => emit('asn:set', { op, value }),
    }
  },
})
app.component('guide-doc', GuideDoc)
app.component('line-icon', LineIcon)
app.component('settings-panel', SettingsPanel)
app.component('AsnCloudClaim', AsnCloudClaim)
app.component('fp-qr-canvas', FpQrCanvas)
app.component('asn-button', AsnButton)
app.component('asn-status', AsnStatus)
await loadAvatarStyle(currentAvatarStyle())
app.provide(NOTICE_API, authApi)
app.provide(LOGIN_URL_HUB, eventHub)
app.provide(TAKEOVER_API, takeoverApi)
app.mount('#app')
guardBlankScreen(document.getElementById('app'))
blockContextMenu(document)
guardImeKeys(window)
keepHandlersOnClockBack(window)
