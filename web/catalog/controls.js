export const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

export const segment = (key, label, pressed, onClick) => {
  const b = el('button', { type: 'button', textContent: label, onclick: onClick })
  b.dataset.key = key
  b.setAttribute('aria-pressed', String(pressed))
  return b
}
