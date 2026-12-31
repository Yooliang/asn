export function useComposeBack({ props, plusOpen, pickerOpen }) {
  const { onBeforeUnmount, watch } = globalThis.Vue
  let release = null
  const close = () => { plusOpen.value = false; pickerOpen.value = false }
  const drop = () => { release?.(); release = null }
  watch(() => plusOpen.value || pickerOpen.value, on => { if (on) release = props.menuHold?.(close) ?? null; else drop() })
  watch(() => [props.friend?.id, props.viewActive ?? props.active], ([id, on], [was]) => { if (id !== was || !on) close() })
  onBeforeUnmount(drop)
}
