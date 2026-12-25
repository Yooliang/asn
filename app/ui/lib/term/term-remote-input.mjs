// 在別台電腦上夥伴的畫面打字（0.2.10）。和「看畫面」（term-remote.mjs，只能看）分開：這裡才有打字的路。
// 打的字在 Rust 端編序號、加密、補送；畫面這邊只把 xterm 收到的按鍵交給 remoteInputApi.send。
// 多行的貼上先問一次；送不出去（太快、太多、網路不穩）就在畫面上說，不默默丟掉。
import { frameToWrite, loadXterm, xtermOptions, pasteSummary, PASTE_TEXT } from './term-view.mjs'
import { FRAME_EVENT, END_EVENT, WARN_BEFORE_MS, REMOTE_TEXT, openTerm, drawRemoteFrame, pauseOnHidden, remoteBarState, startError } from './term-remote.mjs'
import { ENTER_DELAY_MS, createLineSender, pasteLines } from './term-line.mjs'
import { createCursorView } from './term-cursor-view.mjs'
import { KEYS_TEXT, droppedGrew, createKeyChain } from './term-keys.mjs'
import { clearTermSelection, copyNoteInto } from './term-copy.mjs'
import { PASTE_IMAGE, createAskFocus, takePaste } from './term-paste.mjs'
import { AsnButton, AsnConfirm } from '../core/ui-kit.mjs'
const { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } = globalThis.Vue ?? {}

export const INPUT_LABEL = '打字'
export const INPUT_TIP = '在那台電腦上這位夥伴的終端打字（2 分鐘沒打字會自動結束）'

export const INPUT_TEXT = {
  waiting: '正在連到那台電腦……',
  soon: '1 分鐘後結束',
  back: '只看畫面',
  waitReply: '正在連到那台電腦',
  refused: reason => (reason ? `沒有開始打字：${reason}` : '沒有開始打字，字已放回輸入框'),
  sendFailed: '這段沒有送出，請再試一次。',
  ended: '打字已經結束。',
  endedHint: '要再打字，直接在下面輸入就會重新連上；只想看，請按「只看畫面」。',
  endedHintNoBox: '請先按「只看畫面」，就能繼續看；要再打字，接著按上面的「打字」。',
}

export const inputEndedView = ({ note, hasBox }) => ({ title: String(note ?? '').trim() || INPUT_TEXT.ended, hint: hasBox ? INPUT_TEXT.endedHint : INPUT_TEXT.endedHintNoBox })

export const inputXtermOptions = size => ({ ...xtermOptions(size), disableStdin: false })

export const INPUT_NOT_VERIFIED = '沒有完成本人驗證，這次沒有開始打字'

export function inputStartError(e) {
  return e?.code === 'cancel' ? INPUT_NOT_VERIFIED : startError(e)
}

/** 送字失敗的話：Rust 端回的已經是白話、也寫了這段沒有送出（例如「打太快了，這段沒有送出，請再試一次」）；空的用通用的 */
export function sendError(e) {
  const s = String(e?.message ?? e ?? '').trim()
  return s || INPUT_TEXT.sendFailed
}

export const RemoteInput = {
  components: { AsnButton, AsnConfirm },
  props: {
    api: { type: Object, required: true },
    eventHub: { type: Object, required: true },
    node: { type: String, required: true },
    name: { type: String, required: true },
    machine: { type: String, default: '' },
    active: { type: Boolean, default: true },
    snap: { type: String, default: null },
    barInline: { type: Boolean, default: true },
  },
  emits: ['back', 'status', 'unsent', 'screen', 'phase', 'refused'],
  setup(props, { emit }) {
    const host = ref(null), phase = ref(props.active ? 'starting' : 'ended'), note = ref(''), soon = ref(false), warn = ref(''), askPaste = ref(null)
    const bar = computed(() => remoteBarState({ phase: phase.value, soon: soon.value, note: note.value, warn: warn.value, main: { waiting: INPUT_TEXT.waiting } }))
    const endedView = computed(() => inputEndedView({ note: note.value, hasBox: !props.barInline }))
    watch(() => (bar.value ? bar.value.level + '|' + bar.value.text + '|' + phase.value : ''), () => { if (!props.barInline) emit('status', bar.value ? { ...bar.value } : null) }, { immediate: true })
    let id = '', term = null, offFrame = null, offEnd = null, warnTimer = 0, alive = true
    let pendingFrame = null
    let startGen = 0
    let keyQueue = [], lastDropped = 0
    const onVisible = pauseOnHidden(props, () => id)
    const cursor = createCursorView({ host, term: () => term })
    const send = (data, paste) => {
      if (!id || phase.value !== 'typing' || !data) return Promise.resolve(false)
      clearTermSelection(term)
      cursor.back()
      return props.api.send(id, data, paste).then(() => { warn.value = ''; return true }).catch(e => {
        console.info('[ASN] 別台打字沒送出', String(e?.message ?? e))
        warn.value = sendError(e)
        return false
      })
    }
    const onPaste = ev => {
      const { text, image } = takePaste(ev)
      if (image) warn.value = PASTE_IMAGE
      if (!text) return
      yieldAsk()
      if (pasteLines(text) > 1) askPaste.value = text
      else send(text, true)
    }
    // 下方輸入框送來的一整句（#1288）：打進那個視窗再按 Enter。還沒開始打字（等那台同意）就先排著，開始了才送；
    // 多行的先問一次（和貼上同一個框）。沒送出去就結束（那台拒絕、逾時）時，交還給外層放回輸入框。邏輯和看本機共用（term-line.mjs）
    const { sendLine, flush, yieldAsk, answer, takeLeft } = createLineSender({
      send, askPaste, emit, ready: () => phase.value === 'typing', ended: () => phase.value === 'ended', restart: () => { void start() },
    })
    // 按鍵列的一顆：跟打字同一條路（那台交給窗格前照樣重讀畫面）。輸入框那句排在前面時，等它的 Enter 送完再送。
    // 按鍵串成一條：前一顆送出、確認回來了才送下一顆，順序不看 IPC 誰先到（「↓」「Enter」反過來就選錯項，#1561 審查必修）；
    // 有一顆沒送出，後面排著的全部不送（不能少了「↓」還按 Enter）。結束打字時也一併作廢
    const keyChain = createKeyChain(seq => send(seq, false))
    const chainKey = seq => keyChain.push(seq)
    const flushKeys = () => { const ks = keyQueue; keyQueue = []; ks.forEach(chainKey) }
    const sendKey = seq => {
      if (!seq) return
      if (phase.value === 'typing') { void chainKey(seq); return }
      keyQueue.push(seq)
      if (phase.value === 'ended') void start()
    }
    watch(phase, p => { if (p === 'typing') reached = true })
    watch(phase, p => { if (p === 'typing') flush() })
    watch(phase, p => emit('phase', p), { immediate: true })
    watch(phase, p => { if (p === 'typing' && keyQueue.length) setTimeout(flushKeys, ENTER_DELAY_MS + 50) })
    const askEl = ref(null), askFocus = createAskFocus({ host, askEl, nextTick, focusTerm: () => term?.focus?.() })
    watch(() => !!askPaste.value, askFocus.shown)
    const pasteYes = () => { if (answer(true)) return; const t = askPaste.value; askPaste.value = null; send(t, true) }
    const pasteNo = () => { if (!answer(false)) askPaste.value = null }
    const cleanup = () => {
      clearTimeout(warnTimer)
      pendingFrame = null
      offFrame?.(); offEnd?.(); offFrame = offEnd = null
      document.removeEventListener('visibilitychange', onVisible)
      host.value?.removeEventListener('paste', onPaste, true)
      cursor.detach()
      term?.dispose?.(); term = null
    }
    let reached = false
    const finish = text => {
      cleanup(); phase.value = 'ended'; note.value = text; id = ''
      const left = takeLeft(); askPaste.value = null
      if (left) emit('unsent', left)
      if (!reached && alive) emit('refused', text)
      keyQueue = []; keyChain.cancel()
    }
    const wireTerm = () => {
      cursor.attach()
      term.onData(d => send(d, false))
      host.value?.addEventListener('paste', onPaste, true)
      document.addEventListener('visibilitychange', onVisible)
    }
    const hostShown = computed(() => phase.value === 'waiting' || phase.value === 'typing' || (props.snap !== null && phase.value === 'starting'))
    const drawFrame = f => {
      if (phase.value !== 'typing') phase.value = 'typing'
      reached = true
      drawRemoteFrame(term, f, cursor.keep)
      emit('screen', { text: String(f.text ?? ''), cols: Number(f.meta?.cols) || 0 })
      if (droppedGrew(lastDropped, f.meta?.keys_dropped)) { lastDropped = Number(f.meta.keys_dropped); warn.value = KEYS_TEXT.dropped }
    }
    const start = async () => {
      if (!props.active) return
      stop()            // 上一次若還在，先通知那台結束，不留兩條連線（#1760）
      cleanup()
      const gen = ++startGen
      const current = () => alive && gen === startGen && props.active
      id = ''           // 上一次的 id 不能留著：start 回來前收到的畫面要靠「沒有 id」先暫存（#1760）
      reached = false   // 每次重新發起都重算：這次有沒有真的進過打字，不看上一次（#1760）
      phase.value = 'starting'; note.value = ''; soon.value = false; warn.value = ''; lastDropped = 0
      try {
        const Terminal = await loadXterm()
        if (!current()) return   // xterm 載入期間已卸載或又重新發起：不訂閱，免得訂閱沒人解除（一審）
        // 有最後一幅畫面（snap）：先建 xterm、把原文寫進去，等連上那台的這段保留原本的彩色畫面（#1762）。沒有就照舊，連上了才建
        if (props.snap !== null) {
          await nextTick()
          const t0 = await openTerm(Terminal, inputXtermOptions({ cols: 120, rows: 40 }), host, nextTick, current, copyNoteInto(warn))
          if (!current()) { t0?.dispose?.(); return }   // 建好時這一次已作廢：不要蓋掉新一次的 term（#1760 一審）
          term = t0
          if (!term) { finish(REMOTE_TEXT.failed); return }
          wireTerm()
          term.write(frameToWrite({ text: props.snap }))
        }
        // 事件走事件中心（#2038）：訂閱同步回傳取消函式，立刻存起來，cleanup 隨時能取消（作廢的由橋的世代號擋）。
        // 底層監聽註冊完（ready）之前不能發起，不然發起後馬上到的第一幅會掉
        offFrame = props.eventHub.subscribe(FRAME_EVENT, f => {
          if (!f) return
          if (!id) { pendingFrame = f; return }   // start 還沒回來、不知道這次的 id：先留著，回來後比對 id 再補畫
          if (f.id !== id) return
          if (!term) { pendingFrame = f; return }
          drawFrame(f)
        })
        offEnd = props.eventHub.subscribe(END_EVENT, e => { if (e?.id === id) finish(e.text || '') })
        // 註冊失敗會丟錯，接到下面的 catch → inputStartError；等的期間已經卸載／換了一次就不管結果（不印、不 finish 已卸載的元件）
        try { await props.eventHub.readyFor([FRAME_EVENT, END_EVENT]) } catch (e) { if (!current()) return; throw e }
        if (!current()) return
        // 手機的 start 先等本人確認（生物辨識）：確認回來時這個畫面已經收掉就不送（電腦版不看第四個參數）
        const r = await props.api.start(props.node, props.name, props.machine, { wanted: current })
        // 這次已經開始了才作廢：要結束，不然那台會一直送到到期
        if (!current()) { stopId(r?.id); return }
        id = r.id
        phase.value = 'waiting'
        if (!term) {
          term = await openTerm(Terminal, inputXtermOptions({ cols: 120, rows: 40 }), host, nextTick, current, copyNoteInto(warn))
          if (!term) { stopId(r.id); if (current()) finish(REMOTE_TEXT.failed); return }   // 用這一次的 r.id：共用的 id 可能已是新一次的（#1760）
          wireTerm()
        }
        // 建好前（或 start 回來前）收到的那一幅，現在補畫；不是這一次的就丟掉
        if (pendingFrame) { const f = pendingFrame; pendingFrame = null; if (f.id === id) drawFrame(f) }
        const left = Number(r.expires_s) * 1000 - Date.now() - WARN_BEFORE_MS
        warnTimer = setTimeout(() => { soon.value = true }, Math.max(0, left))
      } catch (e) {
        console.info('[ASN] 別台打字沒有開始', String(e?.message ?? e))
        if (alive && !current()) return   // 已作廢的那一次出錯，不去動新的一次
        finish(inputStartError(e))
      }
    }
    // 通知那台結束；送不到只寫 log（那台到期也會自己停），不打擾畫面
    const stopId = x => { if (x) void props.api.stop(x).catch(e => console.info('[ASN] 別台打字結束沒送到', x, String(e?.message ?? e))) }
    const stop = () => stopId(id)
    const back = () => { stop(); cleanup(); emit('back') }
    onMounted(() => { if (props.active) void start() })
    // active 變化（#1760）：false→true 啟動；true→false 照結束的流程收掉（字放回輸入框、不再收畫面、通知那台結束）
    watch(() => props.active, a => {
      if (a) { if (phase.value === 'ended') void start(); return }
      startGen++   // 還在發起中的那一次作廢
      if (phase.value === 'ended') return
      stop(); finish('')
    })
    onBeforeUnmount(() => { alive = false; stop(); cleanup(); const left = takeLeft(); if (left) emit('unsent', left); if (!props.barInline) emit('status', null) })
    return { askEl, host, hostShown, phase, note, endedView, soon, warn, askPaste, again: start, stop, back, sendLine, sendKey, pasteYes, pasteNo, pasteLines, pasteSummary, PASTE_TEXT, TEXT: INPUT_TEXT }
  },
  template: `
<div class="term-view term-remote term-remote-input" :class="{ 'term-desk': !barInline }">
  <p class="term-view-ask" role="status" v-if="barInline && (phase === 'starting' || phase === 'waiting')">{{ TEXT.waiting }}</p>
  <p class="term-view-lost" role="status" v-if="barInline && soon && phase !== 'ended'">{{ TEXT.soon }}</p>
  <p class="term-view-lost" role="alert" v-if="barInline && warn">{{ warn }}</p>
  <asn-confirm ref="askEl" v-if="askPaste" :text="pasteSummary(askPaste, name)" :yes="PASTE_TEXT.yes" :no="PASTE_TEXT.no" @yes="pasteYes" @no="pasteNo"></asn-confirm>
  <div class="term-wait-cover" role="status" v-if="snap !== null && (phase === 'starting' || phase === 'waiting')"><p class="term-wait-note">{{ TEXT.waitReply }}</p></div>
  <div class="term-view-screen" ref="host" aria-label="別台電腦上的畫面（可以打字）" v-show="hostShown"></div>
  <p class="term-view-lost" role="status" v-if="phase === 'ended'">{{ endedView.title }}　{{ endedView.hint }}<asn-button @click="back">{{ TEXT.back }}</asn-button></p>
</div>`,
}
