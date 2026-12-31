import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const SHARED = 'supabase/functions/_shared'
const RELAY = 'supabase/functions/relay/index.ts'
const PLACES = ['supabase/functions', 'supabase/migrations', 'supabase/oneoff', 'cloudflare', 'shared']

const RULES = [
  { what: '手機推播的網址', find: /fcm\.googleapis\.com/, only: [`${SHARED}/push_fcm.ts`], go: 'push_ctl.ts 的 notifyPush' },
  { what: '手機推播的權限範圍', find: /auth\/firebase\.messaging/, only: [`${SHARED}/push_fcm.ts`], go: 'push_ctl.ts 的 notifyPush' },
  { what: 'LINE 推播的網址', find: /api\.line\.me\/v2\/bot\/message/, only: [`${SHARED}/line_push.ts`], go: 'line_push.ts 的 linePushAfterPost' },
  { what: '建立手機推播的用戶端', find: /\bcreateFcm\b/, only: [`${SHARED}/push_fcm.ts`, RELAY], go: 'relay/index.ts 建好的那一個，經 deps 傳進來' },
  { what: '直接送手機推播', find: /\bfcm\s*[!?]?\s*\.\s*send\b/, only: [`${SHARED}/push_ctl.ts`], go: 'push_ctl.ts 的 notifyPush' },
]

const isTest = name => /(_test\.ts|\.test\.m?js)$/.test(name)
const isCode = name => /\.(ts|js|mjs|sql)$/.test(name) && !isTest(name)

function readAll(places) {
  const out = {}
  const walk = rel => {
    for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      if (e.name === 'node_modules') continue
      if (e.isDirectory()) walk(`${rel}/${e.name}`)
      else if (isCode(e.name)) out[`${rel}/${e.name}`] = fs.readFileSync(path.join(ROOT, rel, e.name), 'utf8')
    }
  }
  places.forEach(walk)
  return out
}

const strays = files => RULES.flatMap(r => Object.entries(files)
  .filter(([file, text]) => r.find.test(text) && !r.only.includes(file))
  .map(([file]) => `${file}：${r.what}，要改走 ${r.go}`))

const real = readAll(PLACES)

test('#1920 後台的手機推播和 LINE 推播各只有一支檔對外送，別的檔不自己打', () => {
  assert.deepEqual(strays(real), [])
})

test('#1920 掃描器沒瞎：每一條在該出現的檔都找得到，掃的地方也都有檔', () => {
  for (const r of RULES) for (const file of r.only) assert.match(real[file] ?? '', r.find, `${file} 找不到「${r.what}」：檔案搬家或換寫法了，這支守門要跟著改`)
  for (const place of PLACES) assert.ok(Object.keys(real).some(f => f.startsWith(`${place}/`)), place)
})

test('#1920 還原驗證（假資料）：另外寫一份就點名是哪個檔、該走哪裡', () => {
  const at = `${SHARED}/new_push.ts`
  const cases = {
    'await fetch("https://fcm.googleapis.com/v1/projects/x/messages:send")': /手機推播的網址.*notifyPush/,
    'const scope = "https://www.googleapis.com/auth/firebase.messaging"': /權限範圍/,
    'await fetch("https://api.line.me/v2/bot/message/multicast")': /LINE 推播的網址.*linePushAfterPost/,
    'const fcm = createFcm(env)': /建立手機推播的用戶端/,
    'await deps.fcm!.send(token)': /直接送手機推播/,
    'await fcm?.send(token)': /直接送手機推播/,
  }
  for (const [text, why] of Object.entries(cases)) {
    const got = strays({ [at]: text })
    assert.equal(got.length, 1, text)
    assert.match(got[0], why)
    assert.ok(got[0].startsWith(at))
  }
  assert.deepEqual(strays({ [at]: 'await notifyPush(deps, "owner_mail", node, id)\nconst u = "https://api.line.me/oauth2/v2.1/verify"' }), [])
  assert.equal(isCode('push_fcm_test.ts') || isCode('a.test.mjs'), false)
})
