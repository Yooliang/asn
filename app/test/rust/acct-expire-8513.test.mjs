import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

test('#8513 這台留著等確認的時間比後台作廢的早到，至少早半分鐘', () => {
  const dir = 'supabase/migrations'
  const last = fs.readdirSync(path.join(ROOT, dir)).sort().map(f => read(`${dir}/${f}`))
    .flatMap(sql => [...sql.matchAll(/function public\.(?:irori|asn)_relay_acct_expire\(\)[\s\S]*?as \$function\$([\s\S]*?)\$function\$/gi)].map(m => m[1])).filter(body => body.includes('account_switches')).at(-1)
  const backend = Number(/status = 'taken' and taken_at <= now\(\) - interval '(\d+) minutes'/.exec(last)?.[1]) * 60
  const [, a, b] = /const ENTRY_TTL: Duration = Duration::from_secs\((\d+) \* (\d+)\);/.exec(read('app/src-tauri/src/accounts/acct_remote.rs'))
  assert.ok(backend > 0)
  assert.ok(Number(a) * Number(b) <= backend - 30, `這台 ${a * b} 秒，後台 ${backend} 秒`)
})
