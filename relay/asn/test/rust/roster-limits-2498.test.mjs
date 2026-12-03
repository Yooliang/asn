// #2498 守門：電腦端上傳名單前的長度上限，要和後台 asn_relay_roster 逐筆檢查的上限一致。
// 由來：後台只要有一筆名字／status／cwd_label 超長就整份拒收，這台所有夥伴從手機消失。電腦端自己先濾名字、截斷 status／cwd_label，
// 數字寫在 relay/asn/src-tauri/src/bridge/roster.rs（ROSTER_*_MAX）；後台改了上限，這支就紅，提醒這邊一起改。
// 標準答案從 supabase/migrations 讀（asn_relay_roster 最新的那一版定義），不在測試裡手抄。
// 跑法：在 relay/asn 底下 node --test test/rust/roster-limits-2498.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
const MIG_DIR = path.join(REPO, 'supabase/migrations')
const ROSTER_RS = path.join(REPO, 'relay/asn/src-tauri/src/bridge/roster.rs')
const read = p => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')

// 後台逐筆檢查的寫法有兩種（舊：`a->>'name'` not between 1 and N；新：`a.v->>'name'` > N），兩種都認
const PATTERNS = {
  name: [/char_length\(a(?:\.v)?->>'name'\)\s+not\s+between\s+1\s+and\s+(\d+)/i, /char_length\(a(?:\.v)?->>'name'\)\s*>\s*(\d+)/i],
  status: [/char_length\(coalesce\(a(?:\.v)?->>'status',\s*''\)\)\s*>\s*(\d+)/i],
  cwd_label: [/char_length\(coalesce\(a(?:\.v)?->>'cwd_label',\s*''\)\)\s*>\s*(\d+)/i],
}

/** 從文字取出三個上限；任何一個找不到就丟錯（不回預設值） */
export function limitsFrom(sql) {
  const out = {}
  for (const [k, pats] of Object.entries(PATTERNS)) {
    const hit = pats.map(p => sql.match(p)).find(Boolean)
    assert.ok(hit, `後台定義裡找不到 ${k} 的長度檢查`)
    out[k] = Number(hit[1])
  }
  return out
}

/** 定義 asn_relay_roster 的 migration 裡，檔名排序最後的那一份＝目前有效的定義 */
function latestRosterMigration() {
  const files = fs.readdirSync(MIG_DIR).filter(f => f.endsWith('.sql')).sort()
  const defs = files.filter(f => {
    const s = read(path.join(MIG_DIR, f))
    return /function\s+public\.asn_relay_roster\s*\(/i.test(s) && /char_length\(/i.test(s)
  })
  assert.ok(defs.length > 0, '找不到定義 asn_relay_roster 的 migration')
  return defs[defs.length - 1]
}

function rustLimits(src) {
  const get = n => {
    const m = src.match(new RegExp(`pub const ${n}: usize = (\\d+);`))
    assert.ok(m, `roster.rs 找不到常數 ${n}`)
    return Number(m[1])
  }
  return { name: get('ROSTER_NAME_MAX'), status: get('ROSTER_STATUS_MAX'), cwd_label: get('ROSTER_CWD_LABEL_MAX') }
}

test('#2498 電腦端名單上限（名字／status／cwd_label）等於後台最新定義', () => {
  const file = latestRosterMigration()
  const back = limitsFrom(read(path.join(MIG_DIR, file)))
  const mine = rustLimits(read(ROSTER_RS))
  assert.deepEqual(mine, back, `電腦端 roster.rs 的 ROSTER_*_MAX 要和 ${file} 一致；後台改上限時兩邊同一張 PR 一起改`)
})

test('#2498 還原驗證：後台數字被改掉、或電腦端數字改錯，這支會紅', () => {
  const sql = read(path.join(MIG_DIR, latestRosterMigration()))
  const rs = read(ROSTER_RS)
  const back = limitsFrom(sql)
  const mine = rustLimits(rs)
  const tweakedBack = limitsFrom(sql.replace(/(char_length\(coalesce\(a(?:\.v)?->>'status',\s*''\)\)\s*>\s*)\d+/i, (_, head) => `${head}999`))
  assert.notDeepEqual(tweakedBack, mine)
  const tweakedMine = rustLimits(rs.replace(/(pub const ROSTER_NAME_MAX: usize = )\d+;/, (_, head) => `${head}99;`))
  assert.notDeepEqual(tweakedMine, back)
})
