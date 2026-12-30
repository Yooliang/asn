import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { catSummary, normalizeCatKey } from '../../ui/lib/settings/settings-cats.mjs'
import { isNarrow } from '../../ui/lib/roster/merge.mjs'
import { visibleRows } from '../../ui/lib/device/device-order.mjs'
import { rosterAccountCount, rosterView } from '../../ui/lib/account/account-roster.mjs'
import { playUpdateSummary } from '../../ui/lib/update/play-update.mjs'
import { normalizePrefs } from '../../ui/lib/mobile/mobile.mjs'
import { reloadOnly } from '../../ui/parts/update-panel.mjs'

const voice = fs.readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const source = voice.slice(voice.indexOf('const catSub = key =>'), voice.indexOf('const view = computed('))

const ref = value => ({ value })
function listCatSub(isPhone, mobilePrefs) {
  const env = {
    catSummary, normalizeCatKey, isNarrow, visibleRows, rosterAccountCount, rosterView, playUpdateSummary, normalizePrefs, reloadOnly,
    isPhone, isWeb: false, caps: { shellVoice: isPhone },
    phonePrefs: { value: mobilePrefs },
    deviceTree: ref([]),
    selfHasUpload: ref(false),
    showNowPlaying: ref(true),
    accounts: { state: { roster: null, list: [{ email: 'a@example.com' }, { email: 'b@example.com' }], grok: [], codex: null, current: { email: 'a@example.com' } } },
    skin: ref('line'), frame: ref('mac'), dims: {}, win: { width: 390 },
    ui: { mode: 'light', dpMode: 'big', toolbar: 'text', bubble: 'soft' },
    notifyPrefs: ref({}),
    ttsVoices: ref({ enabled: false }),
    phoneVoice: { cfg: () => ({ tts_auto: false, stt_lang: 'zh' }) },
    voiceCfg: { tts_auto: false, stt_lang: 'zh' },
    closeTo: ref('tray'), trayOk: ref(true), autostart: {},
    launchPrefs: { cwdAllow: [] }, autoCheck: ref(true), info: { version: '0.3.0' }, playView: ref(null),
  }
  return new Function(...Object.keys(env), `${source}\nreturn catSub`)(...Object.values(env))
}

test('#3186 l5 手機清單的「提醒與聲音」「外觀」「帳號」列用手機的說法', () => {
  const sub = listCatSub(true, { vibrateMsg: true, vibrateNudge: true })
  assert.match(sub('notify'), /^對方傳震動時震動：開、新訊息輕震：開、自動念：/)
  assert.doesNotMatch(sub('look'), /、/)
  assert.equal(sub('accounts'), '2 個帳號')
  assert.doesNotMatch(sub('me'), /正在聽的歌/)
})

test('#3186 l5 手機震動的開關狀態照手機偏好；沒存過就是震動開、新訊息輕震關', () => {
  assert.match(listCatSub(true, { vibrateMsg: false, vibrateNudge: false })('notify'), /^對方傳震動時震動：關、新訊息輕震：關、/)
  assert.match(listCatSub(true, undefined)('notify'), /^對方傳震動時震動：開、新訊息輕震：關、/)
})

test('#3186 l5 電腦的清單照舊用電腦的說法', () => {
  const sub = listCatSub(false, undefined)
  assert.doesNotMatch(sub('notify'), /震動/)
  assert.match(sub('look'), /、/)
  assert.match(sub('accounts'), /使用中：a@example\.com/)
})
