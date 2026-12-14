import { DEMO, SKINS, VIEWS } from './screens.js'
import { el, segment } from './controls.js'

const asked = new URLSearchParams(location.search)
let skin = SKINS.find(s => s.key === asked.get('skin'))?.key ?? SKINS[0].key
let view = VIEWS.find(v => v.key === asked.get('device'))?.key ?? (matchMedia('(max-width: 700px)').matches ? 'phone' : VIEWS[0].key)
let sim = asked.get('sim') !== '0'
let frameOpt = asked.has('frame') ? asked.get('frame') !== '0' : null
let here = null
const picked = {}

const frameOn = () => frameOpt ?? view === 'desk'
const remember = () => history.replaceState(null, '', `?${new URLSearchParams({ skin, device: view, sim: sim ? '1' : '0', ...(frameOpt === null ? {} : { frame: frameOpt ? '1' : '0' }) })}`)
const frame = () => document.querySelector('.stage iframe')
const tell = message => frame()?.contentWindow?.postMessage(message, location.origin)
const tellFrame = () => tell({ type: 'preview-frame', show: frameOn() })

const pick = (page, variant) => {
  picked[page.key] = variant.id
  tell({ type: 'preview-data', data: variant.data })
  drawPanel()
}

const drawPanel = () => {
  const panel = document.querySelector('.panel')
  panel.hidden = !sim
  if (!here) return panel.replaceChildren(el('p', { textContent: `這一頁還沒有可以切換的狀態。到「${DEMO.pages.map(p => p.how).join('」「')}」試試。` }))
  const page = here
  const on = picked[page.key] ?? page.variants[0].id
  panel.replaceChildren(el('h3', { textContent: `${page.title}頁的狀態` }), ...page.variants.map(v => segment(v.id, v.title, v.id === on, () => pick(page, v))))
}

const fit = () => {
  const { width } = VIEWS.find(v => v.key === view)
  const stage = document.querySelector('.stage')
  stage.dataset.device = view
  stage.querySelector('.frame').style.width = width ? `${width + 2}px` : ''
}

const draw = () => {
  document.querySelector('.devices').replaceChildren(...VIEWS.map(v => segment(v.key, v.label, v.key === view, () => { view = v.key; remember(); draw(); tellFrame() })))
  document.querySelector('.skins').replaceChildren(...SKINS.map(s => segment(s.key, s.label, s.key === skin, () => { skin = s.key; remember(); draw(); tell({ type: 'preview-skin', skin }) })))
  document.querySelector('.sim').replaceChildren(segment('sim', '模擬模式', sim, () => { sim = !sim; remember(); draw() }))
  document.querySelector('.frame-opt').replaceChildren(segment('frame', '視窗框', frameOn(), () => { frameOpt = !frameOn(); remember(); draw(); tellFrame() }))
  fit()
  drawPanel()
}

const shown = (doc, selector) => [...(doc?.querySelectorAll(selector) ?? [])].some(e => e.getClientRects().length > 0)
const watch = () => {
  const now = DEMO.pages.find(p => shown(frame()?.contentDocument, p.at)) ?? null
  if (now === here) return
  here = now
  drawPanel()
}

document.querySelector('.stage').replaceChildren(el('div', { className: 'frame' }, el('iframe', { src: `${DEMO.url}?skin=${skin}&frame=${frameOn() ? 1 : 0}`, title: 'ASN', onload: () => tell({ type: 'preview-skin', skin }) })))
draw()
setInterval(watch, 300)
