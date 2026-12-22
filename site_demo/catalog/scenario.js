import { SCENARIOS, SCENARIO_KEY, currentScenario } from './scenarios.js'
import { segment } from './controls.js'

const group = document.querySelector('.scenarios')
const note = document.querySelector('.note')

const stored = () => { try { return localStorage.getItem(SCENARIO_KEY) } catch { return null } }

const draw = () => {
  const now = currentScenario('', stored())
  group.replaceChildren(...SCENARIOS.map(s => segment(s.id, s.title, s.id === now, () => {
    localStorage.setItem(SCENARIO_KEY, s.id)
    draw()
  })))
  note.textContent = SCENARIOS.find(s => s.id === now).note
}

addEventListener('storage', e => { if (e.key === SCENARIO_KEY) draw() })
draw()
