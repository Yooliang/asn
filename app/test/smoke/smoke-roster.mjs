// 冒煙測試假後台的「帳號名單」小零件（smoke-fixtures.mjs 與幾支探測檔共用；#2479 清債：原本各抄一份）。
// 不 import 任何本機檔：探測檔不能 import smoke-fixtures（載入時會卡住），這支放在最底層，誰都能 import。
// 每個函式都回新物件，各情境的表之間不共用同一個物件。

// 時間取到分鐘（畫面用瀏覽器的現在算，所以跟著 now 走）
export const toMinute = ms => new Date(Math.floor(ms / 60_000) * 60_000).toISOString()
// 「10 分鐘前讀到的」（帳號回報時間的常用值）
export const readMinute = now => new Date(now - 10.5 * 60_000).toISOString()

const workAcct = () => ({ vendor: 'claude', email: 'work@example.com', plan: 'claude_pro', current: true })
const meAcct = () => ({ vendor: 'claude', email: 'me@example.com', plan: 'claude_max', current: false })

export const testMachine = agents => [{ id: 'P', name: '測試機', agents }]
export const normalWin = () => ({ name: 'normal-win', status: 'idle', engine: 'claude', cwd_label: 'demo' })

export const officeNode = now => ({ asn_online: true, reported_at: toMinute(now - 5 * 60_000), accounts: [workAcct()] })
export const staleNode = now => ({ asn_online: false, reported_at: toMinute(now - 9 * 24 * 3600_000), accounts: [workAcct(), meAcct()] })

export const phoneAcctList = now => ({ by: 'node', values: { Q: { ...officeNode(now), accounts: [workAcct(), meAcct()] }, R: staleNode(now) }, fallback: null })
