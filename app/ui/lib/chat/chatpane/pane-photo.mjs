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
  SAVED_OK_TEXT, TEXT, actionItems, actsMode, autoFetchOk, bigButtonText, createFetchQueue, fileCardHint, fileCardMode, gridCell, inlineBox, inlineState,
  previewFileItems, remainText, revealOnlyItems, useGrid
} from '../../photo/photo-inline.mjs'
import { DOC_EMPTY, DOC_MAX_BYTES, DOC_TOO_BIG, docText, previewKind } from '../../photo/doc-preview.mjs'
import { renderDocument } from '../markdown.mjs'
import { createSavedStates } from '../../photo/saved-state.mjs'
import { fetchLogLine, locate, navState, photoSeq, stepIndex, stepLogLine, swipeDir } from '../../photo/photo-nav.mjs'
import { shotFileName } from '../../photo/shot.mjs'
import { clearAndFocus, focusCompose } from './focus.mjs'
import { BAR_PRIORITY } from '../../status/bar-status.mjs'

const { ref, onMounted, onBeforeUnmount, nextTick, reactive, computed, onUpdated, watch } = Vue
// 看過的大圖：同一個畫面裡再點同一張不必再跨到 Rust（#1493）。登入、登出時清掉（photo.mjs）
const recentShown = shownPhotos

export function usePanePhoto({ props, emit, draft, draftKey, drafts, pickerOpen, msgsEl, composeEl, bar, say, fid }) {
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
      photoBusy.value = true
      const owner = fid(), key = draftKey.value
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
        if (caption && !drafts.read(key)) drafts.write(key, caption)   // 說明沒有跟著任何一張出去：還給輸入框
      } finally { photoBusy.value = false }
    }
    function pickPhoto(ev) { const fs = [...(ev.target.files ?? [])]; ev.target.value = ''; void sendFiles(fs) }
    // ---- 拍照（#1490，只有手機）：<input capture> 交給 WebView，由系統的相機 App 拍好交回（wry 走 ACTION_IMAGE_CAPTURE）；拍好就跟選圖一樣送出 ----
    // 本人取消什麼都不說（#3449）：相機真的開過（頁面被蓋住）又沒照片回來、或選檔欄位說取消，都是本人不想拍；只有按下去很快就回來、相機沒開成，才說明怎麼辦
    const camEl = ref(null), camWait = ref(false)
    const CAMERA_MISS = '打不開相機：請到手機的「設定 → 應用程式 → ASN → 權限」確認相機已允許；也可以改按「傳照片」從相簿選。'
    let camAt = 0, camTimer = 0, camOwner = '', camOpened = false, camBackAt = 0
    function openCamera() {
      if (!camEl.value || photoBusy.value) return
      camWait.value = true; camAt = Date.now(); camOwner = fid(); camOpened = false; camBackAt = 0; bar.withdraw('photo'); bar.withdraw('camera')
      camEl.value.click()
    }
    // 照片比 1.5 秒的等待晚到（大照片）：先前跳出的說明一起清掉
    function pickCamera(ev) { camWait.value = false; clearTimeout(camTimer); bar.withdraw('camera'); pickPhoto(ev) }
    function camSettle(backAt) {
      if (!camWait.value) return
      camWait.value = false; clearTimeout(camTimer)
      if (!camOpened && backAt - camAt < 2000) say({ key: 'camera', text: CAMERA_MISS, tone: 'fail', priority: BAR_PRIORITY.failure, friendId: camOwner, record: false })
    }
    function cameraMissed() { camSettle(camBackAt || Date.now()) }
    function cameraCancelled() { camSettle(Date.now()) }
    // 相機或權限框關掉、回到 ASN：等一下（照片交回來的 change 會先到）還沒拿到就結算；頁面被蓋住過＝相機真的開過
    function cameraBack() {
      if (!camWait.value) return
      if (document.visibilityState === 'hidden') { camOpened = true; return }
      if (Date.now() - camAt < 500) return
      camBackAt = Date.now(); clearTimeout(camTimer); camTimer = setTimeout(cameraMissed, 1500)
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
    const pvTall = ref(false)
    const zoomer = createZoom(zoom, undefined, on => { pvTall.value = on })
    const pvStyle = computed(() => zoomStyle(zoom))
    const onPvLoad = e => { pvTall.value = zoomer.onLoad(e) }
    const expired = p => photoExpired(p)
    // ---- 存檔位置（#2746）：每個存過的附件各自記著「存到哪」（Rust 的存檔位置表），畫面只問「檔案還在不在原位」：
    // here → 動作列換成「開啟資料夾」（條上不放鈕，#2731）；moved（被搬走或刪掉）→ 原本的下載／另存鈕回來、可以再存；沒存過 → 原樣；查不準 → 維持上一次的樣子。
    // 第二版（電腦）：here 而且後端說可以直接開（canOpen）→ 再多一顆「開啟檔案」，檔案卡的字與點擊也跟著變；手機沒有 photoApi.open，行為與第一版完全一樣。
    // 單張圖、檔案卡、看大圖三處共用 savedMap 這一份結果（擁有者 12-06：「如果東西存在那就是變成可以開啟資料夾」）
    const savedMap = reactive({})   // 附件編號 → { state: 'here'｜'moved', canOpen }；沒存過的沒有鍵
    const saved = createSavedStates({
      query: ids => props.photoApi.savedState(ids),
      onChange(id, state, canOpen) { if (state) savedMap[id] = { state, canOpen }; else delete savedMap[id] },
    })
    // 這個外殼能不能開檔案：只有電腦給了 open；手機沒有，畫面靠它自然區分兩邊
    const isDesk = computed(() => typeof props.photoApi?.open === 'function')
    // 存好之後：電腦的位置由 Rust 在存檔當下記好了（沒有 savedRecord），接著重問一次這個附件，才知道存好的路徑能不能直接開；
    // 手機等外殼把檔案放進「下載」之後，把給人看的位置交給 Rust 記，再標成 here（不重問，有記錄一律 here）。
    async function afterSaved(id, shown) {
      const record = props.photoApi?.savedRecord
      // 記不下來不能讓已經存好的檔案變成失敗（原文已由出口寫進 ui.log）；下一次查詢沒有這筆記錄，另存鈕就會回來
      if (typeof record === 'function') { try { await record(id, shown) } catch { /* 理由見上一行 */ } }
      saved.mark(id)
      if (isDesk.value && canQuerySaved.value) void saved.recheck([id])
    }
    // 儲存檔案（不能預覽的檔案點卡片就是它）：先跳出「另存新檔」選位置（取消就不下載），結果顯示在底下那一行
    async function saveFile(p) {
      bar.withdraw('save')
      const owner = fid()
      try {
        const path = await props.photoApi.save(p.id, p.name)
        // 存檔成功只上條 5 秒、不在對話尾端留記錄（擁有者 12-06）；失敗走 failBar，照留。
        // 條上只寫結果、不寫存到哪（#2750）：電腦的位置含使用者家目錄名，不放在畫面上；位置由動作列的「開啟資料夾」給。成功不另寫記錄行（ui.log 只記有這一則「已儲存」，不記條上的字，#2811）
        if (path) { say({ key: 'save', text: SAVED_OK_TEXT, tone: 'ok', priority: BAR_PRIORITY.save, friendId: owner, record: false }); await afterSaved(p.id, path) }
      } catch (e) { failBar('save', e, owner) }
    }
    // 開資料夾、開檔案共用：只送附件編號，路徑由 Rust 查表；失敗走底部條的失敗出口，接著重查一次：檔案真的不見了，另存鈕就回來
    const viaSaved = call => async id => {
      const owner = fid()
      try { await call(id) } catch (e) { failBar('save', e, owner); void saved.recheck([id]) }
    }
    const revealSaved = viaSaved(id => props.photoApi.reveal(id))
    const openSaved = viaSaved(id => props.photoApi.open(id))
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
    // 開資料夾的動作：外殼給了 reveal 才有（電腦開那個附件存檔的資料夾；手機開「下載」資料夾，不是那個檔案本身）
    const canReveal = computed(() => typeof props.photoApi?.reveal === 'function')
    const revealHere = p => canReveal.value && savedMap[p?.id]?.state === 'here'
    // 還在原位、而且後端說可以直接開啟檔案（只有電腦）
    const openHere = p => isDesk.value && revealHere(p) && savedMap[p?.id]?.canOpen === true
    // 圖片下面那一排動作：項目只從 photo-inline.mjs 的 actionItems 來；存過、檔案還在原位的附件換成「開啟資料夾」（可以直接開的前面再多「開啟檔案」）
    const attItems = p => actionItems({ phone: canShare.value, reveal: revealHere(p), open: openHere(p) })
    // 檔案卡下面那一排：電腦和單張圖同一份項目（沒存過、搬走的也有「另存新檔」）；手機只有存過、還在原位時多一顆「開啟資料夾」，沒存過沒有動作列；
    // 能預覽的檔案（#3000）點卡片是預覽，所以手機沒存過也要有「儲存」。過期的都沒有
    const fileItems = p => {
      if (photoExpired(p)) return []
      if (isDesk.value) return actionItems({ phone: false, reveal: revealHere(p), open: openHere(p) })
      if (previewKind(p)) return previewFileItems({ share: canShare.value && typeof globalThis.navigator?.share === 'function', reveal: revealHere(p) })
      return revealHere(p) ? revealOnlyItems() : []
    }
    // 檔案卡第二行的提示與點一下的行為，同一個函式決定（photo-inline.mjs 的 fileCardMode）
    const fileFlags = p => ({ desk: isDesk.value, reveal: revealHere(p), open: openHere(p), preview: !!previewKind(p) })
    const fileHint = p => fileCardHint(fileFlags(p))
    // 看大圖正開著的那一張（和單張圖、檔案卡同一份 savedMap，不另查）
    const viewerHere = computed(() => !!viewer.value && revealHere(viewer.value))
    const viewerOpen = computed(() => !!viewer.value && openHere(viewer.value))
    // 要查的附件：沒過期的檔案卡、載入完成（ready）的單張圖，加上正開著的看大圖；方格裡的圖與已過期的不變、不查（#2299）
    const askIds = computed(() => {
      const ids = []
      for (const m of props.log) {
        const grid = useGrid(imgsOf(m).length)
        for (const p of m?.photos ?? []) {
          if (!p?.id || photoExpired(p)) continue
          if (p.kind === 'file' || (!grid && picState(p) === 'ready')) ids.push(p.id)
        }
      }
      if (viewer.value?.id) ids.push(viewer.value.id)
      return ids
    })
    const canQuerySaved = computed(() => typeof props.photoApi?.savedState === 'function')
    watch(askIds, ids => { if (canQuerySaved.value) void saved.sync(ids) }, { immediate: true })
    // 視窗取得焦點：檔案可能在視窗外被搬走或搬回來，整批重查（Rust 不發事件，#2746）
    const onWindowFocus = () => { if (canQuerySaved.value) void saved.refresh() }
    onMounted(() => window.addEventListener('focus', onWindowFocus))
    onBeforeUnmount(() => window.removeEventListener('focus', onWindowFocus))
    async function shareFile(p) {
      bar.withdraw('save')
      const owner = fid()
      try { await props.photoApi.share(p.id, p.name) } catch (e) { failBar('save', e, owner) }
    }
    // 「儲存」「另存新檔」：目前只有一種存法（電腦跳「另存新檔」讓人選位置、手機存進「下載/ASN」），兩個都先走它；差異留給 #1912
    function actPhoto(p, key) {
      if (!props.photoApi) return
      if (key === 'share') return shareFile(p)
      if (key === 'reveal') return revealSaved(p.id)
      if (key === 'open') return openSaved(p.id)
      return saveFile(p)
    }
    // 點檔案卡：能預覽的 → 預覽；電腦存過、還在、可直接開 → 開啟檔案；還在但不能直接開 → 開資料夾；其餘（沒存過、搬走了、手機）→ 下載並另存
    function tapFile(p) {
      const mode = fileCardMode(fileFlags(p))
      if (mode === 'preview') return openDoc(p)
      if (mode === 'open') return openSaved(p.id)
      return mode === 'reveal' ? revealSaved(p.id) : saveFile(p)
    }
    async function openPhoto(p) {
      if (!props.photoApi || photoExpired(p)) return
      if (p.kind === 'file') return tapFile(p)
      zoomer.reset()
      const seen = recentShown.get(p.id)
      viewer.value = { id: p.id, name: p.name, title: photoTitle(p), thumb: p.thumb, src: seen || '', msg: seen ? '' : '載入中…', busy: false, n: 1, total: 1, who: '', at: '' }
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
    // 文件預覽（#3000）：開在看大圖那一層，另存、開資料夾、關閉、Esc、手機返回鍵都沿用看大圖的；沒有上一張下一張（文件不在照片串裡）
    async function openDoc(p) {
      zoomer.reset()
      const msg = props.log.find(m => m?.photos?.some(x => x.id === p.id))
      const at = msg && Number.isFinite(msg.t) ? `${whoOf(msg)}　${fmtDate(msg.t)}` : ''
      viewer.value = { id: p.id, name: p.name, title: p.name, thumb: '', src: '', doc: { html: '' }, msg: '', busy: false, n: 1, total: 1, who: '', at }
      if (p.bytes > DOC_MAX_BYTES) { viewer.value.msg = DOC_TOO_BIG; return }
      viewer.value.msg = TEXT.loading
      const t0 = Date.now()
      const still = () => viewer.value?.id === p.id
      try {
        const r = await props.photoApi.fetch(p.id, expiryMs(p))
        const html = renderDocument(docText(r.data_url))
        console.info(fetchLogLine(true, Date.now() - t0))
        if (still()) { viewer.value.doc = { html }; viewer.value.msg = html ? '' : DOC_EMPTY }
      } catch (e) {
        console.info(fetchLogLine(false, Date.now() - t0, e))
        if (still()) viewer.value.msg = plainMessage(e)
      }
    }
    // 同一個對話（或群組）的照片串（#1728）：只看這個畫面的 log，依信件時間排；看圖開著時新訊息進來也會跟著更新張數
    const whoOf = m => (m.k === 'me' ? plain(props.me.nick) : plain(m.who || props.friend.nick))
    const seqNow = () => photoSeq(props.log, { who: whoOf, now: Date.now() })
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
      const v = viewer.value; if (!v || v.doc) return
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
      swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, s: zoomer.swipeScale(), multi: false }
    }
    function swipeUp(e) {
      const w = swipe; if (!w) return
      if (e.pointerId !== w.id) return
      swipe = null
      if (w.multi) return
      const dir = swipeDir(e.clientX - w.x, e.clientY - w.y, Math.max(w.s, zoomer.swipeScale()))
      if (dir) void stepViewer(dir, '滑動')
    }
    const swipeCancel = () => { swipe = null }
    async function saveViewer() {
      const v = viewer.value; if (!v || v.busy || !(v.src || v.doc)) return   // 文件預覽看不了（太大、壞檔）也要能另存
      v.busy = true
      try {
        const path = await props.photoApi.save(v.id, v.name)
        if (path) { v.msg = SAVED_OK_TEXT; await afterSaved(v.id, path) } else v.msg = ''   // 看大圖也只寫結果（#2750），位置看旁邊的「開啟資料夾」
      } catch (e) { v.msg = plainMessage(e) } finally { v.busy = false }
    }
    const closeViewer = () => { viewer.value = null; zoomer.reset() }
    // 看大圖開了／關了告訴外面（手機用來推、退一筆瀏覽記錄，讓系統返回鍵只關掉看圖，#1537）；電腦不接
    watch(() => !!viewer.value, open => emit('viewer', open))
    // 看圖開著時窗格被拆掉（例如那位夥伴剛好被移除）：watch 不會再跑，補送一次「關」，手機才會把看圖那一筆記錄退掉（#1542 審查）
    onBeforeUnmount(() => { if (viewer.value) emit('viewer', false) })
    return {
      fileEl, photoBusy, pickPhoto, camEl, openCamera, pickCamera, cameraMissed, cameraCancelled, onPaste, shotOk,
      annot, startShot, annotDone, annotCancel, viewer, viewerHere, viewerOpen, zoom, zoomer, pvStyle, pvTall, onPvLoad, expired, revealSaved, openSaved,
      wantInline, imgsOf, filesOf, picState, picSrc, picBox, picActs, picNote, picBig, gridCellPx, attItems, fileItems, fileHint,
      actPhoto, openPhoto, stepViewer, swipeDown, swipeUp, swipeCancel, saveViewer, closeViewer
    }
}
