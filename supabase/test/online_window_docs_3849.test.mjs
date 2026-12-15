import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const root = new URL('../../', import.meta.url)
const rd = p => fs.readFileSync(new URL(p, root), 'utf8')

function onlineWindowMinutes() {
  const dir = 'supabase/migrations/'
  const defs = fs.readdirSync(new URL(dir, root)).filter(f => f.endsWith('.sql')).sort()
    .map(f => rd(dir + f)).filter(sql => /create or replace function relay\.online_window\(\)/.test(sql))
  const body = /function relay\.online_window\(\)[\s\S]*?select interval '(\d+) minutes'/.exec(defs.at(-1) ?? '')
  return body ? Number(body[1]) : null
}

const PHRASES = {
  'site_official/public/skill/asn-cloud-agent.md': [
    /\*\*(\d+) 分鐘內有呼叫就算在線\*\*/,
    /`agents` 只含 (\d+) 分鐘內有回報的/,
    /超過 (\d+) 分鐘沒回報，名單上就看不到你的視窗/,
    /同時是心跳：(\d+) 分鐘內有呼叫才算在線/,
    /輪詢間隔要在 (\d+) 分鐘內，名單上才會一直是在線/,
  ],
  'docs/skill/SKILL.md': [
    /(\d+) 分鐘內有呼叫過就顯示 online/,
    /(\d+) 分鐘內有回報過的才會列出來/,
  ],
  'docs/ARCHITECTURE.md': [/(\d+) 分鐘內有呼叫過算在線/],
  'docs/relay/DESIGN.md': [/`online`＝(\d+) 分鐘內有呼叫過/],
  'docs/design/ONBOARDING.md': [/也是心跳，(\d+) 分鐘內有呼叫算在線/],
  'docs/design/PARTNER-ID.md': [
    /沒有同名且 (\d+) 分鐘內回報過的在線視窗/,
    /前任的視窗 (\d+) 分鐘內還在名單上/,
  ],
  'docs/design/ACCOUNT-ME.md': [
    /\*\*(\d+) 分鐘內有回報在線\*\*/,
    /「(\d+) 分鐘內有回報在線」/,
  ],
  'docs/design/ANDROID.md': [/扇出回信若這支手機超過 (\d+) 分鐘沒回報在線/],
  'docs/design/WEZTERM.md': [/目標名字 (\d+) 分鐘內要在名單上/],
  'docs/design/PARTNER-OPS.md': [
    /（(\d+) 分鐘內在線回 `already_online`/,
    /名單 (\d+) 分鐘內有回報，否則 `device_offline`/,
    /目標名字 (\d+) 分鐘內在名單上/,
  ],
}

test('#3849 讀得到資料庫現行的在線門檻 relay.online_window()', () => {
  const n = onlineWindowMinutes()
  assert.ok(Number.isInteger(n) && n > 0, "最新一版 relay.online_window() 要寫成「select interval 'N minutes'」")
})

test('#3849 文件與技能裡講在線判定的分鐘數，和 relay.online_window() 一致', () => {
  const n = onlineWindowMinutes()
  const wrong = []
  for (const [file, phrases] of Object.entries(PHRASES)) {
    const text = rd(file)
    for (const re of phrases) {
      const all = [...text.matchAll(new RegExp(re.source, 'g'))]
      if (!all.length) wrong.push(`${file}：找不到 ${re.source}（改了文字就同步改這支測試）`)
      for (const m of all) if (Number(m[1]) !== n) wrong.push(`${file}：寫 ${m[1]} 分鐘，資料庫是 ${n} 分鐘：${m[0]}`)
    }
  }
  assert.deepEqual(wrong, [])
})
