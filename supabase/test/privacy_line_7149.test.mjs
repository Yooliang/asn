import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = p => readFileSync(path.join(root, p), 'utf8')
const page = read('site_official/public/privacy.html')
const text = page.replace(/<[^>]+>/g, '')
const dir = 'supabase/migrations'
const sql = readdirSync(path.join(root, dir)).filter(f => f.endsWith('.sql')).sort().map(f => read(`${dir}/${f}`))

const lineTables = [...new Set(sql.flatMap(s => [...s.matchAll(/create table (?:if not exists )?relay\.(line_\w+)/g)].map(m => m[1])))].sort()
const columnsOf = table => {
  const out = new Set()
  for (const s of sql) {
    const made = new RegExp(`create table (?:if not exists )?relay\\.${table} \\(([\\s\\S]*?)\\n\\);`).exec(s)
    if (made) for (const l of made[1].split('\n')) { const c = /^\s*([a-z_]+) (?!key\b)/.exec(l)?.[1]; if (c && c !== 'constraint') out.add(c) }
    for (const a of s.matchAll(new RegExp(`alter table relay\\.${table}\\b([^;]*);`, 'g'))) {
      for (const m of a[1].matchAll(/add column (?:if not exists )?([a-z_]+)/g)) out.add(m[1])
      for (const m of a[1].matchAll(/drop column (?:if exists )?([a-z_]+)/g)) out.delete(m[1])
    }
  }
  return [...out].sort()
}
const lastFn = name => sql.filter(s => s.includes(`create or replace function public.${name}(`)).at(-1) ?? ''

const SAYS = {
  line_identities: {
    line_user_id: 'LINE 給我們的使用者代號', user_id: '對應到你的 ASN 帳號', auth_email: '一個收不到信的內部地址',
    created_at: '第一次與最近一次登入的時間', last_login_at: '第一次與最近一次登入的時間',
    line_name: '最近一次登入帶來的 LINE 顯示名稱', consent_version: '你同意本政策的版本與時間', consent_at: '你同意本政策的版本與時間',
  },
  line_login_hits: { id: '計算一小時內的次數', ip_hash: 'IP 位址與 LINE 使用者代號的雜湊值', line_hash: 'IP 位址與 LINE 使用者代號的雜湊值', at: '超過一小時的就不再使用' },
  line_push_log: { id: '每一則的時間', user_id: 'LINE 通知的紀錄，會在帳號刪除時一併刪除', room_id: '哪個群組的哪一則訊息', seq: '哪個群組的哪一則訊息', prev_seq: '每個群組通知到哪一則', at: '每一則的時間', result: '有沒有傳成功', error: '有沒有傳成功' },
  line_push_state: { room_id: '每個群組通知到哪一則', user_id: 'LINE 通知的紀錄，會在帳號刪除時一併刪除', pushed_seq: '每個群組通知到哪一則', pushed_at: '每個群組通知到哪一則、是什麼時候' },
}

test('#7149 LINE 的每張資料表、每一欄都在隱私權政策裡寫到；多加一張表或一欄沒寫會紅', () => {
  assert.deepEqual(lineTables, Object.keys(SAYS).sort())
  for (const [table, says] of Object.entries(SAYS)) {
    assert.deepEqual(columnsOf(table), Object.keys(says).sort(), `relay.${table} 的欄位變了，隱私權政策要跟著看`)
    for (const [c, s] of Object.entries(says)) assert.ok(text.includes(s), `relay.${table}.${c} 在隱私權政策裡找不到「${s}」`)
  }
})

test('#7149 寫「帳號刪除時一併刪除」的表，資料庫真的跟著帳號刪', () => {
  assert.ok(text.includes('LINE 使用者代號、LINE 顯示名稱、同意與登入時間，以及 LINE 通知的紀錄，會在帳號刪除時一併刪除'))
  for (const t of ['line_identities', 'line_push_log', 'line_push_state']) {
    const made = sql.map(s => new RegExp(`create table (?:if not exists )?relay\\.${t} \\(([\\s\\S]*?)\\n\\);`).exec(s)?.[1]).find(Boolean)
    assert.match(made, /user_id uuid not null references auth\.users \(id\) on delete cascade/, t)
  }
})

test('#7149 LINE 通知的文字、上限、紀錄天數、登入紀錄天數，政策跟程式一樣', () => {
  const push = read('supabase/functions/_shared/line_push.ts')
  const word = /LINE_PUSH_TEXT = "([^"]+)"/.exec(push)[1]
  const max = /LINE_PUSH_DAY_MAX = (\d+)/.exec(push)[1]
  assert.ok(text.includes(`固定文字「${word}」，加上打開那個群組的網址`))
  assert.match(push, /linePushText = \(url: string\) => `\$\{LINE_PUSH_TEXT\}\\n\$\{url\}`/)
  assert.ok(text.includes(`24 小時內最多 ${max} 則`))
  const days = /line_push_log where at < now\(\) - interval '(\d+) days'/.exec(lastFn('asn_relay_line_push_prune'))?.[1]
  assert.ok(text.includes(`有沒有傳成功，保存 ${days} 天`))
  const web = /signed_out_at < now\(\) - interval '(\d+) days'/.exec(lastFn('asn_relay_web_sessions_purge'))?.[1]
  assert.ok(text.includes(`在登出 ${web} 天後刪除`))
})

test('#7149 登入只向 LINE 讀使用者代號與顯示名稱，不收信箱與大頭貼', () => {
  const login = read('supabase/functions/_shared/liff_login.ts')
  const verify = login.slice(login.indexOf('export async function verifyLineIdToken'), login.indexOf('export async function handleLiffLogin'))
  assert.deepEqual([...new Set([...verify.matchAll(/\bj\.(\w+)/g)].map(m => m[1]))].sort(), ['aud', 'exp', 'iss', 'name', 'sub'])
  assert.ok(text.includes('也不會讀取你的 LINE 好友、聊天內容、電子郵件與大頭貼'))
})

test('#7149 沒有信箱的人有另一種確認本人的方式，靠的是每次從 LINE 打開都會更新的登入時間', () => {
  assert.match(lastFn('asn_relay_line_identity_find'), /update relay\.line_identities set last_login_at = now\(\)/)
  const at = page.indexOf('<strong>用 LINE 登入的人</strong>')
  assert.ok(at > page.indexOf('七、你的權利') && at < page.indexOf('八、未成年人'))
  for (const s of ['沒有登入用的電子郵件', '任何一個信箱', '從 LINE 打開一次 ASN', '不需要寄身分證件', '兩次的登入時間都對得上，我們才會處理', '對不上就不處理', '多次對不上時，我們會暫停受理']) assert.ok(text.includes(s), s)
  assert.ok(!text.includes('就確認是你本人'), '不保證認得出本人')
  const steps = read('docs/BACKEND.md').split('用 LINE 登入的人來信要求')[1]?.split('\n\n').slice(0, 2).join('\n') ?? ''
  for (const s of ['彼此隔開幾小時', '前一分鐘先看一次', '早三十分鐘以上', '五分鐘內再看一次', '兩次都符合才算確認', '兩次確認不成功，七天內不再受理']) assert.ok(steps.includes(s), s)
})
