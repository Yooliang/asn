export const PASTE_IMAGE = '終端只收文字，圖片請貼到下面的輸入框。'

export function takePaste(ev) {
  const d = ev.clipboardData
  ev.preventDefault()
  ev.stopPropagation()
  const text = d?.getData('text/plain') ?? ''
  return { text, image: !text && [...(d?.items ?? [])].some(i => i.kind === 'file' && /^image\//.test(i.type)) }
}

export function createAskFocus({ host, askEl, nextTick, focusTerm }) {
  let taken = false
  return {
    shown(on) {
      if (!on) { if (taken) focusTerm(); taken = false; return }
      const el = host.value
      taken = !!el && el.contains(el.getRootNode().activeElement)
      if (taken) void nextTick(() => [...(askEl.value?.$el?.querySelectorAll?.('button') ?? [])].at(-1)?.focus())
    },
  }
}
