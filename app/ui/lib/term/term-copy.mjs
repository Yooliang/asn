// App 內終端的複製（#3113）：本機看畫面、看別台、別台打字共用這一份。
// 有選取時 Ctrl+C（以及 Ctrl+Shift+C、Ctrl+Insert）是複製，不是中斷；每幅畫面都整頁重畫、會把選取清掉，
// 所以選取中先不畫、只留最新一幅，取消選取後補畫（和往上看歷史的凍結同一個做法，term-history.mjs）。

export const COPY_FAILED = '複製沒有成功，請再試一次。'

/** onNote 寫進一格提示：成功時的空字串只清掉自己那句，不蓋掉同一格裡送字失敗等別的提示 */
export const copyNoteInto = box => m => { if (m || box.value === COPY_FAILED) box.value = m }

const waiting = new WeakMap()   // xterm → 選取中還沒畫的最新一幅

export const hasTermSelection = term => !!term?.hasSelection?.()
/** 清掉選取；xterm 會發選取改變事件，欠著的那一幅在那裡補畫 */
export const clearTermSelection = term => { if (hasTermSelection(term)) term.clearSelection?.() }

/** 畫一幅：選取中就先留著（只留最新的）並回 false */
export function drawUnlessSelecting(term, draw) {
  if (hasTermSelection(term)) { waiting.set(term, draw); return false }
  waiting.delete(term)
  draw()
  return true
}

const catchUpDraw = term => {
  const draw = waiting.get(term)
  if (!draw || hasTermSelection(term)) return
  waiting.delete(term)
  draw()
}

const isCopyKey = e => {
  if (!e.ctrlKey || e.altKey || e.metaKey) return false
  const k = String(e.key || '').toLowerCase()
  return k === 'c' || (k === 'insert' && !e.shiftKey)
}

/**
 * 接到一個 xterm 上。base：其他按鍵原本的處理（回 true＝xterm 照常處理）；
 * onNote(字)：複製失敗給畫面的白話，成功時給空字串；write：寫剪貼簿（測試可換）
 */
export function attachTermCopy(term, { base = () => true, onNote, write = s => navigator.clipboard.writeText(s) } = {}) {
  let copying = false   // 按住不放重複出來的那幾下：選取清掉之後不能變成中斷
  let lastCopied = ''
  let writing = null
  let queued = null
  const start = job => {
    writing = job
    Promise.resolve().then(() => write(job.text)).then(
      () => {
        lastCopied = job.text
        const next = queued; queued = null; writing = null
        if (job.clear && term.getSelection?.() === job.text) clearTermSelection(term)
        onNote?.('')
        if (next && next.text !== lastCopied) start(next)
        else if (next?.clear && term.getSelection?.() === next.text) clearTermSelection(term)
      },
      e => {
        const next = queued; queued = null; writing = null
        console.info('[ASN] 終端複製失敗', String(e?.message ?? e)); onNote?.(COPY_FAILED)
        if (next) start(next)
      },
    )
  }
  const copy = (text, clear = false) => {
    if (writing?.text === text) { writing.clear ||= clear; queued = null; return }
    if (queued?.text === text) { queued.clear ||= clear; return }
    if (!writing && !queued && text === lastCopied) {
      if (clear && term.getSelection?.() === text) clearTermSelection(term)
      if (clear) onNote?.('')
      return
    }
    if (writing) queued = { text, clear }
    else start({ text, clear })
  }
  term.onSelectionChange?.(() => {
    catchUpDraw(term)
    const text = hasTermSelection(term) ? term.getSelection() : ''
    if (text) copy(text); else { lastCopied = ''; queued = null }
  })
  term.attachCustomKeyEventHandler?.(e => {
    if (e.type !== 'keydown') return base(e)
    const wanted = isCopyKey(e)
    if (wanted && e.repeat && copying) { e.preventDefault(); return false }
    copying = false
    const text = wanted && hasTermSelection(term) ? term.getSelection() : ''
    if (!text) return base(e)
    e.preventDefault()
    copying = true
    void copy(text, true)
    return false
  })
}
