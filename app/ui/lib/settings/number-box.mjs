export const numberBoxValue = (raw, now, clamp) => (String(raw ?? '').trim() === '' ? now : clamp(raw, now))

export function createNumberBoxes(boxes, drafts) {
  const value = key => drafts[key] ?? boxes[key].now()
  const input = (key, ev) => { drafts[key] = ev.target.value }
  const blur = key => { delete drafts[key] }
  const change = (key, ev) => {
    const box = boxes[key], now = box.now(), n = numberBoxValue(ev.target.value, now, box.clamp)
    delete drafts[key]
    ev.target.value = now
    if (n !== now) box.save(n)
  }
  return { value, input, blur, change }
}
