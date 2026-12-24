// #2720：夥伴與切換相關畫面用字掃尾。每條都是「拿掉修正就紅」。詞表與掃描範圍的守門在 text-sweep-2713.test.mjs。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { opDialogText } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { SWITCH_RESULT_TEXT, switchFailReason } from '../../ui/lib/account/switch-result.mjs'
import { launchErrorText } from '../../ui/lib/mobile/mobile-launch.mjs'
import { createModelSwitcher } from '../../ui/lib/launch/model-switch.mjs'
import { BAD_REQUEST_TEXT } from '../../ui/lib/notice/plain-errors.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { makeMobileLaunchApi } from '../../ui/lib/core/tauri.mjs'

const rust = f => readFileSync(new URL(`../../src-tauri/src/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('_2720_內建通道工作者的確認框不出現檔名與內部詞_也不叫人找管理者', () => {
  for (const op of ['rename', 'close']) {
    const t = opDialogText(op, 'Grok', '工作機', 'acp')
    assert.doesNotMatch([t.lead, ...t.points].join('\n'), /agents\.json|名冊|設定檔/, op)
  }
  for (const op of ['rename', 'close']) assert.doesNotMatch(opDialogText(op, 'Grok', '', 'acp').points.join('\n'), /管理者/, op)
  assert.match(opDialogText('close', 'Grok', '', 'acp').lead, /重啟 ASN 後會恢復/)
})

test('_2720_帳號切換失敗不重複講切換', () => {
  for (const f of [{}, { error: 'connection reset by peer' }]) assert.equal(SWITCH_RESULT_TEXT.fail(switchFailReason(f)), '沒有切換成功：請稍後再試。')
})

test('_2720_送出的內容後台不收_手機開夥伴與電腦端都是同一句', async () => {
  // 手機頁走 android_launch，拿到的是後台原文（不翻譯）；翻好中文的 relay_launch 只有電腦版有。餵原文才是手機真的拿到的字
  const called = []
  await makeMobileLaunchApi(async cmd => { called.push(cmd) }).launch({})
  assert.deepEqual(called, ['android_launch'])
  assert.match(rust('lib/relay_cmds.rs'), /#\[cfg\(desktop\)\]\n#\[tauri::command\]\npub\(super\) async fn relay_launch\(/, '翻好句子的那支手機版沒有')
  assert.equal(launchErrorText('launch HTTP 400 bad_request'), BAD_REQUEST_TEXT)
  assert.equal(/pub const BAD_REQUEST_TEXT: &str = "([^"]+)";/.exec(rust('relay/errors.rs'))?.[1], BAD_REQUEST_TEXT, '電腦端那一份同字')
  assert.match(rust('launch/mod.rs'), /"bad_request" => crate::relay::BAD_REQUEST_TEXT\b/)
  assert.match(rust('accounts/account.rs'), /"bad_request" => coded\("common", "bad_request", &\[\]\)/)
  assert.equal(CATALOG['err.common.bad_request']['zh-Hant'], BAD_REQUEST_TEXT)
})

test('_2720_切換模型的資料不齊時用白話說能做什麼', async () => {
  const sw = createModelSwitcher({ transport: {} })
  const v = await sw.run({}, sw.models[0].id)
  assert.equal(v.ok, false)
  assert.equal(v.message, '資料還沒讀齊，請關掉選單再開一次')
})

// 無視窗版的機器沒有畫面可看：兩句都不能叫人到那台看，也不提記錄檔。grok 那句的英文原文是程式帶進來的，詞表守門抓不到
test('_2720_開窗失敗與讀不到 grok 清單的畫面句不帶檔名與英文原文_也不叫人去看沒有畫面的機器', () => {
  for (const name of ['HEADLESS_OPEN_FAILED', 'HEADLESS_STARTED_FAILED']) {
    const text = new RegExp(`pub\\(crate\\) const ${name}: &str = "([^"]+)";`).exec(rust('launch/win_term.rs'))?.[1]
    assert.ok(text, `找得到 ${name}`)
    assert.doesNotMatch(text, /登記|\.log|bridge|到這台|看看有沒有開起來/, name)
    assert.match(text, /再試$|再開一次$/, name)
  }
  const readActive = /pub fn read_active\([\s\S]*?\n\}/.exec(rust('bridge/engines/grok_adopt.rs'))?.[0] ?? ''
  assert.match(readActive, /elog!\([^\n]*\{e\}/, '原文寫進記錄')
  assert.doesNotMatch(readActive, /format!\("讀不到[^"]*\{e\}/, '畫面句不帶原文')
})
