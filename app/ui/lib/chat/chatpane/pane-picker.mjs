const { onBeforeUnmount, watch } = Vue

export function closePickerOutside(pickerOpen, field) {
  const shut = () => { pickerOpen.value = false }
  const onPress = e => { if (!field()?.closest('.compose-main')?.contains(e.target)) shut() }
  const onKey = e => { if (e.key === 'Escape') shut() }
  const off = () => { document.removeEventListener('pointerdown', onPress, true); window.removeEventListener('keydown', onKey) }
  watch(pickerOpen, on => {
    off()
    if (!on) return
    document.addEventListener('pointerdown', onPress, true)
    window.addEventListener('keydown', onKey)
  })
  onBeforeUnmount(off)
}
