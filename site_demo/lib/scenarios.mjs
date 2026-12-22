export const SCENARIO_KEY = 'asnDemoScenario'
export const REFUSED_KEY = 'asnDemoRefused'
export const DEFAULT_SCENARIO = 'desktop'

export const SCENARIOS = Object.freeze([
  Object.freeze({ id: 'desktop', title: '電腦版', note: '預設。電腦版的能力與指令，照現在的示範頁。' }),
  Object.freeze({ id: 'web', title: '網頁版', note: '殼與主機都換成網頁版：能力表、傳輸跟著變，網頁版沒有的指令一律回「網頁版還沒有這個功能」。後台依級別的拒絕、登入狀態與真的網路錯誤沒有模擬。' }),
])

export const scenarioOf = (search, stored, ids, fallback) => [new URLSearchParams(search ?? '').get('scenario'), stored].find(id => ids.includes(id)) ?? fallback

export const currentScenario = (search, stored) => scenarioOf(search, stored, SCENARIOS.map(s => s.id), DEFAULT_SCENARIO)
