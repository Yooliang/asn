// 目錄頁：上面一條控制列（版面、外觀），左邊是情境（狀態）清單，右邊舞台只放一個畫面（同一頁，版面只改寬度）。
// 版面、外觀、選到的情境都記在網址上，重整或傳連結看到同一個。
import { SCREENS, SKINS, VIEWS } from './screens.js'

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

// 同一組小標題底下可以有好幾個畫面（例如「開新夥伴」含填設定與開起來之後的畫面）
const scenes = [...new Set(SCREENS.map(s => s.title))].map(title => ({
  title,
  rows: SCREENS.filter(s => s.title === title).flatMap(s => s.states).map(state => ({ key: `${title}／${state.title}`, name: state.title, state })),
}))
const allRows = scenes.flatMap(s => s.rows)

const asked = new URLSearchParams(location.search)
let skin = SKINS.find(s => s.key === asked.get('skin'))?.key ?? SKINS[0].key
let view = VIEWS.find(v => v.key === asked.get('device'))?.key ?? VIEWS[0].key
let current = allRows.find(r => r.key === asked.get('at')) ?? allRows[0]

const urlOf = state => `${state.url}?skin=${skin}`
const remember = () => history.replaceState(null, '', `?${new URLSearchParams({ skin, device: view, at: current.key })}`)

const tell = message => document.querySelector('.stage iframe')?.contentWindow?.postMessage(message, location.origin)

const show = () => {
  // 換狀態是換掉整個框（不是改 src）：不會在瀏覽器的上一頁紀錄裡堆東西
  const frame = el('div', { className: 'frame' }, el('iframe', { src: urlOf(current.state), onload: () => tell({ type: 'preview-skin', skin }) }))
  document.querySelector('.stage').replaceChildren(frame)
}

const fit = () => {
  const { label, width } = VIEWS.find(v => v.key === view)
  const open = document.querySelector('.open')
  open.hidden = false
  open.href = urlOf(current.state)
  const stage = document.querySelector('.stage')
  stage.dataset.device = view
  const frame = stage.querySelector('.frame')
  frame.style.width = width ? `${width + 2}px` : ''
  frame.querySelector('iframe').title = `${label}：${current.key}`
}

const segment = (key, label, pressed, onClick) => {
  const b = el('button', { type: 'button', textContent: label, onclick: onClick })
  b.dataset.key = key
  b.setAttribute('aria-pressed', String(pressed))
  return b
}

const row = r => {
  const b = el('button', { type: 'button', onclick: () => { current = r; remember(); show(); draw() } }, r.name)
  // 這一格是靠假資料與固定步驟湊出來的，不是真機拍得到的樣子：名稱後面標「示意」
  if (r.state.sketch) b.append(el('span', { className: 'tag', textContent: '示意', title: '用假資料與固定步驟湊出來的畫面，不是真機實拍' }))
  b.dataset.key = r.key
  if (r === current) b.setAttribute('aria-current', 'true')
  return b
}

const draw = () => {
  document.querySelector('.devices').replaceChildren(...VIEWS.map(v => segment(v.key, v.label, v.key === view, () => { view = v.key; remember(); draw(); tell({ type: 'preview-resize' }) })))
  document.querySelector('.skins').replaceChildren(...SKINS.map(s => segment(s.key, s.label, s.key === skin, () => { skin = s.key; remember(); draw(); tell({ type: 'preview-skin', skin }) })))
  const menu = document.querySelector('.menu')
  const keep = menu.scrollTop
  menu.replaceChildren(...scenes.map(s => el('div', { className: 'scene' }, el('h3', { textContent: s.title }), ...s.rows.map(row))))
  menu.scrollTop = keep
  fit()
}
show()
draw()
