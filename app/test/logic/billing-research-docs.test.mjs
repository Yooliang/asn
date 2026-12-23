import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const doc = read('docs/design/BILLING-RESEARCH.md')

const section = title => {
  const start = doc.indexOf(`## ${title}`)
  assert.ok(start >= 0, `找不到「${title}」這一節`)
  const next = doc.indexOf('\n## ', start + 1)
  return doc.slice(start, next < 0 ? undefined : next)
}

const tableOf = (text, firstHeader) => {
  const lines = text.split('\n')
  const at = lines.findIndex(line => line.startsWith(`| ${firstHeader} |`))
  assert.ok(at >= 0, `找不到第一欄是「${firstHeader}」的表`)
  const cells = line => line.split('|').slice(1, -1).map(cell => cell.trim())
  const rows = []
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith('|')) break
    rows.push(cells(line))
  }
  return { head: cells(lines[at]), rows }
}

const assertFilled = ({ head, rows }) => {
  for (const row of rows) {
    assert.equal(row.length, head.length, `「${row[0]}」這一列的欄數跟表頭不同`)
    assert.ok(row.every(cell => cell.length > 0), `「${row[0]}」這一列有空白格`)
  }
}

const LINK = /\]\(https:\/\/[^)\s]+\)/
const DATE = /20\d\d-\d\d-\d\d/

test('#6419 條款表的廠商跟用量盤點的廠商清單一致，每列有官方連結與日期', () => {
  const vendors = tableOf(read('docs/design/USAGE-VENDORS.md'), '廠牌').rows.map(row => row[0])
  const terms = tableOf(section('一、各模型廠商條款'), '廠商')
  assert.deepEqual(terms.rows.map(row => row[0]), vendors)
  assertFilled(terms)
  for (const row of terms.rows) {
    assert.match(row.at(-2), LINK, `${row[0]} 要有官方連結`)
    assert.match(row.at(-1), DATE, `${row[0]} 要有查的日期`)
    if (row[2] === '條文沒寫清楚') assert.match(row[3], /看不出來的.*「/, `${row[0]} 要指出是哪一句看不出來`)
  }
})

test('#6423 手機商店五個問題在兩家商店都有答案與官方連結', () => {
  const text = section('二、手機商店的抽成與規定')
  const stores = tableOf(text, '問題')
  assert.deepEqual(stores.head, ['問題', 'Google Play', 'App Store'])
  for (const word of ['內購', '抽成', '引導', '不提供購買入口', '台灣']) {
    assert.ok(stores.rows.some(row => row[0].includes(word)), `缺「${word}」這一題`)
  }
  assertFilled(stores)
  for (const row of stores.rows) {
    assert.match(row[1], /\]\(https:\/\/support\.google\.com\//, `「${row[0]}」的 Google Play 要有官方連結`)
    assert.match(row[2], /\]\(https:\/\/developer\.apple\.com\//, `「${row[0]}」的 App Store 要有官方連結`)
  }
  assert.match(text, /查的日期都是 20\d\d-\d\d-\d\d/)
})

const IDLE_SOURCES = {
  在線回報: [/PRESENCE_EVERY_MS: u64 = 60_000/, 60],
  帳號與額度回報: [/let every = std::time::Duration::from_secs\(300\)/, 300],
  取帳號切換指令: [/INCOMING_EVERY: Duration = Duration::from_secs\(60\)/, 60],
  查遠端密碼請求: [/sleep\(Duration::from_secs\(60\)\)/, 60],
  查手機核准的終端請求: [/IDLE_POLL_INTERVAL_SECS: u64 = 60/, 60],
  查觀看請求: [/POLL_INTERVAL_SECS: u64 = 30/, 30],
  橋補拉信: [/env_u64\("ASN_RELAY_POLL_MS", 120_000\)/, 120],
  橋回報名單: [/env_u64\("ASN_ROSTER_MS", 60_000\)/, 60],
  畫面補拉信: [/pollMs = 120_000/, 120],
  '畫面讀名單（看不到時）': [/ROSTER_HIDDEN_MS = 5 \* 60_000/, 300],
  '畫面讀群組（看不到時）': [/roomsPace = createPacedQuery\(.*hiddenMs: 5 \* 60_000/, 300],
  '畫面讀啟動設定（看不到時）': [/LAUNCHERS_HIDDEN_POLL_MS = 300_000/, 300],
}
const LIMIT_SOURCES = [
  ['supabase/functions/_shared/attachments.ts', /\bQUOTA_BYTES = 500 \* 1024 \* 1024[\s\S]*AI_QUOTA_BYTES: number \| null = 300 \* 1024 \* 1024/],
  ['supabase/migrations/20261020000500_attachments.sql', /interval '30 days'/],
  ['supabase/migrations/20261020000400_relay_purge_90d.sql', /interval '90 days'/],
  ['supabase/migrations/20261221400000_limit_tables.sql', /\('node_cap_total', 40\), \('node_cap_cloud', 30\)/],
  ['supabase/functions/_shared/tts.ts', /TTS_PER_MINUTE = 12\b[\s\S]*TTS_PER_HOUR = 120\b/],
]
const numberOf = text => Number(text.replaceAll(',', '').match(/[\d.]+/)[0])

test('#6427 成本估算的輪詢間隔跟程式一致，每天次數算得出來', () => {
  const idle = tableOf(section('三、免費版成本估算'), '定時工作')
  assert.deepEqual(idle.rows.map(row => row[0]), Object.keys(IDLE_SOURCES))
  let total = 0
  for (const [name, seconds, perDay, where] of idle.rows) {
    const [pattern, expected] = IDLE_SOURCES[name]
    assert.ok(pattern.test(read(where.replaceAll('`', ''))), `「${name}」的間隔在程式裡變了，成本要重算`)
    assert.equal(Number(seconds), expected)
    assert.equal(Number(perDay), 86_400 / expected)
    total += Number(perDay)
  }
  assert.ok(section('三、免費版成本估算').includes(`每天 ${total.toLocaleString('en-US')} 次`), `合計應為 ${total}`)
})

test('#6427 成本估算的合計等於各項相加，引用的限制跟程式一致', () => {
  const text = section('三、免費版成本估算')
  const cost = tableOf(text, '成本來源')
  assertFilled(cost)
  const money = ['函式呼叫', '入口轉發（Workers）', '附件儲存', '流出流量', '資料庫容量', '即時連線與訊息', '推播', '月費底']
  for (const column of [1, 2]) {
    const of = item => numberOf(cost.rows.find(row => row[0] === item)[column])
    const sum = money.reduce((all, item) => all + of(item), 0)
    assert.equal(sum.toFixed(2), of('合計').toFixed(2))
  }
  for (const row of tableOf(text, '項目').rows) assert.match(row[3], LINK, `「${row[0]}」要有官方連結`)
  for (const [path, pattern] of LIMIT_SOURCES) {
    assert.ok(text.includes(`\`${path}\``), `文件要寫出限制的來源 ${path}`)
    assert.ok(pattern.test(read(path)), `${path} 的限制變了，成本要重算`)
  }
})

test('#6431 市場價格 5 到 8 個產品，每列有官方連結與日期，並排母單草案', () => {
  const prices = tableOf(section('四、市場價格'), '產品')
  assertFilled(prices)
  const products = prices.rows.filter(row => !row[0].startsWith('ASN'))
  assert.ok(products.length >= 5 && products.length <= 8, `現在有 ${products.length} 個產品`)
  assert.equal(prices.rows.length - products.length, 1)
  for (const row of prices.rows) {
    assert.match(row.at(-2), LINK, `${row[0]} 要有官方連結`)
    assert.match(row.at(-1), DATE, `${row[0]} 要有查的日期`)
  }
})

test('#6435 金流商比較每格都有答案或未確認，三類都有，查得到的附官方連結', () => {
  const text = section('五、金流商')
  const providers = tableOf(text, '類別')
  assertFilled(providers)
  for (const kind of ['台灣本地', '國際訂閱', '代為銷售']) assert.ok(providers.rows.some(row => row[0] === kind), `缺「${kind}」這一類`)
  for (const row of providers.rows) assert.match(row.join('|'), LINK, `${row[1]} 要有官方連結`)
  assert.match(text, /不做手動收款（#6454），所以不列/)
  assert.match(text, /查的日期都是 20\d\d-\d\d-\d\d/)
})

const DRAFT_FEATURES = ['自己的設備與夥伴', '加好友聊天', '小群組', '被邀請的客人', '客戶入口', '更多外部成員', '紀錄與檔案長期保存', '每人用量上限與報表', '多位管理員', '交辦與審核紀錄', '統一管理設備']

test('#6438 草案每項功能一列、沒有空白格，寫到的檔案都在', () => {
  const text = section('六、方案功能對照')
  const features = tableOf(text, '功能')
  assert.deepEqual(features.rows.map(row => row[0]), DRAFT_FEATURES)
  assertFilled(features)
  assertFilled(tableOf(text, '上限'))
  const paths = [...new Set([...text.matchAll(/`((?:app|supabase|site_liff)\/[^`\s]+)`/g)].map(match => match[1]))]
  assert.ok(paths.length > 10)
  for (const path of paths) assert.ok(existsSync(new URL(`../../../${path}`, import.meta.url)), `找不到 ${path}`)
})

test('#6438 對照表寫的現況跟程式一致：數字、五項上限的單、後台還沒有方案資料', () => {
  const facts = [
    ['supabase/migrations/20261023170000_groups_p1a_schema.sql', /member_cap integer not null default 30/],
    ['supabase/migrations/20261222100000_invite_cards.sql', /c\.humans >= 10/],
    ['supabase/functions/_shared/card_quota.ts', /ASK_CARDS_DEFAULT = 10;[\s\S]*EXEC_CARDS_DEFAULT = 3;/],
    ['supabase/migrations/20261223520000_card_wake_reset.sql', /interval '1 hour'\) >= 10[\s\S]*interval '1 hour'\) >= 30/],
  ]
  for (const [path, pattern] of facts) assert.ok(pattern.test(read(path)), `${path} 的數字變了，對照表要更新`)
  const folder = new URL('../../../supabase/migrations/', import.meta.url)
  const billing = /create table (?:if not exists )?relay\.\w*(?:plan|subscription|billing|payment|invoice)\w*|alter table relay\.(?:tenants|nodes)\s+add column (?:if not exists )?(?:plan|tier|subscription)\w*/i
  const found = readdirSync(folder).filter(name => name.endsWith('.sql') && billing.test(readFileSync(new URL(name, folder), 'utf8')))
  assert.deepEqual(found, [], '後台已經有方案資料，「後台有沒有這個帳號是什麼方案」那一段要更新')
})
