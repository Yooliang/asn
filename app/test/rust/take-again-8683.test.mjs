import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LAUNCH_GIVE_UP_MS } from '../../ui/lib/mobile/mobile-launch.mjs'
import { OP_GIVE_UP_MS } from '../../ui/lib/partner/partner-ops.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
const last = fn => {
  const dir = 'supabase/migrations'
  return fs.readdirSync(path.join(ROOT, dir)).sort().flatMap(f => [...read(`${dir}/${f}`).matchAll(new RegExp(`replace function public\\.${fn}\\([\\s\\S]*?\\$function\\$([\\s\\S]*?)\\$function\\$`, 'gi'))].map(m => m[1])).at(-1)
}
const tooLate = Number(/const TOO_LATE_SEC: u64 = (\d+);/.exec(read('app/src-tauri/src/util/handed.rs'))[1])

test('#8683 電腦不收的時間比畫面放棄的早：畫面說沒成功之後，電腦不會才開始做', () => {
  assert.ok(tooLate >= 120, '後台兩分鐘內取走的都算數')
  assert.ok(tooLate * 1000 < Math.min(LAUNCH_GIVE_UP_MS, OP_GIVE_UP_MS))
})

test('#8683 後台放開名字比電腦最晚的第一次回報晚：還在開的不會被說沒成功', () => {
  const confirm = Number(/WINDOW_CONFIRM_MS: u64 = ([\d_]+);/.exec(read('app/src-tauri/src/bridge/launcher/hints.rs'))[1].replaceAll('_', '')) / 1000
  const shown = Number(/x\.status = 'taken' and x\.created_at <= now\(\) - interval '(\d+) minutes'/.exec(last('asn_relay_launchers'))[1]) * 60
  const free = Number(/status in \('pending', 'taken'\) and created_at > now\(\) - interval '(\d+) minutes'/.exec(last('asn_relay_launch'))[1]) * 60
  assert.equal(shown, free, '畫面說沒成功的同時就能再開')
  assert.ok(shown >= tooLate + confirm + 60, `後台 ${shown} 秒，電腦最晚 ${tooLate + confirm} 秒`)
})
