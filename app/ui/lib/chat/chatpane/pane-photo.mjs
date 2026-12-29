import { plainChineseError, plainMessage, rawMessage } from '../../notice/plain-errors.mjs'
import { fmtDate, plain } from '../text.mjs'
import {
  expiryMs, formatBytes, photoExpired, photoTitle, PICK_MULTI_MAX, queueStepText, queueSummary, allNoted, sendInOrder, shownPhotos
} from '../../photo/photo.mjs'
import { clipboardImage, emptyPaste } from '../../photo/clipboard-image.mjs'
import { imageFromBlob } from '../../photo/photo-canvas.mjs'
import { pastedFiles } from '../../photo/paste-image.mjs'
import { attachWaitMs } from '../../photo/attach-time.mjs'
import { t } from '../../i18n/t.mjs'
import { usePanePending } from './pane-pending.mjs'
import { createZoom, viewerImg, zoomStyle } from '../../photo/photo-zoom.mjs'
import {
  SAVED_OK_TEXT, TEXT, actionItems, actsMode, autoFetchOk, bigButtonText, createFetchQueue, failTexts, fileCardHint, fileCardMode, gridCell, inlineBox, inlineState,
  previewFileItems, remainText, revealOnlyItems, SHARE_FAILED, useGrid
} from '../../photo/photo-inline.mjs'
import { DOC_EMPTY, DOC_MAX_BYTES, DOC_TOO_BIG, docText, previewKind } from '../../photo/doc-preview.mjs'
import { renderDocument } from '../markdown.mjs'
import { createSavedStates } from '../../photo/saved-state.mjs'
import { fetchLogLine, locate, navState, photoSeq, stepIndex, stepLogLine, swipeDir } from '../../photo/photo-nav.mjs'
import { shotFileName } from '../../photo/shot.mjs'
import { focusHold } from '../../core/dialog.mjs'
import { clearAndFocus, focusCompose } from './focus.mjs'
import { selfNameIn } from '../../mobile/mobile-rooms.mjs'
import { DROP_TEXT } from '../file-drop.mjs'
import { sinceMs } from '../../core/paced-query.mjs'

const { getCurrentInstance, ref, onMounted, onBeforeUnmount, nextTick, reactive, computed, onUpdated, watch } = Vue
const recentShown = shownPhotos
const saving = reactive({})

export function usePanePhoto({ props, emit, draft, draftKey, drafts, pickerOpen, replying, msgsEl, composeEl, tell, untell, fid, termCompose, scrollDown, followTail }) {
    const fileEl = ref(null), photoBusy = ref(false)
    const failBar = (key, e, owner) => tell(key === 'save' ? 'save_failed' : 'photo_failed', { text: plainMessage(e) }, { friendId: owner })
    const openFailText = e => { console.info('[ASN] 附件打不開', rawMessage(e)); return plainChineseError(e, TEXT.openFail) }
    const withdrawFor = (owner, key) => { if (fid() === owner) untell(key === 'save' ? 'save_done' : 'photo_step') }
    const self = getCurrentInstance()
    const attachAndWait = (photo, caption, owner, left = []) => new Promise(resolve => {
      let over = false
      const done = r => { if (over) return; over = true; clearTimeout(timer); resolve(r ?? { ok: true }) }
      const timer = setTimeout(() => done({ ok: false, error: '等太久沒有結果，請看對話裡有沒有出現' }), attachWaitMs(photo))
      timer?.unref?.()
      if (!self.isUnmounted) emit('attach', photo, caption, done, owner, left)
      else if (self.vnode.props?.onAttach) void self.vnode.props.onAttach(photo, caption, done, owner)
      else done({ ok: false, error: '對話已經關掉' })
    })
    const pending = usePanePending({ props, fid, draftKey, drafts, replying, giveBack, attachAndWait, scrollDown, followTail, tell, untell, busy: photoBusy })
    const { pendingHere, pendAdd, pendDeliver, pendSaid, onPendAct, onPendNoPrev, onPendSize } = pending
    function takeReply() {
      const target = replying.value
      replying.value = null
      return target ? { target, sent: false } : null
    }
    function giveBackReply(reply, owner) {
      if (reply && !reply.sent && !replying.value && fid() === owner) replying.value = reply.target
    }
    function giveBack(ids, caption, { key, owner, reply }) {
      if (!caption) return
      const inBox = !drafts.read(key)
      pendSaid(ids, caption, key, inBox)
      if (!inBox) return
      giveBackReply(reply, owner)
      drafts.write(key, caption)
    }
    async function sendFiles(files) {
      const list = [...(files ?? [])].filter(Boolean)
      if (!list.length || photoBusy.value) return
      photoBusy.value = true
      const owner = fid(), key = draftKey.value
      const reply = takeReply()
      let caption = draft.value.trim()
      draft.value = ''; pickerOpen.value = false
      const ids = list.slice(0, PICK_MULTI_MAX).map(file => pendAdd(file, null))
      try {
        const r = await sendInOrder(list, async (file, i) => {
          const res = await pendDeliver(ids[i], caption, reply)
          if (res?.ok !== false) caption = ''
          return res
        }, (i, n) => { if (!self.isUnmounted) tell('photo_step', { text: queueStepText(i, n) }, { friendId: owner }) })
        const summary = queueSummary(r)
        if (self.isUnmounted) console.info('[ASN] 對話關掉以後，剩下的檔案都處理完了')
        else if (summary) tell(r.failed.length ? 'photo_failed' : 'photo_done', { text: summary }, { friendId: owner, ...(allNoted(r) ? { record: false } : {}) })
        else withdrawFor(owner, 'photo')
        giveBack(ids, caption, { key, owner, reply })
      } finally { photoBusy.value = false }
    }
    function pickPhoto(ev) { const fs = [...(ev.target.files ?? [])]; ev.target.value = ''; void sendFiles(fs) }
    const camEl = ref(null), camWait = ref(false)
    let camAt = 0, camTimer = 0, camOwner = '', camOpened = false, camBackAt = 0
    function openCamera() {
      if (!camEl.value || photoBusy.value) return
      camWait.value = true; camAt = Date.now(); camOwner = fid(); camOpened = false; camBackAt = 0; untell('photo_step'); untell('camera_miss')
      camEl.value.click()
    }
    function pickCamera(ev) { camWait.value = false; clearTimeout(camTimer); untell('camera_miss'); pickPhoto(ev) }
    function camSettle(backAt) {
      if (!camWait.value) return
      camWait.value = false; clearTimeout(camTimer)
      if (!camOpened && backAt - camAt < 2000) tell('camera_miss', {}, { friendId: camOwner })
    }
    function cameraMissed() { camSettle(camBackAt || Date.now()) }
    function cameraCancelled() { camSettle(Date.now()) }
    // 相機或權限框關掉、回到 ASN：等一下（照片交回來的 change 會先到）還沒拿到就結算；頁面被蓋住過＝相機真的開過
    function cameraBack() {
      if (!camWait.value) return
      if (document.visibilityState === 'hidden') { camOpened = true; return }
      if (sinceMs(camAt, Date.now()) < 500) return
      camBackAt = Date.now(); clearTimeout(camTimer); camTimer = setTimeout(cameraMissed, 1500)
    }
    onMounted(() => { if (!props.camera) return; window.addEventListener('focus', cameraBack); document.addEventListener('visibilitychange', cameraBack) })
    onBeforeUnmount(() => { clearTimeout(camTimer); window.removeEventListener('focus', cameraBack); document.removeEventListener('visibilitychange', cameraBack) })
    function onPaste(ev) {
      const files = pastedFiles(ev.clipboardData)
      if (files.length) { ev.preventDefault(); if (files.length > 1) pasteMany(files); else openAnnot(files[0], 'paste') }
      else if (emptyPaste(ev.clipboardData)) void pasteFromClipboard(fid())
    }
    function pasteMany(files) {
      if (photoBusy.value) { tell('photo_busy'); return }
      const why = dropWhy()
      if (why) tell('photo_failed', { text: why }, { record: false })
      else void sendFiles(files)
    }
    async function pasteFromClipboard(owner) {
      try { const blob = await clipboardImage(); if (fid() === owner) openAnnot(blob, 'paste') } catch (e) { console.info('[ASN] 剪貼簿的圖片讀不到', String(e?.message ?? e)) }
    }
    const shotOk = ref(false), annot = ref(null), annotEl = ref(null)
    const dropWhy = () => (props.friend?.isNotice === true ? DROP_TEXT.notice : termCompose.value ? DROP_TEXT.term : photoBusy.value ? DROP_TEXT.busy : '')
    function dropFiles(files) { if (!dropWhy()) void sendFiles(files) }
    function openAnnot(blob, from) {
      if (!blob || annot.value) return
      if (photoBusy.value) { tell('photo_busy'); return }
      annot.value = { blob, name: from === 'paste' ? 'paste.png' : shotFileName(), key: draftKey.value, busy: false, msg: '' }
    }
    async function startShot() {
      if (!props.shotApi || photoBusy.value || annot.value) return
      photoBusy.value = true; untell('photo_step')
      const owner = fid()
      let shot = null
      try { shot = await props.shotApi.capture() } catch (e) { failBar('photo', e, owner) } finally { photoBusy.value = false }
      openAnnot(shot, 'shot')
    }
    async function annotDone({ blob, caption }) {
      const a = annot.value; if (!a || a.busy) return
      if (photoBusy.value) { a.msg = '還在傳前面選的照片，傳完再按傳送。'; return }
      a.busy = true; a.msg = ''
      try {
        const photo = await imageFromBlob(blob, a.name)
        const key = draftKey.value, owner = fid(), reply = takeReply()
        const id = pendAdd(blob, photo)
        void pendDeliver(id, caption, reply).then(res => {
          if (res?.ok === false) giveBack([id], caption, { key, owner, reply })
        })
        if (caption) draft.value = ''
        annot.value = null
        focusCompose(composeEl)
      } catch (e) { a.msg = plainMessage(e); a.busy = false }
    }
    function annotCancel(left, from) {
      const key = annot.value.key, now = drafts.read(key).trim()
      if (left) drafts.write(key, now && now !== from ? now + '\n' + left : left)
      clearAndFocus(annot, composeEl)
    }
    const viewer = ref(null)
    const zoom = reactive({ s: 1, x: 0, y: 0 })
    const pvTall = ref(false)
    const zoomer = createZoom(zoom, undefined, on => { pvTall.value = on }, viewerImg)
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
    const isDesk = computed(() => typeof props.photoApi?.open === 'function')
    async function afterSaved(id, shown) {
      const record = props.photoApi?.savedRecord
      if (typeof record === 'function') { try { await record(id, shown) } catch (e) { console.info('[ASN] 存好的位置沒記下來，另存鈕會回來', String(e?.message ?? e)) } }
      saved.mark(id)
      if (isDesk.value && canQuerySaved.value) void saved.recheck([id])
    }
    const isSaving = p => saving[p?.id] === true
    async function saveFile(p) {
      if (isSaving(p)) return
      saving[p.id] = true
      untell('save_done')
      const owner = fid()
      try {
        const path = await props.photoApi.save(p.id, p.name)
        if (path) { tell('save_done', {}, { friendId: owner }); await afterSaved(p.id, path) }
      } catch (e) { failBar('save', openFailText(e), owner) } finally { delete saving[p.id] }
    }
    const viaSaved = call => async id => {
      const owner = fid()
      try { await call(id) } catch (e) { failBar('save', e, owner); void saved.recheck([id]) }
    }
    const revealSaved = viaSaved(id => props.photoApi.reveal(id))
    const openSaved = viaSaved(id => props.photoApi.open(id))
    const picTick = ref(0)
    const jobs = reactive({}), failWhy = reactive({}), forced = reactive({}), inView = reactive({})
    const photoLogNow = () => props.photoLog ?? props.log
    const attPhoto = id => { for (const m of photoLogNow()) for (const p of m?.photos ?? []) if (p?.id === id) return p; return null }
    const fetchQueue = createFetchQueue({
      onChange(id, st, e) { if (st === 'failed') failWhy[id] = failTexts(e); else delete failWhy[id]; if (st === 'queued' || st === 'loading' || st === 'failed') jobs[id] = st; else delete jobs[id] },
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
    const picWhy = p => failWhy[p.id] ?? null
    const picBox = p => inlineBox(p, { phone: props.phone })
    const picActs = p => actsMode(picState(p))
    const picNote = p => remainText(p)
    const picBig = p => bigButtonText(p, formatBytes)
    const gridCellPx = computed(() => gridCell({ phone: props.phone }))
    const canShare = computed(() => !!(props.phone && props.photoApi && typeof props.photoApi.share === 'function'))
    const canReveal = computed(() => typeof props.photoApi?.reveal === 'function')
    const revealHere = p => canReveal.value && savedMap[p?.id]?.state === 'here'
    const openHere = p => isDesk.value && revealHere(p) && savedMap[p?.id]?.canOpen === true
    const attItems = p => actionItems({ phone: !!(props.phone && props.photoApi), reveal: revealHere(p), open: openHere(p) }).filter(it => canShare.value || it.key !== 'share')
    const fileItems = p => {
      if (photoExpired(p)) return []
      if (isDesk.value) return actionItems({ phone: false, reveal: revealHere(p), open: openHere(p) })
      if (previewKind(p)) return previewFileItems({ share: canShare.value, reveal: revealHere(p) })
      return revealHere(p) ? revealOnlyItems() : []
    }
    const fileFlags = p => ({ desk: isDesk.value, reveal: revealHere(p), open: openHere(p), preview: !!previewKind(p) })
    const fileHint = p => (isSaving(p) ? t('photo.downloading') : fileCardHint(fileFlags(p)))
    const viewerHere = computed(() => !!viewer.value && revealHere(viewer.value))
    const viewerOpen = computed(() => !!viewer.value && openHere(viewer.value))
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
      untell('save_done')
      const owner = fid()
      try { await props.photoApi.share(p.id, p.name) } catch (e) { console.info('[ASN] 附件分享失敗', rawMessage(e)); failBar('save', plainChineseError(e, SHARE_FAILED), owner) }
    }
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
      viewer.value = { id: p.id, name: p.name, title: photoTitle(p), thumb: p.thumb, src: seen || '', msg: seen ? '' : '載入中…', n: 1, total: 1, who: '', at: '' }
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
        if (viewer.value && viewer.value.id === p.id) viewer.value.msg = openFailText(e)
      }
    }
    async function openDoc(p) {
      zoomer.reset()
      const msg = photoLogNow().find(m => m?.photos?.some(x => x.id === p.id))
      const at = msg && Number.isFinite(msg.t) ? `${whoOf(msg)}　${fmtDate(msg.t)}` : ''
      viewer.value = { id: p.id, name: p.name, title: p.name, thumb: '', src: '', doc: { html: '' }, msg: '', n: 1, total: 1, who: '', at }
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
        if (still()) viewer.value.msg = openFailText(e)
      }
    }
    const whoOf = m => (m.k === 'me' ? plain(selfNameIn(props.friend, props.me)) : plain(m.who || props.friend.nick))
    const seqNow = () => photoSeq(photoLogNow(), { who: whoOf, now: Date.now() })
    function syncNav() {
      const v = viewer.value; if (!v) return
      const seq = seqNow(), i = locate(seq, v.id)
      if (i < 0) return
      const st = navState(i, seq.length)
      v.n = st.n; v.total = st.total; v.who = seq[i].who; v.at = fmtDate(seq[i].t)
    }
    watch([() => photoLogNow(), () => photoLogNow().length], syncNav)
    watch(() => askIds.value.join(), () => { void followTail() }, { flush: 'post' })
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
      const v = viewer.value; if (!v || isSaving(v) || !(v.src || v.doc)) return
      saving[v.id] = true
      try {
        const path = await props.photoApi.save(v.id, v.name)
        if (path) { v.msg = SAVED_OK_TEXT; await afterSaved(v.id, path) } else v.msg = ''
      } catch (e) { v.msg = openFailText(e) } finally { delete saving[v.id] }
    }
    const holdViewer = focusHold()
    const overlayOpen = computed(() => !!viewer.value || !!annot.value)
    function closeViewer() {
      if (viewer.value) { viewer.value = null; zoomer.reset(); return }
      if (!annot.value) return
      annotEl.value?.cancel()
      if (annot.value) emit('viewer', true)
    }
    watch(overlayOpen, open => emit('viewer', open))
    onBeforeUnmount(() => { if (overlayOpen.value) emit('viewer', false) })
    return {
      fileEl, photoBusy, pickPhoto, camEl, openCamera, pickCamera, cameraMissed, cameraCancelled, onPaste, shotOk,
      annot, annotEl, startShot, annotDone, annotCancel, viewer, viewerHere, viewerOpen, zoom, zoomer, pvStyle, pvTall, onPvLoad, expired, revealSaved, openSaved,
      wantInline, imgsOf, filesOf, picState, picSrc, picBox, picWhy, picActs, picNote, picBig, gridCellPx, attItems, fileItems, fileHint, isSaving,
      actPhoto, openPhoto, stepViewer, swipeDown, swipeUp, swipeCancel, saveViewer, closeViewer, holdViewer, dropWhy, dropFiles,
      pendingHere, onPendAct, onPendNoPrev, onPendSize
    }
}
