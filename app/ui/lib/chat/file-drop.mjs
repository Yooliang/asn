import { plain } from './text.mjs'

const { reactive } = Vue

export const DROP_TEXT = Object.freeze({
  noChat: '先打開要傳給誰的對話，再把檔案拖進來。',
  busy: '還在傳前面的檔案，傳完再拖進來。',
  term: '這個視窗現在是終端畫面，不能傳檔案，請先切回對話。',
  notice: '「通知」不能回信也不能傳檔案，請先打開要傳給誰的對話，再把檔案拖進來。',
  over: name => `放開，把檔案傳給「${name}」`,
})

export const dragHasFiles = dt => {
  const types = dt?.types
  return Boolean(types) && Array.prototype.includes.call(types, 'Files')
}

export function createFileDrop({ target, resolve, onDrop }) {
  const state = reactive({ over: false, ok: true, text: '' })
  let depth = 0
  const refresh = () => { const r = resolve(); state.ok = r.ok; state.text = r.text }
  const clear = () => { depth = 0; state.over = false }
  const enter = e => {
    if (!dragHasFiles(e.dataTransfer)) return
    e.preventDefault()
    depth++
    refresh()
    state.over = true
  }
  const move = e => {
    if (!dragHasFiles(e.dataTransfer)) return
    e.preventDefault()
    refresh()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  }
  const leave = e => {
    if (!dragHasFiles(e.dataTransfer)) return
    depth = Math.max(0, depth - 1)
    if (!depth || !e.relatedTarget) clear()
  }
  const drop = e => {
    if (!dragHasFiles(e.dataTransfer)) return
    e.preventDefault()
    const files = [...(e.dataTransfer.files ?? [])]
    clear()
    if (files.length) onDrop(files)
  }
  target.addEventListener('dragenter', enter)
  target.addEventListener('dragover', move)
  target.addEventListener('dragleave', leave)
  target.addEventListener('drop', drop)
  const stop = () => {
    target.removeEventListener('dragenter', enter)
    target.removeEventListener('dragover', move)
    target.removeEventListener('dragleave', leave)
    target.removeEventListener('drop', drop)
    clear()
  }
  return { state, stop }
}

export function createPaneDrop({ target, shown, paneOf, fail }) {
  const resolve = () => {
    const f = shown()
    if (!f) return { ok: false, text: DROP_TEXT.noChat }
    const why = paneOf(f.id)?.dropWhy?.() ?? DROP_TEXT.noChat
    return why ? { ok: false, text: why } : { ok: true, text: DROP_TEXT.over(plain(f.nick)) }
  }
  const onDrop = files => {
    const r = resolve()
    if (!r.ok) { fail(r.text); return }
    paneOf(shown().id).dropFiles(files)
  }
  return createFileDrop({ target, resolve, onDrop })
}
