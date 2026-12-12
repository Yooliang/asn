// 對話區的語音功能接線（念出訊息＋語音輸入）。對話視窗與名單視窗（整合模式）各建一份，傳給 ChatPane 的 voice 屬性。
// 全部靠注入：invoke／listen（Tauri）、createMic、createAudio、reactive（Vue），所以可以用假的測。
// 金鑰與網路都在 Rust 端：這裡只送「要念的文字」、拿「base64 音檔」；語音輸入的聲音只交給本機的辨識引擎。
import { TtsPlayer } from './tts-player.mjs'
import { VoiceInput } from './voice-input.mjs'
import { setNote } from './voice-note.mjs'
import { createCallSession, isCallActive } from '../call/call-session.mjs'
import { makeVoiceApi } from '../core/tauri.mjs'
import { plainMessage, isSttMissing } from '../notice/plain-errors.mjs'
import { sttProgressText } from '../core/progress-events.mjs'
import { subscribeTo } from '../core/subscribers.mjs'

export function createVoiceUi({ invoke, hub = null, createMic, createAudio, reactive = x => x, log = () => {} }) {
  const api = makeVoiceApi(invoke)   // 後端呼叫一律走 tauri.mjs 的具名出口；invoke 仍可注入（測試用）
  const state = reactive({
    tts: { key: '', phase: 'idle', error: '' },
    mic: { phase: 'idle' },
    note: '',                 // 輸入框旁的提示（聆聽中、辨識中、錯誤…）
    noteFail: false,          // 上面那一句算不算失敗（由 setNote 一起換）
    install: { needed: false, busy: false, text: '' },   // 語音輸入還沒下載辨識引擎／模型時的提示
  })

  const ttsListeners = new Set()   // 通話模式要知道念完了沒
  const player = new TtsPlayer({
    fetchAudio: text => api.ttsSpeak(text),
    createAudio,
    onChange: p => { state.tts.key = p.key; state.tts.phase = p.phase; state.tts.error = p.error; for (const f of [...ttsListeners]) f(p) },
  })

  const input = new VoiceInput({
    mic: createMic(),
    transcribe: async wav => {
      try { return await api.sttTranscribe(wav) }
      catch (e) { if (isSttMissing(e)) { sttReady = false; state.install.needed = true }; throw e }
    },
    onCancelRecognize: () => { void Promise.resolve().then(() => api.sttCancel()).catch(() => { /* 取消辨識失敗不影響畫面（結果本來就丟棄）；出口已把失敗寫進 log */ }) },   // 請 Rust 端結束正在跑的辨識程式
    onState: s => { state.mic.phase = s },
    onNote: (t, fail) => setNote(state, t, fail),
    log,
  })

  let sttReady = false     // 確認過辨識已下載就記住，之後的點擊不必再問 stt_status
  let checkGen = 0, checking = false   // 開始前的 stt_status 檢查（可被再按一下取消）
  let pendingText = null   // 目前這次錄音辨識完要交給誰（多個面板共用時，交給「按開始」的那個面板）
  input.onText = t => pendingText?.(t)

  let unsubProgress = null   // 只訂一次；dispose 時退訂
  async function trackProgress() {
    if (!hub) return
    if (!unsubProgress) unsubProgress = hub.subscribe('asn:stt-progress', p => { state.install.text = sttProgressText(p) })
    await hub.ready?.()   // 向 Rust 註冊完成才開始下載，早到的進度不會漏
  }

  return {
    state,
    player,
    /** 念出（或停止）一則訊息 */
    speak: (key, text) => player.toggle(key, text),
    /** 自動念（排隊） */
    speakAuto: (key, text) => player.enqueue(key, text),
    stopSpeaking: () => player.stop(),

    /** 麥克風按鈕：第一次用要先下載；之後點一下開始、再點一下結束；準備中或辨識中再點一下＝取消。
     *  辨識完的文字交給 onText（填進輸入框，不送出）。狀態只看 VoiceInput 本身，錄音中的點擊不會再等任何東西。 */
    async toggleMic(onText) {
      if (isCallActive()) { setNote(state, '通話中，不能同時用語音輸入。', true); return undefined }
      if (input.state !== 'idle') return input.toggle()
      if (checking) { checkGen++; checking = false; state.mic.phase = 'idle'; setNote(state, ''); return undefined }   // 還在檢查時又點＝取消
      if (!sttReady) {
        const g = ++checkGen
        checking = true; state.mic.phase = 'starting'; setNote(state, '準備中…再按一下取消')
        let st, timer
        try {
          const late = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('語音功能沒有回應，請再試一次。')), 5000); timer?.unref?.() })
          st = await Promise.race([Promise.resolve().then(() => api.sttStatus()), late])
        } catch (e) { if (g === checkGen) { checking = false; state.mic.phase = 'idle'; setNote(state, plainMessage(e), true) }; return undefined }
        finally { clearTimeout(timer) }
        if (g !== checkGen) return undefined   // 等的時候被取消了
        checking = false
        if (!st.ready) { state.mic.phase = 'idle'; state.install.needed = true; setNote(state, ''); return undefined }
        sttReady = true
      }
      state.install.needed = false
      pendingText = onText
      return input.toggle()
    },
    /** 偽通話（#99）：建一個通話（每個對話面板一個）；send 是寄出的路徑（對話區的 send 事件）。同時只能有一個通話在進行 */
    newCall: ({ send, hints }) => createCallSession({
      hints,
      mic: createMic(),
      player,
      send,
      reactive,
      log,
      onTts: subscribeTo(ttsListeners),
      sttStatus: async () => {
        const st = await api.sttStatus()
        if (!st?.ready) state.install.needed = true   // 還沒下載辨識：顯示對話區上方現成的下載提示
        else sttReady = true
        return st
      },
      transcribe: async (wav, names) => {
        try { return await api.sttTranscribe(wav, names) }   // 沒有名字就照舊不帶
        catch (e) { if (isSttMissing(e)) { sttReady = false; state.install.needed = true }; throw e }
      },
      canStart: () => (input.state !== 'idle' || checking ? '語音輸入進行中，請先結束再通話。' : ''),
    }),
    /** 取消（Esc 或再按一下）：準備中／錄音中／辨識中都放棄，結果丟棄 */
    async cancelMic() {
      checkGen++; checking = false
      await input.cancel()
      state.mic.phase = 'idle'
    },
    cancelMicFor(onText, note = '') {
      if (state.mic.phase === 'idle' || pendingText !== onText) return undefined
      const done = this.cancelMic()
      if (note) setNote(state, note)
      return done
    },
    /** 按下「下載」：抓辨識引擎與目前選的模型（只下載一次） */
    async installStt() {
      if (state.install.busy) return
      state.install.busy = true; state.install.text = '準備下載…'
      await trackProgress()
      try { await api.sttInstall(); state.install.needed = false; setNote(state, '語音輸入準備好了，按麥克風開始說話。') }
      catch (e) { setNote(state, plainMessage(e), true) }
      finally { state.install.busy = false; state.install.text = '' }
    },
    dismissInstall: () => { state.install.needed = false },
    /** 視窗關閉時退訂進度事件 */
    dispose() { unsubProgress?.(); unsubProgress = null },
  }
}
