import { REFUSED_KEY, SCENARIOS, SCENARIO_KEY, currentScenario } from './scenarios.js'
import { clearRefusals, readRefusals } from './app/scenario-host.mjs'
import { el, segment } from './controls.js'

const group = document.querySelector('.scenarios')
const note = document.querySelector('.note')
const refusedList = document.querySelector('.refused')
const refusedEmpty = document.querySelector('.refused-empty')

const stored = () => { try { return localStorage.getItem(SCENARIO_KEY) } catch { return null } }

const draw = () => {
  const now = currentScenario('', stored())
  group.replaceChildren(...SCENARIOS.map(s => segment(s.id, s.title, s.id === now, () => {
    localStorage.setItem(SCENARIO_KEY, s.id)
    draw()
  })))
  note.textContent = SCENARIOS.find(s => s.id === now).note
}

const drawRefused = () => {
  const rows = Object.entries(readRefusals(localStorage, REFUSED_KEY)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  refusedList.replaceChildren(...rows.map(([name, count]) => el('li', { textContent: `${name}　${count} 次` })))
  refusedEmpty.hidden = rows.length > 0
}

document.querySelector('.refused-clear').addEventListener('click', () => {
  clearRefusals(localStorage, REFUSED_KEY)
  drawRefused()
})

addEventListener('storage', e => {
  if (e.key === SCENARIO_KEY) draw()
  if (e.key === REFUSED_KEY) drawRefused()
})
draw()
drawRefused()
