// 對話底部那一條接進 ChatPane（開發紀律四之二）：這裡只建一個固定函式 createBarStatus（lib/status/bar-status.mjs），
// 其他區塊（照片、跳轉、語音、遠端、等回信、夥伴操作、別台連到這台）都只用 say／bar.withdraw 說話，不自己判斷誰先誰後、顯示多久。
// 條上只有兩種內容：有訊息就畫訊息，沒有就畫額度列；一行、固定高度、沒有按鈕。
import { BAR_PRIORITY, barView, createBarStatus } from '../../status/bar-status.mjs'
import { voiceNoteTone } from '../../voice/voice-note.mjs'

/** 建底部條的訊息管理員，並接成響應式。say＝帶上「屬於這位夥伴」的 show；留記錄時往上送 bar-record 事件（由名單視窗／對話視窗／手機寫進對話尾端） */
export function usePaneBar({ props, emit }) {
  const { ref, computed, watch, onBeforeUnmount } = globalThis.Vue
  const tick = ref(0)
  const bar = createBarStatus({
    usageOn: () => props.usageBar !== false,
    record: e => emit('bar-record', { ...e, friendId: e.friendId || props.friend?.id || '' }),
  })
  const off = bar.subscribe(() => { tick.value++ })
  // 換夥伴：前一位的訊息清掉（記錄已經寫進他自己的對話，不跟著走）。這個 watch 要先於各來源的 watch 註冊
  watch(() => props.friend?.id || '', id => { bar.setFriend(id) }, { immediate: true })
  watch(() => props.usageBar, () => { bar.refresh() })
  onBeforeUnmount(() => { off(); bar.dispose() })
  const fid = () => props.friend?.id || ''
  // 屬於哪位夥伴：預設是「現在這位」；事件開頭先抓好 owner（fid()）、說話時帶 friendId 的，就算中途切到別位夥伴（手機的窗格跨夥伴重用），
  // 失敗與記錄也落在當初那一位的對話，不會落到新那位（bar.show 對別位夥伴只留記錄、不上這位的條）
  const say = o => bar.show({ ...o, friendId: o.friendId ?? fid() })
  const barMsg = computed(() => { void tick.value; return bar.current() })
  return { bar, say, barMsg, fid }
}

/**
 * 會自己變化的來源（夥伴操作進度、語音提示、等回信、別台連到這台）：看它的字串簽名，變了就說一次、沒了就撤回。
 * 簽名裡帶夥伴代號，換夥伴時即使字一樣也會重新說（換夥伴時前一位的訊息已經被清掉）。
 * visible＝這個窗格現在是不是正被人看著的那一個（電腦：分頁是目前的；手機：在對話分頁）。語音與朗讀的提示來自全域唯一的語音功能
 * （電腦的 props.voice 是整個程式共用一份，每個開著的分頁都讀得到同一句），所以只有看得到的那個窗格才說、才留記錄，不然同一句失敗會寫進每一位夥伴的對話。
 */
export function useBarSources({ bar, say, fid, opLine, voiceNote, showWaiting, visible, viewedLine }) {
  const { watch } = globalThis.Vue
  const recordedOps = new Set()   // 已經留過記錄的「夥伴＋第幾次送出」：換到別位夥伴再換回來，同一次的結果不重寫
  watch(() => (opLine.value ? [fid(), opLine.value.phase, opLine.value.text, opLine.value.record === true, opLine.value.seq ?? 0].join('\n') : ''), () => {
    const n = opLine.value
    if (!n) { bar.withdraw('op'); return }
    const tone = n.phase === 'failed' ? 'fail' : n.phase === 'done' ? 'ok' : 'working'
    let record = n.record
    if (record === true && n.seq > 0) {
      const once = fid() + '\n' + n.seq
      if (recordedOps.has(once)) record = false
      else recordedOps.add(once)
    }
    say({ key: 'op', text: n.text, tone, priority: tone === 'fail' ? BAR_PRIORITY.failure : BAR_PRIORITY.progress, seconds: 0, record })
  }, { immediate: true })
  // seen：這個窗格已經見過的語音提示。見過就不再留記錄——掛上時就已經在的、看不到時別的窗格說的、換成看得到時才輪到的，都不是在這個窗格發生的事
  let seen = voiceNote.value
  watch(() => ((visible.value ? '1' : '0') + '\n' + fid() + '\n' + voiceNote.value), () => {
    const text = voiceNote.value
    const fresh = text !== seen
    seen = text
    if (!visible.value || !text) { bar.withdraw('voice'); return }
    say({ key: 'voice', text, tone: voiceNoteTone(text), priority: BAR_PRIORITY.voice, seconds: 0, record: fresh ? undefined : false })
  }, { immediate: true })
  watch(() => (showWaiting.value ? fid() : ''), on => {
    if (on) say({ key: 'waiting', text: '✎ 已送出，等對方回信…', priority: BAR_PRIORITY.other, seconds: 0, record: false })
    else bar.withdraw('waiting')
  }, { immediate: true })
  // 別台電腦正連到這台的終端（看或打字）：不屬於哪位夥伴（沒有 friendId），每個開著的對話窗格都寫同一句；
  // 不自己消失（seconds: 0），連線結束、名單變空才撤回；不留記錄
  watch(() => (viewedLine.value ? viewedLine.value.text + '\n' + viewedLine.value.tail : ''), () => {
    const v = viewedLine.value
    if (!v) { bar.withdraw('viewed'); return }
    bar.show({ key: 'viewed', text: v.text, tail: v.tail, tone: 'danger', priority: BAR_PRIORITY.beingViewed, seconds: 0, record: false })
  }, { immediate: true })
}

/** 底部條的長相：有訊息畫訊息、沒有畫額度列；手機關掉額度列時整條不佔位 */
export function useBarLook({ props, barMsg, usageShown }) {
  const { computed } = globalThis.Vue
  return computed(() => barView({ message: barMsg.value, usageShown: usageShown.value, usageOn: props.usageBar !== false }))
}
