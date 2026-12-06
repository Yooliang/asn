// 對話區（setup 照片段）：選圖、拍照、截圖標註、對話裡的圖自動顯示、放大看（切換、縮放、滑動、另存）。
// 從 chatpane.mjs 的 setup() 切出來的一段組合函式（#2479 清債，只搬不改）：照原順序被 setup() 呼叫，要用的東西由外面傳進來、做出來的東西回傳。
import { plainMessage } from '../../notice/plain-errors.mjs'
import { fmtDate, plain } from '../text.mjs'
import {
  expiryMs, formatBytes, photoExpired, photoTitle, queueStepText, queueSummary, sendInOrder, shownPhotos
} from '../../photo/photo.mjs'
import { attachmentFromFile, imageFromBlob } from '../../photo/photo-canvas.mjs'
import { createZoom, zoomStyle } from '../../photo/photo-zoom.mjs'
import {
  actionItems, actsMode, autoFetchOk, bigButtonText, createFetchQueue, gridCell, inlineBox, inlineState,
  remainText, revealOnlyItems
} from '../../photo/photo-inline.mjs'
import { fetchLogLine, locate, navState, photoSeq, stepIndex, stepLogLine, swipeDir } from '../../photo/photo-nav.mjs'
import { shotFileName } from '../../photo/shot.mjs'
import { clearAndFocus, focusCompose } from './focus.mjs'
import { BAR_PRIORITY } from '../../status/bar-status.mjs'

const { ref, onMounted, onBeforeUnmount, nextTick, reactive, computed, onUpdated, watch } = Vue
// 看過的大圖：同一個畫面裡再點同一張不必再跨到 Rust（#1493）。登入、登出時清掉（photo.mjs）
const recentShown = shownPhotos

export function usePanePhoto({ props, emit, draft, pickerOpen, msgsEl, composeEl, bar, say, fid }) {
    // ---- 照片：選圖／貼上 → 前端壓縮（長邊 2048、短邊不足 1280 的長圖不縮、總像素 ≤ 8 MP、webp、≤ 5 MB）→ 發 photo 事件（樞紐經 Rust 上傳寄出）；輸入框裡的字當說明 ----
    // 要告訴使用者的字（傳送中、沒傳出去、存到哪裡）都走底部條的固定函式：進度優先級低、失敗與存檔較高，秒數用預設
    // 這一段的事件都要等（傳送、存檔、截圖、拍照）：手機的窗格跨夥伴重用，等的期間人可能切到另一位，所以每個事件開頭先抓 owner（fid()），
    // 說話時帶 friendId，失敗與記錄落在當初那一位的對話；撤回只在還停在那一位時做（不誤撤新那位的同名訊息）
    const fileEl = ref(null), photoBusy = ref(false)
    const failBar = (key, e, owner) => say({ key, text: plainMessage(e), tone: 'fail', priority: BAR_PRIORITY.failure, friendId: owner })
    const withdrawFor = (owner, key) => { if (fid() === owner) bar.withdraw(key) }
    // 送一張並等結果：外層（名單視窗、手機、對話視窗）送完呼叫 done({ ok, error })；太久沒回就當沒送出（#1497）
    const ATTACH_WAIT_MS = 180_000
    const attachAndWait = (photo, caption) => new Promise(resolve => {
      let over = false
      const done = r => { if (over) return; over = true; clearTimeout(t); resolve(r ?? { ok: true }) }
      const t = setTimeout(() => done({ ok: false, error: '等太久沒有結果，請看對話裡有沒有出現' }), ATTACH_WAIT_MS)
      emit('attach', photo, caption, done)
    })
    // 一次選多張（#1497）：依序一張一張處理、送出，顯示「傳送中 2／5…」；一張失敗不影響其他張，送完說明哪幾張沒傳出。
    // 輸入框裡的字當說明，掛在第一張「送成功」的上面（前面幾張被擋下就往後順延）；一張都沒送成就還給輸入框。
    // 每一張的大小、格式檢查照原本的規則（attachmentFromFile、Rust 端）
    async function sendFiles(files) {
      const list = [...(files ?? [])].filter(Boolean)
      if (!list.length || photoBusy.value) return
      photoBusy.value = true; savedId.value = ''
      const owner = fid()
      let caption = draft.value.trim()
      draft.value = ''; pickerOpen.value = false
      try {
        const r = await sendInOrder(list, async file => {
          const res = await attachAndWait(await attachmentFromFile(file), caption)
          if (res?.ok !== false) caption = ''   // 說明已經跟著這張出去了
          return res
        }, (i, n) => { say({ key: 'photo', text: queueStepText(i, n), tone: 'working', priority: BAR_PRIORITY.progress, seconds: 0, friendId: owner }) })
        const summary = queueSummary(r)
        if (summary) say({ key: 'photo', text: summary, tone: r.failed.length ? 'fail' : 'plain', priority: r.failed.length ? BAR_PRIORITY.failure : BAR_PRIORITY.other, friendId: owner })
        else withdrawFor(owner, 'photo')
        if (caption && !draft.value) draft.value = caption   // 說明沒有跟著任何一張出去：還給輸入框
      } finally { photoBusy.value = false }
    }
    function pickPhoto(ev) { const fs = [...(ev.target.files ?? [])]; ev.target.value = ''; void sendFiles(fs) }
    // ---- 拍照（#1490，只有手機）：<input capture> 交給 WebView，由系統的相機 App 拍好交回（wry 走 ACTION_IMAGE_CAPTURE）；拍好就跟選圖一樣送出 ----
    // 取消或沒允許相機時不會有照片：選檔欄位的 cancel 事件、或回到 App 後等一下還沒拿到照片，就用白話說明；輸入列不會卡住
    const camEl = ref(null), camWait = ref(false)
    const CAMERA_MISS = '沒有拍到照片：可能取消了，或沒有允許 ASN 使用相機。要拍照請到手機的「設定 → 應用程式 → ASN → 權限」打開相機；也可以改按「傳照片」從相簿選。'
    let camAt = 0, camTimer = 0, camOwner = ''   // camOwner：按下拍照時開著的是哪位夥伴（等相機回來的期間人可能切走）
    function openCamera() {
      if (!camEl.value || photoBusy.value) return
      camWait.value = true; camAt = Date.now(); camOwner = fid(); bar.withdraw('photo'); bar.withdraw('camera')
      camEl.value.click()
    }
    // 照片比 1.5 秒的等待晚到（大照片）：先前跳出的「沒有拍到照片」一起清掉
    function pickCamera(ev) { camWait.value = false; clearTimeout(camTimer); bar.withdraw('camera'); pickPhoto(ev) }
    function cameraMissed() { if (!camWait.value) return; camWait.value = false; clearTimeout(camTimer); say({ key: 'camera', text: CAMERA_MISS, tone: 'fail', priority: BAR_PRIORITY.failure, friendId: camOwner }) }
    // 相機或權限框關掉、回到 ASN：等一下（照片交回來的 change 會先到）還沒拿到就說明
    function cameraBack() {
      if (!camWait.value || document.visibilityState === 'hidden' || Date.now() - camAt < 500) return
      clearTimeout(camTimer); camTimer = setTimeout(cameraMissed, 1500)
    }
    onMounted(() => { if (!props.camera) return; window.addEventListener('focus', cameraBack); document.addEventListener('visibilitychange', cameraBack) })
    onBeforeUnmount(() => { clearTimeout(camTimer); window.removeEventListener('focus', cameraBack); document.removeEventListener('visibilitychange', cameraBack) })
    // 貼上圖片：先進標註畫面（可以直接按「傳送」不畫），不再直接送出
    function onPaste(ev) {
      const item = [...(ev.clipboardData?.items ?? [])].find(i => i.kind === 'file' && /^image\//.test(i.type))
      if (item) { ev.preventDefault(); openAnnot(item.getAsFile(), 'paste') }
    }
    // ---- 截圖＋標註：Rust 端隱藏視窗、框選螢幕任一區域 → 標註畫面 → 確定後走一樣的送出圖片流程 ----
    const shotOk = ref(false), annot = ref(null)   // annot：{ blob, name, busy, msg }
    function openAnnot(blob, from) {
      if (!blob || annot.value) return
      if (photoBusy.value) { say({ key: 'photo', text: '還在傳前面選的照片，傳完再貼。', priority: BAR_PRIORITY.other }); return }   // 不插隊（#1497）
      annot.value = { blob, name: from === 'paste' ? 'paste.png' : shotFileName(), busy: false, msg: '' }
    }
    async function startShot() {
      if (!props.shotApi || photoBusy.value || annot.value) return
      photoBusy.value = true; bar.withdraw('photo')
      const owner = fid()
      try { openAnnot(await props.shotApi.capture(), 'shot') } catch (e) { failBar('photo', e, owner) } finally { photoBusy.value = false }
    }
    async function annotDone({ blob, caption }) {
      const a = annot.value; if (!a || a.busy) return
      if (photoBusy.value) { a.msg = '還在傳前面選的照片，傳完再按傳送。'; return }   // 不插隊（#1497）
      a.busy = true; a.msg = ''
      try {
        const photo = await imageFromBlob(blob, a.name)
        emit('attach', photo, caption || draft.value.trim())
        draft.value = ''; annot.value = null
        focusCompose(composeEl)
      } catch (e) { a.msg = plainMessage(e); a.busy = false }
    }
    function annotCancel() { clearAndFocus(annot, composeEl) }
    // ---- 放大看：點縮圖才向收發室換下載網址（Rust 端）；另存時由系統對話框選位置 ----
    const viewer = ref(null)
    // 看大圖縮放（#1498）：每次打開、關掉都回到原本大小
    const zoom = reactive({ s: 1, x: 0, y: 0 })
    const zoomer = createZoom(zoom)
    const pvStyle = computed(() => zoomStyle(zoom))
    const expired = p => photoExpired(p)
    // 一般檔案不預覽：點了先跳出「另存新檔」選位置（取消就不下載），結果顯示在底下那一行
    // savedId：最近一次存好的附件編號。「開啟資料夾」放在那個附件下面的動作列（條上不放鈕，#2731）；
    // reveal 只會開「最近存的那個資料夾」（Rust 記著、不帶參數），所以同一時間只有最近存好的那一個附件有這個動作。
    // 下一次存檔開始、存檔失敗、分享、開資料夾失敗都清掉
    const savedId = ref('')
    async function saveFile(p) {
      savedId.value = ''; bar.withdraw('save')
      const owner = fid()
      try {
        const path = await props.photoApi.save(p.id, p.name)
        // 存檔成功只上條 5 秒、不在對話尾端留記錄（路徑再長也不留，擁有者 12-06）；失敗走 failBar，照留
        if (path) { say({ key: 'save', text: `已存到：${path}`, tone: 'ok', priority: BAR_PRIORITY.save, friendId: owner, record: false }); savedId.value = p.id }
      } catch (e) { failBar('save', e, owner) }
    }
    async function revealSaved() {
      const owner = fid()
      try { await props.photoApi.reveal() } catch (e) { failBar('save', e, owner); savedId.value = '' }
    }
    // ---- 對話裡的圖片直接顯示（#1911）：縮圖先放著，捲進畫面才自動下載大圖（同時最多 2 張、其餘排隊；超過大小門檻要人按） ----
    // 大圖放在 shownPhotos（photo.mjs）：看得到的圖釘住不丟，捲出畫面後依「最久沒看」與總量上限才丟；點開大圖與這裡共用同一份
    const picTick = ref(0)                           // 大圖記憶體有變就加一，畫面重畫
    const jobs = reactive({}), forced = reactive({}), inView = reactive({})   // 下載狀態、人按過「下載照片」、目前在畫面內
    const attPhoto = id => { for (const m of props.log) for (const p of m?.photos ?? []) if (p?.id === id) return p; return null }
    const fetchQueue = createFetchQueue({
      onChange(id, st) { if (st === 'queued' || st === 'loading' || st === 'failed') jobs[id] = st; else delete jobs[id] },
    })
    async function loadInline(p) {
      const t0 = Date.now()
      try {
        const r = await props.photoApi.fetch(p.id, expiryMs(p))
        console.info(fetchLogLine(true, Date.now() - t0))
        recentShown.set(p.id, r.data_url)
      } catch (e) { console.info(fetchLogLine(false, Date.now() - t0, e)); throw e }
    }
    function wantInline(p, force = false) {
      if (!props.photoApi || p.kind !== 'image' || photoExpired(p) || recentShown.has(p.id)) return
      if (!force && (jobs[p.id] === 'failed' || !autoFetchOk(p, props.phone) && !forced[p.id])) return
      if (force) { forced[p.id] = true; delete jobs[p.id] }
      fetchQueue.add(p.id, () => loadInline(p))
    }
    const onShownChange = () => { picTick.value++; for (const id of Object.keys(inView)) { const p = inView[id] && attPhoto(id); if (p) wantInline(p) } }
    const unsubShown = recentShown.subscribe(onShownChange)
    function onSeen(entries) {
      for (const e of entries) {
        const id = e.target?.dataset?.att, p = id && attPhoto(id)
        if (!p) continue
        if (e.isIntersecting) { inView[id] = true; recentShown.pin(id); wantInline(p) }
        else { inView[id] = false; recentShown.unpin(id); fetchQueue.cancel(id) }
      }
    }
    let seenIo = null
    function scanAtt() {
      const root = msgsEl.value
      const fresh = root ? root.querySelectorAll('[data-att]:not([data-obs])') : []
      if (!fresh.length) return
      if (!seenIo && typeof IntersectionObserver !== 'undefined') seenIo = new IntersectionObserver(onSeen, { root, rootMargin: '160px 0px', threshold: 0.01 })
      for (const el of fresh) {
        el.setAttribute('data-obs', '1')
        if (seenIo) seenIo.observe(el); else onSeen([{ target: el, isIntersecting: true }])
      }
    }
    onMounted(() => nextTick(scanAtt))
    onUpdated(scanAtt)
    onBeforeUnmount(() => { unsubShown(); if (seenIo) seenIo.disconnect(); for (const id of Object.keys(inView)) { recentShown.unpin(id); fetchQueue.cancel(id) } })
    const imgsOf = m => (m?.photos ?? []).filter(p => p.kind !== 'file')
    const filesOf = m => (m?.photos ?? []).filter(p => p.kind === 'file')
    const picState = p => {
      void picTick.value
      return inlineState(p, { phone: props.phone, shown: recentShown.has(p.id), job: jobs[p.id], forced: !!forced[p.id], visible: !!inView[p.id] })
    }
    const picSrc = p => { void picTick.value; return recentShown.peek(p.id) || p.thumb || '' }
    const picBox = p => inlineBox(p, { phone: props.phone })
    const picActs = p => actsMode(picState(p))
    const picNote = p => remainText(p)
    const picBig = p => bigButtonText(p, formatBytes)
    const gridCellPx = computed(() => gridCell({ phone: props.phone }))
    const canShare = computed(() => !!(props.phone && props.photoApi && typeof props.photoApi.share === 'function'))
    // 開資料夾的動作：外殼給了 reveal 才有（電腦開最近存的資料夾；手機開「下載」資料夾，不是那個檔案本身）
    const canReveal = computed(() => typeof props.photoApi?.reveal === 'function')
    const revealHere = p => canReveal.value && !!savedId.value && savedId.value === p?.id
    // 圖片下面那一排動作：項目只從 photo-inline.mjs 的 actionItems 來；最近存好的那一張多一個「開啟資料夾」
    const attItems = p => actionItems({ phone: canShare.value, reveal: revealHere(p) })
    const fileItems = p => (revealHere(p) ? revealOnlyItems() : [])
    async function shareFile(p) {
      savedId.value = ''; bar.withdraw('save')
      const owner = fid()
      try { await props.photoApi.share(p.id, p.name) } catch (e) { failBar('save', e, owner) }
    }
    // 「儲存」「另存新檔」：目前只有一種存法（電腦跳「另存新檔」讓人選位置、手機存進「下載/ASN」），兩個都先走它；差異留給 #1912
    function actPhoto(p, key) {
      if (!props.photoApi) return
      if (key === 'share') return shareFile(p)
      if (key === 'reveal') return revealSaved()
      return saveFile(p)
    }
    async function openPhoto(p) {
      if (!props.photoApi || photoExpired(p)) return
      if (p.kind === 'file') return saveFile(p)
      zoomer.reset()
      const seen = recentShown.get(p.id)
      viewer.value = { id: p.id, name: p.name, saved: false, title: photoTitle(p), thumb: p.thumb, src: seen || '', msg: seen ? '' : '載入中…', busy: false, n: 1, total: 1, who: '', at: '' }
      syncNav()
      if (seen) return
      const t0 = Date.now()
      try {
        const r = await props.photoApi.fetch(p.id, expiryMs(p))
        console.info(fetchLogLine(true, Date.now() - t0))
        recentShown.set(p.id, r.data_url)
        if (viewer.value && viewer.value.id === p.id) { viewer.value.src = r.data_url; viewer.value.msg = '' }
      } catch (e) {
        console.info(fetchLogLine(false, Date.now() - t0, e))
        if (viewer.value && viewer.value.id === p.id) viewer.value.msg = plainMessage(e)
      }
    }
    // 同一個對話（或群組）的照片串（#1728）：只看這個畫面的 log，依信件時間排；看圖開著時新訊息進來也會跟著更新張數
    const seqNow = () => photoSeq(props.log, { who: m => (m.k === 'me' ? plain(props.me.nick) : plain(m.who || props.friend.nick)), now: Date.now() })
    function syncNav() {
      const v = viewer.value; if (!v) return
      const seq = seqNow(), i = locate(seq, v.id)
      if (i < 0) return
      const st = navState(i, seq.length)
      v.n = st.n; v.total = st.total; v.who = seq[i].who; v.at = fmtDate(seq[i].t)
    }
    watch(() => props.log.length, syncNav)
    // 切到上一張／下一張：到頭、到尾就停；每次都重新開圖，縮放自然歸零
    async function stepViewer(dir, via = '箭頭') {
      const v = viewer.value; if (!v) return
      const seq = seqNow(), i = locate(seq, v.id)
      const j = stepIndex(i, dir, seq.length)
      console.info(stepLogLine(via, dir, i, j, seq.length))
      if (j < 0 || j === i) return
      await openPhoto(seq[j].p)
    }
    // 手機：左滑下一張（較新）、右滑上一張（較舊）。放大中是平移、雙指是縮放，都不切換
    let swipe = null
    function swipeDown(e) {
      if (e.pointerType === 'mouse') return
      if (swipe && !e.isPrimary) { swipe.multi = true; return }   // 第二根手指＝雙指縮放；新的一次按下（主指）一律重新開始，免得上一次沒收到放開而卡住
      swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, s: zoom.s, multi: false }
    }
    function swipeUp(e) {
      const w = swipe; if (!w) return
      if (e.pointerId !== w.id) return
      swipe = null
      if (w.multi) return
      const dir = swipeDir(e.clientX - w.x, e.clientY - w.y, Math.max(w.s, zoom.s))
      if (dir) void stepViewer(dir, '滑動')
    }
    const swipeCancel = () => { swipe = null }
    async function saveViewer() {
      const v = viewer.value; if (!v || v.busy || !v.src) return
      v.busy = true
      v.saved = false; savedId.value = ''
      try {
        const path = await props.photoApi.save(v.id, v.name)
        if (path) { v.msg = `已存到：${path}`; v.saved = true; savedId.value = v.id } else v.msg = ''
      } catch (e) { v.msg = plainMessage(e) } finally { v.busy = false }
    }
    const closeViewer = () => { viewer.value = null; zoomer.reset() }
    // 看大圖開了／關了告訴外面（手機用來推、退一筆瀏覽記錄，讓系統返回鍵只關掉看圖，#1537）；電腦不接
    watch(() => !!viewer.value, open => emit('viewer', open))
    // 看圖開著時窗格被拆掉（例如那位夥伴剛好被移除）：watch 不會再跑，補送一次「關」，手機才會把看圖那一筆記錄退掉（#1542 審查）
    onBeforeUnmount(() => { if (viewer.value) emit('viewer', false) })
    return {
      fileEl, photoBusy, pickPhoto, camEl, openCamera, pickCamera, cameraMissed, onPaste, shotOk,
      annot, startShot, annotDone, annotCancel, viewer, zoom, zoomer, pvStyle, expired, savedId, revealSaved,
      wantInline, imgsOf, filesOf, picState, picSrc, picBox, picActs, picNote, picBig, gridCellPx, attItems, fileItems,
      actPhoto, openPhoto, stepViewer, swipeDown, swipeUp, swipeCancel, saveViewer, closeViewer
    }
}
