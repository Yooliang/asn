export const PANEL_HEIGHT = 300

export function gripOf(m) {
  return m.document.body.querySelector('.m-ops-grip')
}

export function firePointer(m, target, type, y, extra = {}) {
  const e = new m.window.Event(type, { bubbles: true, cancelable: true })
  Object.assign(e, { pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0, clientY: y, ...extra })
  target.dispatchEvent(e)
  return e
}

export async function pullDown(m, { by = 200, from = 100, target = null, height = PANEL_HEIGHT, stepMs = 200 } = {}) {
  const panel = m.document.body.querySelector('.m-ops-panel')
  Object.defineProperty(panel, 'offsetHeight', { value: height, configurable: true })
  const el = target ?? gripOf(m)
  const realNow = performance.now
  let clock = 0
  performance.now = () => clock
  try {
    firePointer(m, el, 'pointerdown', from)
    clock += stepMs
    firePointer(m, el, 'pointermove', from + by / 2)
    clock += stepMs
    firePointer(m, el, 'pointermove', from + by)
    clock += stepMs
    firePointer(m, el, 'pointerup', from + by)
  } finally { performance.now = realNow }
  await m.nextTick()
}

export const waitSettle = () => new Promise(done => setTimeout(done, 380))

export const scopeToBody = m => ({
  ...m,
  find: (sel, root = m.document.body) => m.find(sel, root),
  findAll: (sel, root = m.document.body) => m.findAll(sel, root),
  findByText: (text, sel = 'button', root = m.document.body) => m.findByText(text, sel, root),
})
