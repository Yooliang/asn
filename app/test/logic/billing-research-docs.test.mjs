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
  查遠端密碼請求: [/polls\.due\(poll, Duration::from_secs\(60\)/, 60],
  查手機核准的終端請求: [/IDLE_POLL_INTERVAL_SECS: u64 = 60/, 60],
  查觀看請求: [/POLL_INTERVAL_SECS: u64 = 30/, 30],
  橋補拉信: [/env_u64\("ASN_RELAY_POLL_MS", 120_000\)/, 120],
  橋回報名單: [/env_u64\("ASN_ROSTER_MS", 60_000\)/, 60],
  畫面補拉信: [/pollMs = 120_000/, 120],
  '畫面讀名單（看不到時）': [/ROSTER_HIDDEN_MS = 5 \* 60_000/, 300],
  '畫面讀群組（看不到時）': [/roomsPace = createPacedQuery\(.*hiddenMs: [^}]*listPace\.floor\(5 \* 60_000\)/, 300],
  '畫面讀啟動設定（看不到時）': [/LAUNCHERS_HIDDEN_POLL_MS = 300_000/, 300],
  '畫面查新設備要不要取代舊設備（看不到時）': [/replacePace = createPacedQuery\(.*hiddenMs: [^}]*listPace\.floor\(30 \* 60_000\)/, 1800],
}
const NONE = 0
const SEEN_SOURCES = {
  在線回報: [/PRESENCE_EVERY_MS: u64 = 60_000/, 60, true, 60],
  讀名單: [/rosterMs = 60_000/, 60, true, 300],
  讀群組: [/roomsPace = createPacedQuery\(.*roomFails > 0 \? 60_000 : listPace\.ms\(60_000\)/, 60, true, 300],
  讀啟動設定: [/LAUNCHERS_LIST_POLL_MS = 60_000/, 60, true, 300],
  補拉信: [/pollMs = 120_000/, 120, true, 120],
  查寄出狀態: [/STATUS_POLL_MS = 15_000/, 15, true, NONE],
  拉設備順序: [/PULL_EVERY_MS = 120_000/, 120, true, NONE],
  拉對話釘選: [/PULL_EVERY_MS = 120_000/, 120, true, NONE],
  拉專案: [/PULL_EVERY_MS = 120_000/, 120, true, NONE],
  查密碼請求: [/POLL_MS = 30_000/, 30, false],
  查終端請求: [/POLL_MS = 30_000/, 30, false],
  查遠端更新狀態: [/IDLE_POLL_MS = 300000/, 300, true, NONE],
  查新設備要不要取代舊設備: [/replacePace = createPacedQuery\(.*shownMs: [^}]*: 10 \* 60_000\)/, 600, true, 1800],
}
const PHONE_WIRING = [
  ['app/ui/pages/list/list.js', /useNarrowAsks\(\{\s*reactive, enabled: \(\) => isPhone,/],
  ['app/ui/pages/list/use-narrow-asks.mjs', /if \(enabled\(\)\) \{\s*onVisible\(checkAll\)[\s\S]*setIntervalFn\(\(\) => \{ if \(secretDue\(\)\) void asks\.checkSecrets\(\) \}, asks\.pollMs\.secret\)\s*setIntervalFn\(\(\) => \{ if \(termDue\(\)\) void asks\.checkTermReqs\(\) \}, asks\.pollMs\.term\)/],
  ['app/ui/lib/chat/read-sync.mjs', /READ_VISIBLE_POLL_MS = 15_000/],
  ['app/ui/pages/list/core-roster.mjs', /readPoll: isPhone/],
]
const migrations = readdirSync(new URL('../../../supabase/migrations/', import.meta.url)).filter(name => name.endsWith('.sql')).sort().map(name => [`supabase/migrations/${name}`, read(`supabase/migrations/${name}`)])
const lastSql = pattern => migrations.map(([path, text]) => [path, [...text.matchAll(new RegExp(pattern, 'gi'))].at(-1)]).filter(([, hit]) => hit).map(([path, hit]) => [path, ...hit.slice(1).map(Number)]).at(-1)
const sqlFallback = name => lastSql(`create or replace function relay\\.${name}\\(p_user uuid\\)[\\s\\S]*?,\\s*(\\d+)\\)\\s*\\$function\\$`)?.[1]
const edgeMb = name => {
  const hit = new RegExp(`export const ${name}\\b[^=]*= (\\d+) \\* 1024 \\* 1024;`).exec(read('supabase/functions/_shared/attachments.ts'))
  return hit ? Number(hit[1]) : null
}
const withCommas = n => n.toLocaleString('en-US')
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
  assert.ok(section('三、免費版成本估算').includes(`每天 ${withCommas(total)} 次`), `合計應為 ${total}`)
})

test('#6427 手機與畫面看得到時的每小時次數跟程式一致，沒有漏掉的定時工作', () => {
  const text = section('三、免費版成本估算')
  const seen = tableOf(text, '看得到時的定時工作')
  assertFilled(seen)
  assert.deepEqual(seen.rows.map(row => row[0]), Object.keys(SEEN_SOURCES))
  let phone = 0
  let extra = 0
  for (const [name, seconds, onPhone, onScreen, where] of seen.rows) {
    const [pattern, expected, desk, hidden] = SEEN_SOURCES[name]
    assert.ok(pattern.test(read(where.replaceAll('`', ''))), `「${name}」的間隔在程式裡變了，成本要重算`)
    assert.equal(Number(seconds), expected)
    assert.equal(Number(onPhone), 3600 / expected, `「${name}」手機每小時次數`)
    assert.equal(Number(onScreen), desk ? 3600 / expected - (hidden ? 3600 / hidden : 0) : 0, `「${name}」電腦每小時多的次數`)
    phone += Number(onPhone)
    extra += Number(onScreen)
  }
  assert.ok(text.includes(`合計手機每小時 ${phone} 次，電腦畫面看得到時每小時多 ${extra} 次`), `合計應為 ${phone} 與 ${extra}`)
  const pulls = [...read('app/ui/pages/list/startup-prefs.mjs').matchAll(/(\w+Sync)\.start\(\)/g)].map(match => match[1]).sort()
  assert.deepEqual(pulls, ['devSync', 'pinsSync', 'projectsSync'], '畫面多了或少了一種定時同步，表要跟著改、成本要重算')
  for (const [path, pattern] of PHONE_WIRING) assert.match(read(path), pattern, `${path} 的手機接線變了，每小時次數要重數`)
})

test('#6427 成本表從次數重算：請求、函式呼叫、入口轉發、流量、碰到含量的人數都對得上', () => {
  const text = section('三、免費版成本估算')
  const [idle, phone, extra] = [/每天 ([\d,]+) 次。/, /手機每小時 (\d+) 次/, /每小時多 (\d+) 次/].map(re => numberOf(re.exec(text)[1]))
  const cost = tableOf(text, '成本來源').rows
  const first = tableOf(text, '項目').rows
  const limits = tableOf(text.slice(text.indexOf('### 哪一項最先碰到方案含量')), '項目').rows
  assert.ok(first.length > 5)
  const cell = (rows, name, column) => numberOf((rows.find(row => row[0].startsWith(name)) ?? assert.fail(`少了「${name}」`))[column])
  const people = 100
  const perDay = [idle / 3 + extra * 4 + phone, idle * 2 + extra * 4 + phone]
  perDay.forEach((daily, i) => {
    const column = i + 1
    const month = daily * 30 * people
    const reply = month * 2 / 1e6
    assert.equal(cell(cost, '每人每天請求', column), daily)
    assert.equal(cell(cost, '100 人每月請求', column), Number((month / 1e4).toFixed(1)))
    assert.equal(cell(cost, '函式呼叫', column), Math.ceil((month - 2e6) / 1e6) * 2)
    assert.equal(cell(cost, '入口轉發', column), Number((5 + (month - 1e7) / 1e6 * 0.3).toFixed(2)))
    assert.equal(cell(cost, '流出流量', column), Number((Math.max(0, 200 + reply - 250) * 0.09).toFixed(2)))
    assert.equal(cell(limits, '函式呼叫', column), Math.floor(2e6 / (daily * 30)))
    assert.equal(cell(limits, 'Workers', column), Math.floor(1e7 / (daily * 30)))
    assert.equal(cell(limits, '流出流量', column), Math.floor(250 / (2 + daily * 30 * 2 / 1e6)))
  })
  assert.ok(text.includes(`${withCommas(idle)} ÷ 3 ＋ ${extra} × 4 ＋ ${phone}；重度：${withCommas(idle)} × 2 ＋ ${extra} × 4 ＋ ${phone}`), '算法那一格要跟著改')
  const one = idle * 30 * 2.3 / 1e6
  for (const usd of [one, one * 10, one * 40]) assert.ok(text.includes(`約 ${usd.toFixed(2)} 美元`), `一台電腦的成本應為 ${usd.toFixed(2)}`)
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
  const total = edgeMb('QUOTA_BYTES') ?? sqlFallback('attach_mb_total')
  const ai = edgeMb('AI_QUOTA_BYTES') ?? sqlFallback('attach_mb_ai')
  const keep = sqlFallback('attach_keep_days') ?? lastSql("expires_at timestamptz not null default \\(now\\(\\) \\+ interval '(\\d+) days'\\)")[1]
  const [purgeAt, purge] = lastSql("cron\\.schedule\\('relay-purge-90d'[\\s\\S]*?interval '(\\d+) days'")
  const [capAt, nodes, cloud] = lastSql("\\('node_cap_total', (\\d+)\\), \\('node_cap_cloud', (\\d+)\\)")
  const [, minute, hour] = /TTS_PER_MINUTE = (\d+);[\s\S]*TTS_PER_HOUR = (\d+);/.exec(read('supabase/functions/_shared/tts.ts'))
  const facts = [`附件每台設備 ${total} MB、其中 AI ${ai} MB`, `附件 ${keep} 天`, `訊息 ${purge} 天（\`${purgeAt}\`）`, `設備 ${nodes} 台、其中雲端代理 ${cloud}（\`${capAt}\`）`, `念出每分鐘 ${minute} 次、每小時 ${hour} 次`]
  for (const fact of facts) assert.ok(text.includes(fact), `限制變了，成本要重算：${fact}`)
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
  const [memberAt, members] = lastSql('member_cap (?:integer not null|set) default (\\d+)')
  const [humanAt, humans] = lastSql('\\bc\\.humans >= (\\d+)')
  const [wakeAt, here, across] = lastSql("not w\\.card and w\\.at > now\\(\\) - interval '1 hour'\\) >= (\\d+)[\\s\\S]{0,200}?interval '1 hour'\\) >= (\\d+)")
  const [, ask, exec] = /ASK_CARDS_DEFAULT = (\d+);[\s\S]*EXEC_CARDS_DEFAULT = (\d+);/.exec(read('supabase/functions/_shared/card_quota.ts'))
  const text = section('六、方案功能對照')
  const facts = [`每個群組預設最多 ${members} 個成員、真人最多 ${humans} 位（\`${memberAt}\`、\`${humanAt}\`）`, `詢問卡 ${ask} 張、執行卡 ${exec} 張`, `每群每小時 ${here} 次、跨群 ${across} 次（\`${wakeAt}\`）`]
  for (const fact of facts) assert.ok(text.includes(fact), `數字或最新的定義變了，對照表要更新：${fact}`)
  assert.doesNotMatch(read('supabase/functions/_shared/groups.ts'), /MEMBER_PERMS|memberPermCheck/, '邀請又分級別了，「被邀請的客人」那一列要更新')
  const word = '(?:[a-z0-9]+_)*(?:plan|tier|subscription|billing|payment|invoice)s?(?:_[a-z0-9]+)*'
  const billing = new RegExp(`create table (?:if not exists )?relay\\.${word}\\s*\\(|alter table relay\\.(?:tenants|nodes)\\s+add column (?:if not exists )?${word}\\s`, 'i')
  assert.ok(billing.test('create table relay.account_tiers (') && !billing.test('create table relay.partner_explanations ('), '方案資料表的比對寫壞了')
  const found = migrations.filter(([, sql]) => billing.test(sql)).map(([path]) => path)
  assert.deepEqual(found, [], '後台已經有方案資料，「後台有沒有這個帳號是什麼方案」那一段要更新')
})
