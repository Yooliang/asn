import { SCENARIOS } from '../smoke-lib.mjs'
import { scenarioMobile } from '../lib/scenario-page.mjs'
import { EFFECT_SCENARIO_RE } from './settings-effects-lib.mjs'

export const effectScenarios = SCENARIOS.filter(s => EFFECT_SCENARIO_RE.test(s.name))
export const platformOf = s => (scenarioMobile(s) ? 'phone' : 'desk')
export const catOf = s => s.probe.key
export const deskCats = effectScenarios.filter(s => platformOf(s) === 'desk').map(catOf)
export const phoneCats = effectScenarios.filter(s => platformOf(s) === 'phone').map(catOf)
