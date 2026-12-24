// #2814：「尚未登入」「還沒下載」改認錯誤代號。上游改中文措辭，畫面分流不能跟著壞
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSignedOut, isSttMissing, quotaShareErrorText } from '../../ui/lib/notice/plain-errors.mjs'
import { opErrorText } from '../../ui/lib/partner/partner-ops.mjs'
import { roomErrorText } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { launchErrorText } from '../../ui/lib/mobile/mobile-launch.mjs'
import { groupErrorText } from '../../ui/lib/rooms/groups.mjs'
import { launchersErrorText } from '../../ui/lib/launch/launcher-poll.mjs'
import { readSyncSignedOut } from '../../ui/lib/chat/read-sync.mjs'
import { looksLikeLoginLost } from '../../ui/lib/account/relogin-bar.mjs'
import { setupErrorText } from '../../ui/lib/mobile/mobile-setup.mjs'
import { loginErrorText } from '../../ui/lib/mobile/mobile-device-login.mjs'
import { errorText as secretText } from '../../ui/lib/notice/secret-ask.mjs'
import { errorText as termText } from '../../ui/lib/term/term-ask.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { runSince } from '../../ui/lib/usage/usage-since.mjs'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const coded = (code, message) => Object.assign(new Error(message), { code })
const REWORDED = coded('auth:signed_out', '請先完成帳號驗證')
const OTHER = new Error('別的錯誤')

test('沒登入：措辭改了，每個分流仍認得', () => {
  for (const f of [isSignedOut, readSyncSignedOut, looksLikeLoginLost]) {
    assert.equal(f(REWORDED), true)
    assert.equal(f(OTHER), false)
    assert.equal(f('尚未登入，沒帶代號的舊字串'), true)
  }
  for (const f of [opErrorText, roomErrorText, launchErrorText, groupErrorText, launchersErrorText, setupErrorText, loginErrorText, secretText, termText]) {
    assert.equal(f(REWORDED), f(new Error('尚未登入')), f.name)
    assert.notEqual(f(REWORDED), f(OTHER), f.name)
  }
  const text = { failLogin: 'L', failShare: 'S' }
  assert.equal(quotaShareErrorText(REWORDED, text), 'L')
})

test('沒登入：重新起算也認代號', async () => {
  const run = e => runSince({ api: { partnerUsageSince: async () => { throw e } }, friend: { node: 'n', partnerId: 'p' }, log: () => {} })
  assert.equal((await run(REWORDED)).text, (await run(new Error('尚未登入'))).text)
  assert.notEqual((await run(REWORDED)).text, (await run(OTHER)).text)
})

test('語音辨識沒下載：認代號', () => {
  assert.equal(isSttMissing(coded('stt:not_downloaded', '語音元件缺少')), true)
  assert.equal(isSttMissing(OTHER), false)
})

const APP = fileURLToPath(new URL('../../', import.meta.url))
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(x => (x.isDirectory() ? (x.name === 'vendor' ? [] : walk(join(d, x.name))) : [join(d, x.name)]))
const prodOf = f => (f.endsWith('.rs') ? rustProd(readFileSync(f, 'utf8').replaceAll('\r\n', '\n')) : readFileSync(f, 'utf8').replaceAll('\r\n', '\n'))
const offenders = (dir, ext, re, allow) => walk(join(APP, dir))
  .filter(f => ext.test(f) && !/tests?\.rs$|[\\/]tests[\\/]/.test(f))
  .map(f => [relative(APP, f).replaceAll('\\', '/'), prodOf(f)])
  .filter(([f, t]) => !allow.includes(f) && t.split('\n').some(l => !l.trim().startsWith('//') && re.test(l)))
  .map(([f]) => f)

test('守門：Rust 的這兩類錯誤都帶代號', () => {
  assert.deepEqual(offenders('src-tauri/src', /\.rs$/, /"尚未登入/, ['src-tauri/src/bridge/engines/golden.rs', 'src-tauri/src/bridge/engines/acp_policy.rs']), [])
  assert.deepEqual(offenders('src-tauri/src', /\.rs$/, /"(\[stt:not_downloaded\] )?還沒下載語音/, ['src-tauri/src/util/err_code.rs']), [])
})

test('守門：畫面不自己比對這兩句', () => {
  assert.deepEqual(offenders('ui', /\.m?js$/, /\/[^/\n]*(尚未登入|還沒下載)[^/\n]*\/\.test|(includes|startsWith)\(['"](尚未登入|還沒下載)|\['(尚未登入|還沒下載)'/, ['ui/lib/notice/plain-errors.mjs']), [])
})

test('守門名單的別名指到被測的那一支：tqError 是 term-ask 的 errorText', () => {
  assert.match(jsSource('ui/lib/notice/ask-sheets.mjs'), /errorText as termErrorText[^}]*\}\s*from '\.\.\/term\/term-ask\.mjs'/)
  assert.match(jsSource('ui/lib/mobile/mobile-device-login.mjs'), /export const loginErrorText = e => setupErrorText\(e\)/)
})

test('守門：分流函式收整個錯誤，不收 message', () => {
  const re = /\b(opErrorText|roomErrorText|launchErrorText|groupErrorText|launchersErrorText|setupErrorText|secretError|secretErrorText|pqError|tqError|termErrorText|loginErrorText|readSyncSignedOut|looksLikeLoginLost|isSignedOut|isSttMissing|quotaShareErrorText|noteError)\([^()]*\??\.message\b/
  assert.deepEqual(offenders('ui', /\.m?js$/, re, []), [])
})
