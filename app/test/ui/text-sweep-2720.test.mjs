// #2720：夥伴與切換相關畫面用字掃尾。每條都是「拿掉修正就紅」。詞表與掃描範圍的守門在 text-sweep-2713.test.mjs。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { opDialogText } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { SWITCH_RESULT_TEXT, switchFailReason } from '../../ui/lib/account/switch-result.mjs'
import { launchErrorText } from '../../ui/lib/mobile/mobile-launch.mjs'
import { createModelSwitcher } from '../../ui/lib/launch/model-switch.mjs'
import { BAD_REQUEST_TEXT } from '../../ui/lib/notice/plain-errors.mjs'

const rust = f => readFileSync(new URL(`../../src-tauri/src/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('_2720_內建通道工作者的確認框不出現檔名與內部詞_另外設定的仍叫人找管理者', () => {
  for (const op of ['rename', 'close', 'remove']) {
    const t = opDialogText(op, 'Grok', '工作機', 'acp')
    assert.doesNotMatch([t.lead, ...t.points].join('\n'), /agents\.json|名冊|設定檔/, op)
  }
  for (const op of ['rename', 'remove']) assert.match(opDialogText(op, 'Grok', '', 'acp').points.join('\n'), /另外設定的[^\n]*告訴管理者/, op)
  assert.match(opDialogText('close', 'Grok', '', 'acp').lead, /重啟 ASN 後會恢復/)
})

test('_2720_帳號切換失敗不重複講切換', () => {
  for (const f of [{}, { error: 'connection reset by peer' }]) assert.equal(SWITCH_RESULT_TEXT.fail(switchFailReason(f)), '沒有切換成功：請稍後再試。')
})

test('_2720_送出的內容後台不收_手機開夥伴與電腦端都是同一句', () => {
  assert.equal(launchErrorText('launch HTTP 400 bad_request'), BAD_REQUEST_TEXT)
  assert.equal(/pub const BAD_REQUEST_TEXT: &str = "([^"]+)";/.exec(rust('relay/errors.rs'))?.[1], BAD_REQUEST_TEXT, '電腦端那一份同字')
  for (const f of ['accounts/account.rs', 'launch/mod.rs']) assert.match(rust(f), /"bad_request" => crate::relay::BAD_REQUEST_TEXT\b/, f)
})

test('_2720_切換模型的資料不齊時用白話說能做什麼', async () => {
  const sw = createModelSwitcher({ transport: {} })
  const v = await sw.run({}, sw.models[0].id)
  assert.equal(v.ok, false)
  assert.equal(v.message, '資料還沒讀齊，請關掉選單再開一次')
})

// 這兩句不在詞表守門抓得到的範圍：一句裡有「.log」被當成記錄行略過，一句的英文原文是程式帶進來的
test('_2720_開窗記不下來與讀不到 grok 清單的畫面句不帶檔名與英文原文', () => {
  const headless = /pub\(crate\) const HEADLESS_STARTED_FAILED: &str = "([^"]+)";/.exec(rust('launch/win_term.rs'))?.[1]
  assert.ok(headless, '找得到那一句')
  assert.doesNotMatch(headless, /登記|\.log|bridge/)
  const readActive = /pub fn read_active\([\s\S]*?\n\}/.exec(rust('bridge/engines/grok_adopt.rs'))?.[0] ?? ''
  assert.match(readActive, /elog!\([^\n]*\{e\}/, '原文寫進記錄')
  assert.doesNotMatch(readActive, /format!\("讀不到[^"]*\{e\}/, '畫面句不帶原文')
})
