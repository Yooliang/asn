// 冒煙測試假後台的「帳號名單」小零件（smoke-fixtures.mjs 與幾支探測檔共用；#2479 清債：原本各抄一份）。
// 不 import 任何本機檔：探測檔不能 import smoke-fixtures（載入時會卡住），這支放在最底層，誰都能 import。
// 每個函式都回新物件，各情境的表之間不共用同一個物件。

// 時間取到分鐘（畫面用瀏覽器的現在算，所以跟著 now 走）
export const toMinute = ms => new Date(Math.floor(ms / 60_000) * 60_000).toISOString()
// 「10 分鐘前讀到的」（帳號回報時間的常用值）
export const readMinute = now => new Date(now - 10.5 * 60_000).toISOString()

const workAcct = () => ({ vendor: 'claude', email: 'work@example.com', plan: 'claude_pro', current: true })
const meAcct = () => ({ vendor: 'claude', email: 'me@example.com', plan: 'claude_max', current: false })

// 設備名單裡的「辦公室」（有一個 Claude 夥伴）
export const officeMember = () => ({ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', engine: 'claude', cwd_label: 'demo' }] })

// 設備名單裡的「測試機」（代號 P）：夥伴由呼叫端給；常搭配一個沒特殊狀態的 normal-win 當對照
export const testMachine = agents => [{ id: 'P', name: '測試機', agents }]
export const normalWin = () => ({ name: 'normal-win', status: 'idle', engine: 'claude', cwd_label: 'demo' })

// 帳號名單裡各台電腦的一列：辦公室（ASN 在線、只有 work@）、沒有任何帳號回報的設備（雲端代理之類）、9 天前才回報過的書房電腦（ASN 不在線、兩個帳號）
export const officeNode = now => ({ asn_online: true, reported_at: toMinute(now - 5 * 60_000), accounts: [workAcct()] })
export const noAcctNode = () => ({ asn_online: false, reported_at: '', accounts: [] })
export const staleNode = now => ({ asn_online: false, reported_at: toMinute(now - 9 * 24 * 3600_000), accounts: [workAcct(), meAcct()] })

// 手機設定頁排版用：辦公室（在線、兩個帳號）＋書房電腦（9 天前回報、不在線）
export const phoneAcctList = now => ({ by: 'node', values: { Q: { ...officeNode(now), accounts: [workAcct(), meAcct()] }, R: staleNode(now) }, fallback: null })
// 雲端標示用：辦公室有 work@，其餘各節點（Aegis、虛擬機、Grok 雲端…ids）都沒有帳號回報
export const cloudAcctList = (now, cloudIds) => ({ by: 'node', values: { Q: officeNode(now), ...Object.fromEntries(cloudIds.map(id => [id, noAcctNode()])) }, fallback: null })
