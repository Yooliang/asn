import { notify, withdraw } from './notify.mjs'

export function bindBanner(watch, key, read, { onAction, onClose } = {}) {
  let shown = false
  let closed = false
  let last = ''
  const close = () => {
    closed = true
    if (onClose) onClose()
  }
  const run = () => {
    const s = read()
    if (s.on !== true) {
      if (shown) withdraw(key)
      shown = false
      closed = false
      last = ''
      return
    }
    if (closed) return
    const sig = JSON.stringify([s.slots ?? {}, s.busy === true])
    if (shown && sig === last) return
    notify(key, s.slots ?? {}, { onAction, onClose: close, busy: s.busy === true, quiet: shown })
    shown = true
    last = sig
  }
  return watch(() => JSON.stringify(read()), run, { immediate: true })
}
