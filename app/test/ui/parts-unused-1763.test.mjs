import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { walk } from '../helpers/dup-exports-scan.mjs'
import { SETTING_PARTS, auditPartsExports, unusedPartsExports } from '../helpers/parts-unused-scan.mjs'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const NON_COMPONENT_ALLOWANCE = {
  'ui/parts/about-panel.mjs: ABOUT_LAYOUTS': '版面宣告 split／stack，目前只有宣告、尚無畫面或測試引用',
  'ui/parts/account-action.mjs: ACCOUNT_ACTION_LAYOUTS': '版面宣告 split／stack，只給測試驗宣告（account-action-1763-c8b）',
  'ui/parts/account-card.mjs: HOLD_MS': '同檔在用，匯出只給測試對時序（account-card-2698）',
  'ui/parts/account-card.mjs: SHOW_MS': '同檔在用，匯出只給測試對時序（account-card-2698）',
  'ui/parts/account-list.mjs: ACCOUNT_LIST_LAYOUTS': '版面宣告 split／stack，只給測試驗宣告（account-list-1763-c8a）',
  'ui/parts/add-device.mjs: addAccountOptions': '同檔在用，匯出只給測試（account-vendors-3835）',
  'ui/parts/device-auth.mjs: AUTH_TEXT': '同檔元件在用，匯出目前尚無畫面或測試引用',
  'ui/parts/device-auth.mjs: AUTH_VENDORS': '同檔在用，匯出目前尚無畫面或測試引用',
  'ui/parts/device-auth.mjs: authSections': '同檔元件在用，匯出目前尚無畫面或測試引用',
  'ui/parts/device-detail.mjs: DEVICE_DETAIL_LAYOUTS': '版面宣告 split／stack，只給測試驗宣告（device-detail）',
  'ui/parts/device-detail.mjs: DEVICE_REPLACE_LAYOUTS': '版面宣告 split／stack，只給測試驗宣告（device-detail）',
  'ui/parts/device-list.mjs: DEVICE_LIST_LAYOUTS': '版面宣告 split／stack，只給測試驗宣告（device-list）',
  'ui/parts/known-peers.mjs: PEER_BLOCKED_LAYOUTS': '版面宣告 split／stack，只給測試驗宣告（peer-blocks）',
  'ui/parts/look-panel.mjs: LOOK_GROUP_NOT_TAB': '同檔在用，匯出只給測試（look-segmented-3308、roster-block-3301）',
  'ui/parts/look-panel.mjs: LOOK_GROUP_ORDER': '同檔元件在用，匯出目前尚無畫面或測試引用',
  'ui/parts/look-panel.mjs: LOOK_GROUP_ORDER_DEVICE': '同檔在用，匯出只給測試（group-order-special-3301）',
  'ui/parts/look-panel.mjs: LOOK_GROUP_ORDER_HELP': '同檔元件在用，匯出目前尚無畫面或測試引用',
  'ui/parts/look-panel.mjs: LOOK_HELP': '同檔在用，匯出只給測試（look-segmented-3308、roster-block-3301）',
  'ui/parts/look-panel.mjs: LOOK_LAYOUTS': '版面宣告 split／stack，目前只有宣告、尚無畫面或測試引用',
  'ui/parts/look-panel.mjs: LOOK_OWN_DEVICE': '同檔元件在用，匯出只給測試（look-segmented-3308）',
  'ui/parts/look-panel.mjs: LOOK_RESET': '同檔元件在用，匯出只給測試（look-segmented-3308 等四支）',
  'ui/parts/look-panel.mjs: LOOK_RESET_DONE': '同檔元件在用，匯出只給測試（narrow-reset-default-5026、roster-block-3301）',
  'ui/parts/look-panel.mjs: LOOK_SHORT': '同檔在用，匯出目前尚無畫面或測試引用',
  'ui/parts/look-panel.mjs: LOOK_SKIN_SUB': '同檔在用，匯出只給測試（look-segmented-3308）',
  'ui/parts/look-panel.mjs: LOOK_SORT_HELP_NO_TAB': '同檔在用，匯出只給測試（roster-block-3301）',
  'ui/parts/look-panel.mjs: LOOK_USED_BY_TAB': '同檔在用，匯出只給測試（look-segmented-3308）',
  'ui/parts/notify-panel.mjs: NOTIFY_LAYOUTS': '版面宣告 split／stack，目前只有宣告、尚無畫面或測試引用',
  'ui/parts/notify-panel.mjs: NOTIFY_SECTION_TITLE': '同檔元件在用，匯出目前尚無畫面或測試引用（只有 touch-inventory 盤點提到）',
  'ui/parts/phone-frame.mjs: PHONE_CHAT_HEAD_TEMPLATE': '同檔在用，匯出只給測試對模板（narrow-phone-drift）',
  'ui/parts/phone-frame.mjs: PHONE_OPS_TEMPLATE': '同檔在用，匯出只給測試對模板（narrow-phone-drift）',
  'ui/parts/profile-panel.mjs: PROFILE_LAYOUTS': '版面宣告 split／stack，目前只有宣告、尚無畫面或測試引用',
  'ui/parts/update-panel.mjs: UPDATE_LAYOUTS': '版面宣告 split／stack，目前只有宣告、尚無畫面或測試引用',
  'ui/parts/urls-drawer.mjs: URLS_DRAWER_TEXT': '同檔在用，匯出只給測試（term-keys）',
  'ui/parts/voice-panel.mjs: VOICE_LAYOUTS': '版面宣告 split／stack，目前只有宣告、尚無畫面或測試引用',
  'ui/parts/voice-screen.mjs: VOICE_QUIET_LEVEL': '同檔在用，匯出只給測試（voice-screen-3778）',
  'ui/parts/voice-screen.mjs: VOICE_QUIET_SAMPLES': '同檔在用，匯出只給測試（voice-screen-3778）',
  'ui/parts/voice-screen.mjs: VOICE_TEXT': '同檔在用，匯出只給測試（voice-screen-3778）',
  'ui/parts/voice-screen.mjs: voiceBars': '同檔在用，匯出只給測試（voice-screen-3778）',
  'ui/parts/voice-screen.mjs: voiceStatus': '同檔在用，匯出只給測試（voice-screen-3778）',
}
const ALLOWANCE_CAP = 39

function realFiles() {
  const files = new Map()
  for (const file of walk(path.join(APP, 'ui'), [])) {
    files.set(path.relative(APP, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8'))
  }
  return files
}

test('#1763 R1 守門：ui/parts 的元件匯出與 setting-parts 的全部匯出，都有畫面真的引用；非元件匯出沒人用要附理由登記、清單只准縮小', () => {
  const files = realFiles()
  const parts = [...files.keys()].filter(f => /^ui\/parts\/.+\.(mjs|js)$/.test(f))
  assert.ok(parts.length >= 40, `前提：要掃得到 parts 檔（只掃到 ${parts.length} 個）`)
  const audit = auditPartsExports(files, NON_COMPONENT_ALLOWANCE)
  assert.ok(audit.guarded >= 120, `前提：要讀得到 parts 全部匯出（只讀到 ${audit.guarded} 個）`)
  assert.ok(audit.components >= 60, `前提：要讀得到元件匯出（只讀到 ${audit.components} 個）`)
  assert.deepEqual(audit.strictUnused, [], '沒人用的元件匯出請刪掉，不要留著等下一個人猜')
  assert.deepEqual(audit.unallowed, [], '沒人用的非元件匯出請刪掉；真的要留，在允許清單附理由登記')
  assert.deepEqual(audit.stale, [], '允許清單只准縮小：過期的登記請拿掉')
  assert.equal(Object.keys(NON_COMPONENT_ALLOWANCE).length, ALLOWANCE_CAP, '允許清單增減要同步上限數字，新增登記要在 PR 說明理由')
})

const part = body => new Map([['ui/parts/x.mjs', body]])
const withScreen = (body, screen) => new Map([['ui/parts/x.mjs', body], ['ui/pages/list/list.js', screen]])
const dead = "export const AsnDead = { name: 'AsnDead', template: '<i></i>' }\n"
const deadKey = 'ui/parts/x.mjs: AsnDead'

test('#1763 R1 守門的偵測是真的：沒人用的元件匯出會被抓到，真的被畫面用就不會', () => {
  assert.deepEqual(unusedPartsExports(part(dead)), [deadKey])
  assert.deepEqual(unusedPartsExports(withScreen(dead, "import { AsnDead } from '../../parts/x.mjs'\nexport const Host = { components: { AsnDead }, template: '<asn-dead></asn-dead>' }\n")), [])
  assert.deepEqual(unusedPartsExports(withScreen(dead, "import { AsnDead as Renamed } from '../../parts/x.mjs'\nmount(Renamed)\n")), [])
  assert.deepEqual(unusedPartsExports(withScreen(dead, "import * as parts from '../../parts/x.mjs'\nexport const Host = { components: { AsnDead: parts.AsnDead }, template: '<asn-dead></asn-dead>' }\n")), [])
  const internal = `${dead}export const AsnHost = { name: 'AsnHost', components: { AsnDead }, template: '<asn-dead></asn-dead>' }\n`
  assert.deepEqual(unusedPartsExports(withScreen(internal, "import { AsnHost } from '../../parts/x.mjs'\nmount(AsnHost)\n")), [])
})

test('#1763 R1 守門不被假引用騙過：註釋、字串、相似名字、只匯入沒用、轉手匯出都不算', () => {
  const cases = [
    "import { AsnDead } from '../../parts/x.mjs'\n",
    "import { AsnDead as Renamed } from '../../parts/x.mjs'\nconst s = 'Renamed'\n",
    "import * as parts from '../../parts/x.mjs'\nconst c = {}\n",
    "// import { AsnDead } from '../../parts/x.mjs'\nconst c = { AsnDead: 1 }\n",
    "const s = \"import { AsnDead } from '../../parts/x.mjs'\"\nconst c = { AsnDead: 1 }\n",
    "import { AsnDeadExtra } from '../../parts/x.mjs'\nmount(AsnDeadExtra)\n",
    "export { AsnDead } from '../../parts/x.mjs'\n",
    "import { AsnDead } from '../../parts/x.mjs'\nexport { AsnDead }\n",
    "import { AsnDead } from '../../parts/x.mjs'\nexport { AsnDead as Renamed }\n",
    "import { AsnDead } from '../../parts/x.mjs'\nexport const ALL = { AsnDead }\n",
    "import { AsnDead } from '../../parts/x.mjs'\nexport const ALL = Object.freeze({ dead: AsnDead })\n",
    "import { AsnDead } from '../../parts/x.mjs'\nconst ALL = { AsnDead }\n",
    "import { AsnDead } from '../../parts/x.mjs'\nexport const Renamed = AsnDead\n",
    "import { AsnDead } from '../../parts/x.mjs'\nconst c = { AsnDead: 1 }\nmount(c)\n",
    "import { AsnDead } from '../../parts/x.mjs'\nconst y = other.AsnDead\nmount(y)\n",
    "import { AsnDead } from '../../parts/x.mjs'\nconst c = { AsnDead() { return 1 } }\nmount(c)\n",
    "import * as parts from '../../parts/x.mjs'\nexport const ALL = { dead: parts.AsnDead }\n",
    "import { AsnDead } from '../../parts/x.mjs'\nexport const ALL = [AsnDead]\n",
    "import { AsnDead } from '../../parts/x.mjs'\nconst { comp } = { comp: AsnDead }\n",
    "import { AsnDead } from '../../parts/x.mjs'\nconst [comp] = [AsnDead]\n",
    "import { AsnDead } from '../../parts/x.mjs'\nlet ALL\nALL = { AsnDead }\n",
    "import { AsnDead } from '../../parts/x.mjs'\nconst o = {}\no.comp = AsnDead\n",
    "import { AsnDead } from '../../parts/x.mjs'\nAsnDead\n",
    "import { AsnDead } from '../../parts/x.mjs'\nvoid AsnDead\n",
    "import { AsnDead } from '../../parts/x.mjs'\nconst t = typeof AsnDead\nuse(t)\n",
  ]
  for (const screen of cases) assert.deepEqual(unusedPartsExports(withScreen(dead, screen)), [deadKey], screen)
})

test('#1763 R1 登記表真的被用才算引用：同檔用到、或被別的畫面匯入用到，都算', () => {
  assert.deepEqual(unusedPartsExports(withScreen(dead, "import { AsnDead } from '../../parts/x.mjs'\nconst ALL = { AsnDead }\nmount(ALL)\n")), [])
  assert.deepEqual(unusedPartsExports(withScreen(dead, "import * as parts from '../../parts/x.mjs'\nconst ALL = { dead: parts.AsnDead }\nmount(ALL)\n")), [])
  const files = new Map([
    ['ui/parts/x.mjs', dead],
    ['ui/pages/list/registry.js', "import { AsnDead } from '../../parts/x.mjs'\nexport const ALL = { AsnDead }\n"],
    ['ui/pages/list/list.js', "import { ALL } from './registry.js'\nmount(ALL)\n"],
  ])
  assert.deepEqual(unusedPartsExports(files), [])
  const deadRegistry = new Map(files)
  deadRegistry.set('ui/pages/list/list.js', "import { ALL } from './registry.js'\nexport { ALL }\n")
  assert.deepEqual(unusedPartsExports(deadRegistry), [deadKey])
  assert.deepEqual(unusedPartsExports(withScreen(dead, "import { AsnDead } from '../../parts/x.mjs'\nconst { comp } = { comp: AsnDead }\nmount(comp)\n")), [])
  assert.deepEqual(unusedPartsExports(withScreen(dead, "import { AsnDead } from '../../parts/x.mjs'\nlet ALL\nALL = { AsnDead }\nmount(ALL)\n")), [])
})

test('#1763 R1 同檔放行只認 components 登記：同檔隨意提及、假登記都不算', () => {
  const cases = [
    `${dead}const ref = AsnDead\nmount(ref)\n`,
    `${dead}export function peek() { return AsnDead }\n`,
    `${dead}export const CFG = { components: { AsnDead } }\n`,
    `${dead}export const AsnHost = { components: { AsnDead: Other }, template: '<i></i>' }\n`,
    `${dead}const KIT = { AsnDead }\nexport const AsnHost = { template: '<i></i>' }\n`,
    `${dead}const AsnHost = { components: { AsnDead }, template: '<asn-dead></asn-dead>' }\n`,
    `${dead}export const AsnHost = { a: { template: 'x', components: { AsnDead } }, template: '<i></i>' }\n`,
    `${dead}function never() { return { template: 'x', components: { AsnDead } } }\nexport const AsnHost = { template: '<i></i>' }\n`,
  ]
  for (const body of cases) {
    const files = withScreen(body, "import { AsnHost } from '../../parts/x.mjs'\nmount(AsnHost)\n")
    assert.ok(unusedPartsExports(files).includes(deadKey), body)
  }
  const registered = [
    `${dead}export const AsnHost = { components: { 'asn-dead': AsnDead }, template: '<asn-dead></asn-dead>' }\n`,
    `${dead}const KIT = Object.freeze({ AsnDead })\nexport const AsnHost = { components: { ...KIT }, template: '<asn-dead></asn-dead>' }\n`,
    `${dead}const KIT = { AsnDead }\nexport const AsnHost = { components: KIT, template: '<asn-dead></asn-dead>' }\n`,
    `${dead}const Inner = { components: { AsnDead }, template: '<asn-dead></asn-dead>' }\nexport const AsnHost = { components: { Inner }, template: '<inner></inner>' }\n`,
  ]
  for (const body of registered) {
    const files = withScreen(body, "import { AsnHost } from '../../parts/x.mjs'\nmount(AsnHost)\n")
    assert.ok(!unusedPartsExports(files).includes(deadKey), body)
  }
})

test('#1763 R1 元件偵測認得包裝、別名與 render／setup 形狀，巢狀 template 不誤認', () => {
  const shapes = [
    "export const AsnDead = Object.freeze({ template: '<i></i>' })\n",
    "export const AsnDead = defineComponent({ template: '<i></i>' })\n",
    "export let AsnDead = { template: '<i></i>' }\n",
    "const Inner = { template: '<i></i>' }\nexport const AsnDead = Inner\n",
    "const Inner = { template: '<i></i>' }\nexport { Inner as AsnDead }\n",
    "export const AsnDead = { render() { return null } }\n",
    "export const AsnDead = { setup() { return () => null } }\n",
    "export const AsnDead = { template }\n",
    "const Inner = { template: '<i></i>' }\nexport const AsnDead = Object.freeze(Inner)\n",
    "const Inner = { template: '<i></i>' }\nexport const AsnDead = defineComponent(Inner)\n",
    "const Inner = { template: '<i></i>' }\nconst Mid = Inner\nexport const AsnDead = Object.freeze(Mid)\n",
    "export const AsnDead = ({ template: '<i></i>' })\n",
    "const KIT = { dead: { template: '<i></i>' } }\nexport const AsnDead = KIT.dead\n",
    "const Inner = { template: '<i></i>' }\nexport const AsnDead = { ...Inner }\n",
    "export const AsnDead = { 'template': '<i></i>' }\n",
    "export const AsnDead = { ['template']: '<i></i>' }\n",
    "export const { AsnDead } = { AsnDead: { template: '<i></i>' } }\n",
  ]
  for (const body of shapes) assert.deepEqual(unusedPartsExports(part(body)), [deadKey], body)
  assert.deepEqual(unusedPartsExports(part("export const AsnOther = { template: '<i></i>' }, AsnDead = { template: '<i></i>' }\n")).sort(), ['ui/parts/x.mjs: AsnDead', 'ui/parts/x.mjs: AsnOther'], '多宣告的第二個元件也進嚴格守門')
  const nested = "export const CFG = { meta: { template: '<i></i>' } }\n"
  assert.deepEqual(auditPartsExports(part(nested)).strictUnused, [], '巢狀 template 不是元件，不進嚴格守門')
  assert.deepEqual(unusedPartsExports(part(nested)), ['ui/parts/x.mjs: CFG'], '但仍進非元件棘輪，沒登記理由照樣紅')
  assert.deepEqual(unusedPartsExports(part(nested), { 'ui/parts/x.mjs: CFG': '探針用的設定常數' }), [])
})

test('#1763 R1 轉手匯出與預設匯出也守：沒人從這一檔拿就不算有人用', () => {
  const reExport = new Map([
    ['ui/parts/x.mjs', "export { AsnDead } from '../lib/dead.mjs'\n"],
    ['ui/lib/dead.mjs', dead],
  ])
  assert.deepEqual(unusedPartsExports(reExport), [deadKey])
  const star = new Map([
    ['ui/parts/x.mjs', "export * from '../lib/dead.mjs'\n"],
    ['ui/lib/dead.mjs', dead],
  ])
  assert.deepEqual(unusedPartsExports(star), [deadKey])
  assert.deepEqual(unusedPartsExports(part("export default { template: '<i></i>' }\n")), ['ui/parts/x.mjs: default'])
  assert.deepEqual(unusedPartsExports(withScreen("export default { template: '<i></i>' }\n", "import AsnDead from '../../parts/x.mjs'\nmount(AsnDead)\n")), [])
  const nsReExport = new Map([
    ['ui/parts/x.mjs', "export * as kit from '../lib/dead.mjs'\n"],
    ['ui/lib/dead.mjs', dead],
  ])
  assert.deepEqual(unusedPartsExports(nsReExport), ['ui/parts/x.mjs: kit'])
  assert.deepEqual(unusedPartsExports(new Map([['ui/parts/sub/x.mjs', dead]])), ['ui/parts/sub/x.mjs: AsnDead'], 'parts 子資料夾也守')
  assert.deepEqual(unusedPartsExports(new Map([['ui/parts/x.js', dead]])), ['ui/parts/x.js: AsnDead'], 'parts 的 .js 檔也守')
  const chain = new Map([
    ['ui/parts/x.mjs', dead],
    ['ui/lib/barrel.mjs', "export { AsnDead } from '../parts/x.mjs'\n"],
    ['ui/pages/list/list.js', "import { AsnDead } from '../../lib/barrel.mjs'\nmount(AsnDead)\n"],
  ])
  assert.deepEqual(unusedPartsExports(chain), [], '經轉手檔被畫面真的拿到，算有人用')
})

test('#1763 R1 非元件匯出棘輪：沒登記理由就紅，登記了還過期也紅', () => {
  const body = "export const LIMIT = 3\nexport const AsnUsed = { template: '<i></i>' }\n"
  const files = withScreen(body, "import { AsnUsed } from '../../parts/x.mjs'\nmount(AsnUsed)\n")
  assert.deepEqual(unusedPartsExports(files), ['ui/parts/x.mjs: LIMIT'])
  assert.deepEqual(unusedPartsExports(files, { 'ui/parts/x.mjs: LIMIT': '只給測試驗上限' }), [])
  assert.deepEqual(unusedPartsExports(files, { 'ui/parts/x.mjs: LIMIT': '  ' }), ['ui/parts/x.mjs: LIMIT'])
  const audit = auditPartsExports(files, {
    'ui/parts/x.mjs: LIMIT': '只給測試驗上限',
    'ui/parts/x.mjs: AsnUsed': '元件不准放行',
    'ui/parts/x.mjs: GONE': '已刪的匯出',
  })
  assert.equal(audit.stale.length, 2)
  const usedFiles = withScreen(body, "import { AsnUsed, LIMIT } from '../../parts/x.mjs'\nmount(AsnUsed, LIMIT)\n")
  assert.equal(auditPartsExports(usedFiles, { 'ui/parts/x.mjs: LIMIT': '只給測試驗上限' }).stale.length, 1)
})

test('#1763 R1 已知限制寫成探針：動態 import、計算屬性取成員都不算引用；命名空間解構真的用算引用', () => {
  const cases = [
    "const { AsnDead } = await import('../../parts/x.mjs')\nmount(AsnDead)\n",
    "import * as parts from '../../parts/x.mjs'\nmount(parts['AsnDead'])\n",
    "import * as parts from '../../parts/x.mjs'\nconst { AsnDead } = parts\n",
    "import * as parts from '../../parts/x.mjs'\nparts.AsnDead\n",
  ]
  for (const screen of cases) assert.deepEqual(unusedPartsExports(withScreen(dead, screen)), [deadKey], screen)
  assert.deepEqual(unusedPartsExports(withScreen(dead, "import * as parts from '../../parts/x.mjs'\nconst { AsnDead } = parts\nmount(AsnDead)\n")), [])
  assert.deepEqual(unusedPartsExports(withScreen(dead, "import * as parts from '../../parts/x.mjs'\nconst { AsnDead: Renamed } = parts\nmount(Renamed)\n")), [])
})

test('#1763 R1 運算式邊界與遮蔽不算引用：參數／catch 遮蔽、重指派、預設參數被傳值蓋掉', () => {
  const imp = "import { AsnDead } from '../../parts/x.mjs'\n"
  const cases = [
    `${imp}function f(AsnDead) { return AsnDead }\nuse(f(1))\n`,
    `${imp}try {} catch (AsnDead) { use(AsnDead) }\n`,
    `${imp}function f({ AsnDead }) { return AsnDead }\nuse(f({}))\n`,
    `${imp}let c = AsnDead\nc = null\nuse(c)\n`,
    `${imp}const never = () => AsnDead\n`,
    `${imp}function f(c = AsnDead) { mount(c) }\nf(Other)\n`,
    `${imp}function f(s) { return /a\\/b'/.test(s) }\nconst c = { AsnDead: 1 }\n`,
    `${imp}const ALL = { comp: AsnDead, comp: null }\nmount(ALL)\n`,
    `${imp}const base = { comp: null }\nconst ALL = { comp: AsnDead, ...base }\nmount(ALL)\n`,
    `${imp}const k = 'comp'\nconst ALL = { [k]: AsnDead }\n`,
  ]
  for (const screen of cases) assert.deepEqual(unusedPartsExports(withScreen(dead, screen)), [deadKey], screen)
  assert.deepEqual(unusedPartsExports(withScreen(dead, `${imp}function f(c = AsnDead) { mount(c) }\nf()\n`)), [])
  assert.deepEqual(unusedPartsExports(withScreen(dead, `${imp}const r = /[/]/\nmount(AsnDead)\n`)), [])
  assert.deepEqual(unusedPartsExports(withScreen(dead, `${imp}const ALL = { comp: null, comp: AsnDead }\nmount(ALL)\n`)), [])
})

test('#1763 R1 物件條目照 JS 語意：重複鍵／spread 後者贏、計算鍵與字串常數鍵認得', () => {
  const strict = [
    "const K = 'template'\nexport const AsnDead = { [K]: '<i></i>' }\n",
    "const K = 'temp' + 'late'\nexport const AsnDead = { [K]: '<i></i>' }\n",
    "export const AsnDead = { ['temp' + 'late']: '<i></i>' }\n",
    "export const AsnDead = { [`template`]: '<i></i>' }\n",
    "export const AsnDead = { get template() { return '<i></i>' } }\n",
    "const KIT = { dead: { template: '<i></i>' } }\nexport const AsnDead = KIT['dead']\n",
    "export const { a: AsnDead } = { a: { template: '<i></i>' } }\n",
    "export let AsnDead\nAsnDead = { template: '<i></i>' }\n",
  ]
  for (const body of strict) assert.deepEqual(auditPartsExports(part(body)).strictUnused, [deadKey], body)
  const notComponent = [
    "export const CFG = { template: '<i></i>', template: undefined }\n",
    "const base = { template: undefined }\nexport const CFG = { template: '<i></i>', ...base }\n",
  ]
  for (const body of notComponent) {
    assert.deepEqual(auditPartsExports(part(body)).strictUnused, [], body)
    assert.deepEqual(unusedPartsExports(part(body)), ['ui/parts/x.mjs: CFG'], body)
  }
  const host = body => withScreen(body, "import { AsnHost } from '../../parts/x.mjs'\nmount(AsnHost)\n")
  assert.ok(unusedPartsExports(host(`${dead}export const AsnHost = { components: { AsnDead }, components: {}, template: '<i></i>' }\n`)).includes(deadKey))
  assert.ok(!unusedPartsExports(host(`${dead}export const AsnHost = { 'components': { AsnDead }, template: '<i></i>' }\n`)).includes(deadKey))
  assert.ok(!unusedPartsExports(host(`${dead}const C = 'components'\nexport const AsnHost = { [C]: { AsnDead }, template: '<i></i>' }\n`)).includes(deadKey))
})

test('#1763 R1 有人用就不能報：非元件的比較／計算鍵、字串鍵、多行清單、陣列開頭、指派後被用', () => {
  const body = "export const KEY = 'k'\nexport const LIMIT = 3\nexport function isReady(v) { return !!v }\n"
    + "export const AsnDead = { template: '<i></i>' }\nexport const AsnB = { template: '<b></b>' }\n"
  const imp = "import { KEY, LIMIT, isReady, AsnDead, AsnB } from '../../parts/x.mjs'\n"
  const used = (screen, ...names) => {
    const files = new Map([['ui/parts/x.mjs', body], ['ui/pages/list/list.js', screen]])
    const unused = unusedPartsExports(files)
    for (const name of names) assert.ok(!unused.includes(`ui/parts/x.mjs: ${name}`), `${name} 有人用卻被報：${screen}`)
  }
  used(`${imp}if (!isReady(v)) stop()\n`, 'isReady')
  used(`${imp}if (v === KEY) go()\n`, 'KEY')
  used(`${imp}if (n > LIMIT) go()\n`, 'LIMIT')
  used(`${imp}const o = { [KEY]: 1 }\nuse(o)\n`, 'KEY')
  used(`${imp}const o = store[KEY]\nuse(o)\n`, 'KEY')
  const notify = new Map([
    ['ui/parts/x.mjs', "export const NOW_PLAYING_KEY = 'nowPlaying'\n"],
    ['ui/pages/list/list.js', "import { NOW_PLAYING_KEY } from '../../parts/x.mjs'\n"
      + "const values = computed(() => ({ [NOW_PLAYING_KEY]: on === true }))\n"
      + "const toggle = p => (p?.key === NOW_PLAYING_KEY ? act('now-playing') : act('notify'))\nuse(values, toggle)\n"],
  ])
  assert.deepEqual(unusedPartsExports(notify), [], 'NOW_PLAYING_KEY 真寫法（計算鍵加比較）算有人用')
  used(`${imp}export const Host = { components: { 'asn-dead': AsnDead, 'asn-b': AsnB }, template: '<i></i>' }\nmount(Host)\n`, 'AsnDead', 'AsnB')
  used(`${imp}export const Host = { components: {\n  AsnDead,\n  AsnB\n}, template: '<i></i>' }\nmount(Host)\n`, 'AsnDead', 'AsnB')
  used(`${imp}mount(\n  AsnDead\n)\n`, 'AsnDead')
  used(`${imp}register([\n  AsnB,\n  AsnDead\n])\n`, 'AsnB', 'AsnDead')
  used(`${imp}export default [AsnDead, AsnB]\n`, 'AsnDead', 'AsnB')
  used(`${imp}if (wide) [AsnDead, AsnB].forEach(register)\n`, 'AsnDead', 'AsnB')
  used(`${imp}function init() {}\n[AsnDead, AsnB].forEach(register)\n`, 'AsnDead', 'AsnB')
  used(`${imp}let C = AsnDead\nif (wide) C = AsnB\nmount(C)\n`, 'AsnDead', 'AsnB')
  used(`${imp}let C = AsnDead\nwide && (C = AsnB)\nmount(C)\n`, 'AsnDead', 'AsnB')
  used(`${imp}const o = {}\no.comp = AsnDead\nmount(o)\n`, 'AsnDead')
  used(`${imp}class H { mount() { this.comp = AsnDead; use(this.comp) } }\nuse(H)\n`, 'AsnDead')
  used(`${imp}class H { static comp = AsnDead }\nuse(H.comp)\n`, 'AsnDead')
  const stillDead = [
    `${imp}const o = {}\no.comp = AsnDead\n`,
    `${imp}let C = AsnDead\nC = AsnB\nmount(C)\n`,
    `${imp}const o = {}\no.comp = AsnDead\no.comp = null\nmount(o)\n`,
    `${imp}function f() { AsnDead }\nuse(f)\n`,
  ]
  for (const screen of stillDead) {
    const files = new Map([['ui/parts/x.mjs', body], ['ui/pages/list/list.js', screen]])
    assert.ok(unusedPartsExports(files).includes(deadKey), `指派後沒人用（或被無條件蓋掉）仍要報：${screen}`)
  }
  const templateLeak = `${imp}const never = \`\n  \${h(AsnDead)}\n\`\n`
  const leakFiles = new Map([['ui/parts/x.mjs', body], ['ui/pages/list/list.js', templateLeak]])
  assert.ok(unusedPartsExports(leakFiles).includes(deadKey), '多行樣板字串裡的引用，宿主沒人用仍要報')
})

test('#1763 R1 守門：setting-parts 的匯出只在自己檔裡用、或只給測試用，都算沒人用', () => {
  const files = new Map([
    [SETTING_PARTS, "export function helper() { return 1 }\nexport const AsnUsed = { name: 'AsnUsed', template: `<i>${helper()}</i>` }\n"],
    ['ui/pages/list/list.js', "import { AsnUsed } from '../../parts/setting-parts.mjs'\nmount(AsnUsed)\n"],
  ])
  assert.deepEqual(unusedPartsExports(files), [`${SETTING_PARTS}: helper`])
})
