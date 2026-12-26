const GESTURES = Object.freeze(['click', 'touchend', 'keydown'])

export const onEachGesture = (doc, fn) => { for (const kind of GESTURES) doc.addEventListener(kind, () => fn(), { capture: true, passive: true }) }
