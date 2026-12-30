// 看別台電腦上夥伴的畫面（#597 別台看畫面）。**只能看：** 這裡沒有任何打字、貼上、按鍵的路，
// xterm 也關掉輸入（disableStdin）。畫面內容在 Rust 端解密、擋重放、再過濾過才送來；xterm 只寫入，不解析連結。
// 按下去就直接開始（11-08 起不再確認本人），之後在背景回報狀態。
import { frameToWrite, loadXterm, xtermOptions } from './term-view.mjs'
import { installWideChars } from './term-width.mjs'
import { GRACE_ENDED_TEXT } from './term-grace.mjs'
import { HUB_NOT_READY_CODE } from '../core/rust-bridge.mjs'
import { attachTermCopy, copyNoteInto, drawUnlessSelecting } from './term-copy.mjs'
import { createCursorView } from './term-cursor-view.mjs'
import { openAtTextScale } from './term-text-scale.mjs'
import { AsnButton } from '../core/ui-kit.mjs'
const { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } = globalThis.Vue ?? {}

export function useScreenGrant({ api, shown, friendId }) {
  const { watch, onMounted, onBeforeUnmount } = globalThis.Vue
  const revoke = () => {
    const a = api()
    if (typeof a?.revoke !== 'function') return
    void Promise.resolve(a.revoke()).catch(e => console.info('[ASN] 撤銷終端授權沒送到', String(e?.message ?? e)))
  }
  const onHidden = () => { if (document.visibilityState === 'hidden') revoke() }
  watch(shown, on => { if (!on) revoke() })
  watch(friendId, () => revoke())
  onMounted(() => document.addEventListener('visibilitychange', onHidden))
  onBeforeUnmount(() => { document.removeEventListener('visibilitychange', onHidden); revoke() })
}

// 第 2 格的字和本機終端一樣（#1029 前是「看畫面」）
export const REMOTE_LABEL = '終端'
export const REMOTE_TIP = '看這位夥伴在那台電腦上的終端（再按一次回到訊息）'
export const FRAME_EVENT = 'term-view-remote-frame'
export const END_EVENT = 'term-view-remote-end'
/** 到期前多久提醒（毫秒） */
export const WARN_BEFORE_MS = 60_000

export const REMOTE_TEXT = {
  waiting: '等那台電腦回應……',
  soon: '1 分鐘後結束',
  again: '再看一次',
  failed: '沒有開始。',
}

// 等待與結束的說明直接寫在終端那一格裡（#1699）：狀態列在視窗最下面，只看中間那一格會是一片黑，不知道在等什麼、要做什麼
export const REMOTE_STATE_TEXT = {
  // 看畫面不需要對方按「允許」（要按允許的是打字，字在 term-remote-input.mjs），這裡不能寫成在等同意
  pendingTitle: '正在連到那台……',
  pendingHint: '連上後畫面就會出來。',
  endedHint: '要再看，請按「再看一次」。',
  restartHint: '要再看，請把上面的「終端」關掉再打開。',   // 電腦版離開太久而結束：沒有另外的鈕，用「終端」切換（關掉再打開就重新看）
}

/**
 * 終端那一格要寫什麼：發起到收到第一幅之間寫「正在連到那台」；結束寫結束的原因（被拒絕、到期等，用 Rust 回的白話）與下一步；
 * 正在看（有畫面了）不寫。回 { title, hint } 或 null
 */
export function remoteStateView({ phase, note, restartInBar = false } = {}) {
  if (phase === 'starting' || phase === 'waiting') return { title: REMOTE_STATE_TEXT.pendingTitle, hint: REMOTE_STATE_TEXT.pendingHint }
  if (phase === 'ended') return { title: String(note ?? '').trim() || REMOTE_TEXT.failed, hint: restartInBar ? REMOTE_STATE_TEXT.restartHint : REMOTE_STATE_TEXT.endedHint }
  return null
}

/**
 * 電腦版把狀態放在視窗最下面的狀態列（手機照舊在終端上方一條）：這裡算出狀態列要顯示的 { text, level }，沒有就回 null。
 * level：ask（等對方回應）、warn（快到期、結束）、danger（打字送不出去，要醒目）。
 * 優先順序：結束的說明 > 送不出去 > 目前狀態；快到期的提醒接在目前狀態後面。
 * 正在看、正在打字（畫面已經出來了）都不佔狀態列：看的是哪台哪位寫在輸入框的提示字（#1865），自己正在打字本人知道（#2762）；
 * 這兩種狀態只剩快到期的提醒會出現。
 * 固定尾巴：等待中快到期時，「・1 分鐘後結束」是不截的尾巴（一行放不下時只截前面，見 bar-status.mjs 的 barTextParts）；其他狀態沒有固定段，不帶 tail 欄位。
 */
export function remoteBarState({ phase, soon, note, warn, main }) {
  if (phase === 'ended') return note ? { text: note, level: 'warn' } : null
  if (warn) return { text: warn, level: 'danger' }
  if (phase !== 'starting' && phase !== 'waiting') return soon ? { text: REMOTE_TEXT.soon, level: 'warn' } : null
  if (!soon) return { text: main.waiting, level: 'ask' }
  return { text: `${main.waiting}・${REMOTE_TEXT.soon}`, level: 'warn', tail: `・${REMOTE_TEXT.soon}` }
}

/** 這位夥伴能不能從這台看：電腦版、別台電腦的、不是離線、那台在本人帳號底下而且這台能發起（avail＝電腦端回的 true／false／null） */
export function remoteEntry({ api, friend, selfNode, avail }) {
  return Boolean(api) && Boolean(friend?.node) && friend.node !== selfNode && friend?.status !== 'offline' && avail === true
}

/** 問電腦端這台能不能看那台：true／false；問不到回 null（原因只進 console） */
export async function askRemoteWhy(api, node) {
  const avail = await askRemote(api, node)
  return { avail, why: avail === false ? await api.blockedWhy?.(node) ?? '' : '' }
}
export async function askRemote(api, node) {
  if (!api || typeof api.available !== 'function' || !node) return null
  try {
    const r = await api.available(node)
    return typeof r === 'boolean' ? r : null
  } catch (e) {
    console.info('[ASN] 查不到這台能不能看那台的畫面', String(e?.message ?? e))
    return null
  }
}

export const drawRemoteFrame = (term, f, done) => drawUnlessSelecting(term, () => {
  const c = Number(f.meta?.cols), r = Number(f.meta?.rows)
  if (Number.isInteger(c) && Number.isInteger(r) && c > 0 && r > 0 && (term.cols !== c || term.rows !== r)) term.resize?.(c, r)
  term.write(frameToWrite(f), done)
})

export const remoteXtermOptions = size => ({ ...xtermOptions(size), disableStdin: true })

export async function openTerm(Terminal, options, hostRef, tick, alive, onNote) {
  for (let i = 0; i < 3; i++) {
    if (!alive()) return null
    const el = hostRef.value
    if (el && el.isConnected !== false) {
      const term = new Terminal(options)
      installWideChars(term)
      term.attachCustomWheelEventHandler(() => false)
      attachTermCopy(term, { onNote })
      openAtTextScale(term, el)
      return term
    }
    await tick()
  }
  return null
}

/**
 * 視窗藏起來／回來時通知那一台暫停／繼續送畫面（看終端的 RemoteView 與打字的 RemoteInput 共用）：
 * 回一個 visibilitychange 的處理函式；getId() 到事件發生時才取目前這一格的連線編號，還沒連上（空字串）就什麼都不做。
 */
export const pauseOnHidden = (props, getId) => () => {
  const id = getId()
  if (id) void props.api.pause(id, document.visibilityState === 'hidden').catch(() => {})
}

/** 錯誤訊息給本人看的部分：Rust 端回的已經是白話；空的就用通用的 */
export function startError(e) {
  // 事件中心沒準備好（readyFor 丟的）：原文只有事件名和英文狀態，呼叫端已寫進 log；畫面用白話
  if (e?.code === HUB_NOT_READY_CODE) return REMOTE_TEXT.failed
  const s = String(e?.message ?? e ?? '').trim()
  return s || REMOTE_TEXT.failed
}

export const RemoteView = {
  components: { AsnButton },
  props: {
    api: { type: Object, required: true },
    node: { type: String, required: true },
    name: { type: String, required: true },
    machine: { type: String, default: '' },
    active: { type: Boolean, default: true },
    barInline: { type: Boolean, default: true },
    eventHub: { type: Object, required: true },
    endedNote: { type: String, default: '' },
  },
  emits: ['cancel', 'status', 'started', 'ended', 'screen'],
  setup(props, { emit }) {
    const host = ref(null), phase = ref(props.endedNote ? 'ended' : 'starting'), note = ref(props.endedNote), soon = ref(false), copyWarn = ref('')
    const expired = ref(Boolean(props.endedNote))
    const stateView = computed(() => remoteStateView({ phase: phase.value, note: note.value, restartInBar: !props.barInline && expired.value }))
    const bar = computed(() => remoteBarState({ phase: phase.value, soon: soon.value, note: note.value, warn: copyWarn.value, main: { waiting: REMOTE_TEXT.waiting } }))
    watch(() => (bar.value ? bar.value.level + '|' + bar.value.text + '|' + expired.value : ''), () => { if (!props.barInline) emit('status', bar.value ? { ...bar.value, restartable: expired.value } : null) }, { immediate: true })
    let id = '', term = null, offFrame = null, offEnd = null, warnTimer = 0, alive = true
    const cursor = createCursorView({ host, term: () => term })
    let gen = 0
    const onVisible = pauseOnHidden(props, () => id)
    const cleanup = () => {
      clearTimeout(warnTimer)
      offFrame?.(); offEnd?.(); offFrame = offEnd = null
      document.removeEventListener('visibilitychange', onVisible)
      cursor.detach()
      term?.dispose?.(); term = null
      emit('ended')
    }
    const finish = text => { cleanup(); phase.value = 'ended'; note.value = text; id = '' }
    const start = async () => {
      const my = ++gen
      const wanted = () => alive && my === gen
      cleanup()
      phase.value = 'starting'; note.value = ''; soon.value = false; copyWarn.value = ''; expired.value = false
      try {
        const Terminal = await loadXterm()
        if (!wanted()) return
        // lib/core/tauri.mjs 的 listen 交給回呼的已經是內容本身（不是 { payload }）。#1029 第一版前這裡讀 ev.payload，每一幅都被丟掉，畫面一直停在「等」
        // 事件走事件中心（#2038）：訂閱同步回傳取消函式，立刻存進 offFrame／offEnd，cleanup 隨時能取消（作廢的由橋的世代號擋）。
        // 底層監聽註冊完（ready）之前不能發起，不然發起後馬上到的第一幅會掉
        offFrame = props.eventHub.subscribe(FRAME_EVENT, f => {
          if (!f || f.id !== id || !term) return
          if (phase.value !== 'watching') phase.value = 'watching'
          drawRemoteFrame(term, f, cursor.keep)
          emit('screen', { text: String(f.text ?? ''), cols: Number(f.meta?.cols) || 0 })
        })
        offEnd = props.eventHub.subscribe(END_EVENT, e => { if (e?.id === id) finish(e.text || '') })
        await props.eventHub.readyFor([FRAME_EVENT, END_EVENT])
        if (!wanted()) return
        const r = await props.api.start(props.node, props.name, props.machine, { wanted })
        if (!wanted()) { if (r?.id) void props.api.stop(r.id).catch(() => {}); return }
        id = r.id
        phase.value = 'waiting'
        emit('started', { ...r, machine: props.machine || props.node })
        term = await openTerm(Terminal, remoteXtermOptions({ cols: 120, rows: 40 }), host, nextTick, () => alive, copyNoteInto(copyWarn))
        if (!term) { stop(); if (alive) finish(REMOTE_TEXT.failed); return }
        document.addEventListener('visibilitychange', onVisible)
        cursor.attach()
        const left = Number(r.expires_s) * 1000 - Date.now() - WARN_BEFORE_MS
        warnTimer = setTimeout(() => { soon.value = true }, Math.max(0, left))
      } catch (e) {
        if (!wanted()) return   // 已經作廢的那一次：不管結果是什麼都不動畫面
        if (e?.code === 'cancel') console.info('[ASN] 看別台畫面沒有完成本人驗證')
        if (e?.code === 'cancel') { cleanup(); emit('cancel'); return }   // 什麼都沒送，也不留錯誤
        console.info('[ASN] 看別台畫面沒有開始', String(e?.message ?? e))
        finish(startError(e))
      }
    }
    const stop = () => { if (id) void props.api.stop(id).catch(() => {}) }
    // 電腦版離開分頁超過寬限：現在就結束（對方的紅條收掉）。發起到一半的也作廢，等它回來時會自己結束
    const expire = () => {
      if (phase.value === 'ended') return
      gen++; stop(); finish(GRACE_ENDED_TEXT); expired.value = true
    }
    const refit = () => { if (term) { term.refresh?.(0, Math.max(0, (term.rows || 1) - 1)); cursor.keep() } }
    onMounted(() => { if (props.active && !props.endedNote) void start() })
    onBeforeUnmount(() => { alive = false; gen++; stop(); cleanup(); if (!props.barInline) emit('status', null) })
    return { host, phase, note, soon, stateView, again: start, expire, refit, expired, copyWarn, TEXT: REMOTE_TEXT }
  },
  template: `
<div class="term-view term-remote" :class="{ 'term-desk': !barInline }">
  <p class="term-view-ask" role="status" v-if="barInline && (phase === 'starting' || phase === 'waiting')">{{ TEXT.waiting }}</p>
  <p class="term-view-lost" role="status" v-if="barInline && soon && phase !== 'ended'">{{ TEXT.soon }}</p>
  <p class="term-view-lost" role="alert" v-if="barInline && copyWarn">{{ copyWarn }}</p>
  <div class="term-view-screen" ref="host" aria-label="別台電腦上的畫面" v-show="phase === 'waiting' || phase === 'watching'"></div>
  <div class="term-remote-state" role="status" v-if="stateView && phase !== 'ended'"><p class="term-remote-state-t">{{ stateView.title }}</p><p class="term-remote-state-h">{{ stateView.hint }}</p></div>
  <p class="term-view-lost" role="status" v-if="phase === 'ended'">{{ stateView.title }}　{{ stateView.hint }}<asn-button v-if="barInline || !expired" @click="again">{{ TEXT.again }}</asn-button></p>
</div>`,
}
