import test from 'node:test'
import assert from 'node:assert/strict'
import { SUSPENDED_CODE, SUSPENDED_TEXT, isSuspended } from '../../ui/lib/notice/plain-errors.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { makeHost, setHost } from '../../ui/lib/core/host.mjs'
import { invoke } from '../../ui/lib/core/tauri.mjs'
import { connReason } from '../../ui/lib/core/conn-reason.mjs'
import { acctErrorText } from '../../ui/lib/account/acct-error.mjs'
import { looksLikeLoginLost } from '../../ui/lib/account/relogin-bar.mjs'
import { switchFailReason } from '../../ui/lib/account/switch-result.mjs'
import { friendlyAvatarError } from '../../ui/lib/avatar/avatar.mjs'
import { isAuthDenied, launchersErrorText } from '../../ui/lib/launch/launcher-poll.mjs'
import { launchCancelErrorText, launchErrorText } from '../../ui/lib/mobile/mobile-launch.mjs'
import { roomErrorText } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { setupErrorText } from '../../ui/lib/mobile/mobile-setup.mjs'
import { errorText as secretErrorText } from '../../ui/lib/notice/secret-ask.mjs'
import { pasteErrorText } from '../../ui/lib/notice/login-code-ask.mjs'
import { isRetryUseless, opErrorText } from '../../ui/lib/partner/partner-ops.mjs'
import { groupErrorText } from '../../ui/lib/rooms/groups.mjs'
import { errorText as termErrorText } from '../../ui/lib/term/term-ask.mjs'

const said = []
console.warn = (...a) => said.push(a.join(' '))
let raw = ''
setHost(makeHost({ core: { invoke: async () => { throw raw } } }))
const web = createBackend({ base: 'https://relay.test', session: { signedIn: () => true, token: () => 't', deviceId: () => 'd' }, log: () => {}, fetchFn: async () => new Response('{"error":"tenant_inactive"}', { status: 403 }) })
const fails = async text => { raw = text; try { await invoke('relay_list'); return null } catch (e) { return e } }

test('_8211_桌面與手機的金鑰碰到帳號停用：出口給的代號和那句話跟網頁一樣，原文留在記錄', async () => {
  const { message: WEB_TEXT, code: WEB_CODE } = await web.call('list').catch(e => e)
  for (const text of ['list HTTP 401 tenant_inactive', 'account_bootstrap HTTP 403 tenant_inactive', '照片上傳失敗：attach_init HTTP 401 tenant_inactive', `[rename:failed] ${SUSPENDED_TEXT}`]) {
    const e = await fails(text)
    assert.deepEqual([e.message, e.code], [WEB_TEXT, WEB_CODE], text)
    assert.ok(said.some(s => s.includes(text)), text)
  }
  assert.deepEqual([SUSPENDED_TEXT, SUSPENDED_CODE], [WEB_TEXT, WEB_CODE])
})

test('_8211_金鑰不認得、被移除、沒登入：照舊，不說成停用', async () => {
  for (const text of ['list HTTP 401 unauthorized', 'list HTTP 401 unauthorized key=revoked', '[auth:signed_out] 尚未登入', 'send HTTP 400 bad_request:tenant_inactive_x']) {
    const e = await fails(text)
    assert.notEqual(e.code, SUSPENDED_CODE, text)
    assert.equal(isSuspended(e), false, text)
  }
  assert.match(connReason(await fails('list HTTP 401 unauthorized')), /重新登入/)
})

test('_8211_帳號停用時每個畫面都說停用，不叫人重新登入、不說金鑰被移除', async () => {
  const e = await fails('list HTTP 401 tenant_inactive')
  for (const [where, text] of Object.entries({
    名單與收信: connReason(e), 切換帳號: acctErrorText(e), 切換結果: switchFailReason({ error: e }), 大頭貼: friendlyAvatarError(e.message), 開新夥伴的電腦: launchersErrorText(e), 開新夥伴: launchErrorText(e),
    取消開窗: launchCancelErrorText(e), 群組發言: roomErrorText(e), 群組操作: groupErrorText(e), 遠端安裝: setupErrorText(e), 要密碼: secretErrorText(e), 貼登入碼: pasteErrorText(e), 終端確認: termErrorText(e), 夥伴操作: opErrorText(e),
  })) {
    assert.ok(text.includes(SUSPENDED_TEXT), `${where}：${text}`)
    assert.doesNotMatch(text, /登入|移除/, where)
  }
  assert.equal(looksLikeLoginLost(e), false, '不跳重新登入')
  assert.equal(isAuthDenied(e), true, '問得慢一點，不要一直打')
  assert.equal(isRetryUseless(e), true, '再按一次也沒用')
})
