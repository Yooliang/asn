import fs from 'node:fs'
import { waitFor } from './wait-for.mjs'
import { openPage, out } from './whole-page.mjs'

const HEAD = 100, AREA = 520
const COUNT = Number(process.argv[2])
const { W, watchers } = openPage('pages/list/list.html', { source: fs.readFileSync(0, 'utf8') })
await import('../../ui/pages/list/list.js')

const msgs = () => W.document.querySelector('.pane:not(.pane-off) .msgs')
const rows = () => [...msgs().querySelectorAll('.msg[data-i]')]
await waitFor(() => msgs() && rows().length === COUNT, { timeout: 20_000, what: '訊息都畫出來' })
const el = msgs(), box = { w: 880, top: 0 }
const heightOf = c => (c.classList.contains('msg') ? 26 + 18 * Math.ceil(c.querySelector('.m-body').textContent.trim().length * 13 / (box.w * 0.8)) : c.textContent.trim() ? 28 : 0)
const topOf = c => { let y = 0; for (const k of el.children) { if (k === c) break; y += heightOf(k) } return y }
const total = () => topOf(null)
const scrollTo = v => { box.top = Math.max(0, Math.min(v, total() - AREA)) }
Object.defineProperties(el, { clientWidth: { get: () => box.w }, clientHeight: { get: () => AREA }, scrollHeight: { get: total }, scrollTop: { get: () => box.top, set: scrollTo } })
const proto = W.HTMLElement.prototype, plainRect = proto.getBoundingClientRect
proto.getBoundingClientRect = function () {
  if (this === el) return { top: HEAD, bottom: HEAD + AREA, left: 0, width: box.w, height: AREA }
  if (this.parentElement !== el) return plainRect.call(this)
  const top = HEAD + topOf(this) - box.top
  return { top, bottom: top + heightOf(this), left: 0, width: box.w, height: heightOf(this) }
}
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r)) }
const fire = async () => { el.dispatchEvent(new W.Event('scroll')); await settle() }
const notice = () => { for (const o of watchers) if (o.on.has(el)) o.cb([]) }
const numberOf = r => Number(/第(\d+)則/.exec(r.textContent)[1])
const topmost = () => numberOf(rows().find(r => r.getBoundingClientRect().bottom > HEAD))
const resize = async width => {
  W.innerWidth = width
  box.w = width === 1200 ? 880 : width === 900 ? 580 : width - 20
  scrollTo(box.top)
  W.dispatchEvent(new W.Event('resize'))
  await settle()
  const drawnAtOnce = rows().length
  notice()
  await settle()
  await fire()
  if (!el.isConnected) throw new Error('對話區被換掉了')
  return { width, drawnAtOnce, ...shot() }
}
const toBottom = async () => { scrollTo(1e9); await fire(); await waitFor(() => el.scrollHeight - AREA - box.top === 0, { what: '停在最底' }) }
const shot = () => ({ top: topmost(), drawn: rows().length, gap: total() - AREA - box.top })

notice()
await toBottom()
const result = { reading: {}, bottom: [], back: {} }
for (const width of [520, 1200, 420, 1200]) result.bottom.push(await resize(width))
for (const start of [5, 9, 13, 17, 21, 23]) {
  scrollTo(1e9)
  await fire()
  scrollTo(topOf(rows()[start - 1]))
  await fire()
  result.reading[start] = [shot()]
  for (const width of [520, 1200, 420, 1200, 900, 1200]) result.reading[start].push(await resize(width))
}
result.back.narrow = await resize(520)
await toBottom()
await waitFor(() => rows().length < COUNT, { what: '收回去' }).catch(() => {})
result.back.bottom = shot()
result.back.wide = await resize(1200)
out(JSON.stringify(result))
process.exit(0)
