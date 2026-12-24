export function useComposeBack({ props, plusOpen, pickerOpen, composeEl }) {
  const { onBeforeUnmount, watch } = globalThis.Vue
  let release = null
  const close = () => { plusOpen.value = false; pickerOpen.value = false }
  const pressOut = e => { if (!composeEl.value?.closest('.compose-main')?.contains(e.target)) pickerOpen.value = false }
  function drop() {
    document.removeEventListener('pointerdown', pressOut, true)
    release?.()
    release = null
  }
  watch(() => typeof props.menuHold === 'function' && (plusOpen.value || pickerOpen.value), on => {
    if (!on) { drop(); return }
    document.addEventListener('pointerdown', pressOut, true)
    release = props.menuHold(close) ?? null
  })
  watch(() => [props.friend?.id, props.viewActive ?? props.active], ([id, on], [was]) => { if (props.menuHold && (id !== was || !on)) close() })
  onBeforeUnmount(drop)
}
