// 目錄頁：上面一條控制列（版面、外觀），左邊是情境（狀態）清單，右邊舞台只放一個畫面（電腦版滿版或手機版 390px）。
// 版面、外觀、選到的情境都記在網址上，重整或傳連結看到同一個。
import { SCREENS, SKINS } from './screens.js'

const DEVICES = [{ key: 'desk', label: '電腦版' }, { key: 'phone', label: '手機版 390px' }]

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

// 一個狀態在清單裡可以掛在好幾格底下（例如手機一頁做完、電腦分兩步）
const titlesOf = state => [state.title, ...(state.also ?? [])]

// 同名的手機、電腦畫面合成一組；每一格＝兩邊狀態名稱的聯集
const scenes = [...new Set(SCREENS.map(s => s.title))].map(title => {
  // 同一組小標題底下可以有好幾個畫面（例如「開新夥伴」含填設定與開起來之後的畫面）
  const mine = DEVICES.map(d => SCREENS.filter(s => s.title === title && s.device === d.key).flatMap(s => s.states))
  const names = [...new Set(mine.flatMap(states => states.flatMap(titlesOf)))]
  const rows = names.map(name => {
    const states = Object.fromEntries(DEVICES.map((d, i) => [d.key, mine[i].find(x => titlesOf(x).includes(name))]))
    return { key: `${title}／${name}`, name, states }
  })
  return { title, rows }
})
const allRows = scenes.flatMap(s => s.rows)

const asked = new URLSearchParams(location.search)
let skin = SKINS.find(s => s.key === asked.get('skin'))?.key ?? SKINS[0].key
let device = DEVICES.find(d => d.key === asked.get('device'))?.key ?? DEVICES[0].key
let current = allRows.find(r => r.key === asked.get('at')) ?? allRows[0]

const urlOf = state => `${state.url}?skin=${skin}`
const remember = () => history.replaceState(null, '', `?${new URLSearchParams({ skin, device, at: current.key })}`)

const picture = () => {
  const label = DEVICES.find(d => d.key === device).label.replace(/ .*/, '')
  const state = current.states[device]
  const open = document.querySelector('.open')
  open.hidden = !state
  if (!state) return el('div', { className: 'none', textContent: `沒有${label}畫面` })
  open.href = urlOf(state)
  // 換狀態是換掉整個框（不是改 src）：不會在瀏覽器的上一頁紀錄裡堆東西
  return el('div', { className: 'frame' }, el('iframe', { title: `${label}：${current.key}`, src: urlOf(state) }))
}

const segment = (key, label, pressed, onClick) => {
  const b = el('button', { type: 'button', textContent: label, onclick: onClick })
  b.dataset.key = key
  b.setAttribute('aria-pressed', String(pressed))
  return b
}

const row = r => {
  const b = el('button', { type: 'button', onclick: () => { current = r; remember(); draw() } }, r.name)
  // 這一格是靠假資料與固定步驟湊出來的，不是真機拍得到的樣子：名稱後面標「示意」
  if (r.states[device]?.sketch) b.append(el('span', { className: 'tag', textContent: '示意', title: '用假資料與固定步驟湊出來的畫面，不是真機實拍' }))
  b.dataset.key = r.key
  b.classList.toggle('gone', !r.states[device])
  if (r === current) b.setAttribute('aria-current', 'true')
  return b
}

const draw = () => {
  document.querySelector('.devices').replaceChildren(...DEVICES.map(d => segment(d.key, d.label, d.key === device, () => { device = d.key; remember(); draw() })))
  document.querySelector('.skins').replaceChildren(...SKINS.map(s => segment(s.key, s.label, s.key === skin, () => { skin = s.key; remember(); draw() })))
  const menu = document.querySelector('.menu')
  const keep = menu.scrollTop
  menu.replaceChildren(...scenes.map(s => el('div', { className: 'scene' }, el('h3', { textContent: s.title }), ...s.rows.map(row))))
  menu.scrollTop = keep
  const stage = document.querySelector('.stage')
  stage.dataset.device = device
  stage.replaceChildren(picture())
}
draw()
