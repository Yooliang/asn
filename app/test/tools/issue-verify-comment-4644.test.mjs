import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LABEL_VERIFY, runEvent, verifyCommentCheck, verifyReminder } from '../../../.github/scripts/issue-status.mjs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')

const okPass = '結果：過\n剩：無\n看了什麼：主線畫面與單上截圖\n跑了什麼：實際按了一次儲存\n對照單上哪一條：完成條件第一條'
const okPartial = '結果：部分\n剩：真機：Android 手機推播\n看了什麼：程式面差異\n跑了什麼：本機測試全套\n對照單上哪一條：驗收第二條'
const okFail = '結果：沒過\n剩：無\n看了什麼：新版畫面\n跑了什麼：照單上步驟操作\n對照單上哪一條：完成條件第三條，存完還是舊字'

test('#4644 格式對的驗收留言被認出：過、部分剩真機、沒過都不缺', () => {
  assert.deepEqual(verifyCommentCheck(okPass), { isVerify: true, result: '過', missing: [] })
  assert.deepEqual(verifyCommentCheck(okPartial).missing, [])
  assert.deepEqual(verifyCommentCheck(okFail).missing, [])
})

test('#4644 缺第二行或缺依據會被指出缺哪一項', () => {
  const noRest = verifyCommentCheck('結果：過\n看了什麼：畫面\n跑了什麼：按了一次\n對照單上哪一條：第一條')
  assert.equal(noRest.missing.length, 1)
  assert.match(noRest.missing[0], /剩/)
  const noBasis = verifyCommentCheck('結果：過\n剩：無\n看了什麼：畫面')
  assert.deepEqual(noBasis.missing, ['依據「跑了什麼：…」', '依據「對照單上哪一條：…」'])
})

test('#4644 自由寫法的驗收留言算驗收留言，缺的逐項列出', () => {
  const check = verifyCommentCheck('驗過了，可以關單')
  assert.equal(check.isVerify, true)
  assert.equal(check.missing.length, 5)
})

test('#4644 結果與剩要對得上，佔位字不算有寫', () => {
  assert.match(verifyCommentCheck(okPass.replace('剩：無', '剩：真機：手機')).missing[0], /結果：過/)
  assert.match(verifyCommentCheck(okPartial.replace('剩：真機：Android 手機推播', '剩：無')).missing[0], /結果：部分/)
  assert.match(verifyCommentCheck(okPartial.replace('Android 手機推播', '〈項目〉')).missing[0], /剩/)
  assert.deepEqual(verifyCommentCheck(okPass.replace('主線畫面與單上截圖', '…')).missing, ['依據「看了什麼：…」'])
})

test('#4644 一般討論與領取、自動留言不算驗收留言，不提醒', () => {
  for (const body of ['我先領來驗，明天回結果', '【領取】皮皮 開始', '【自動】這則驗收留言格式還缺：第一行', '這張跟 #123 有關嗎？']) {
    assert.equal(verifyCommentCheck(body).isVerify, false, body)
  }
})

test('#4644 提醒留言寫缺什麼並給完整格式', () => {
  const text = verifyReminder(['第一行「結果：過／沒過／部分」'])
  assert.match(text, /【自動】/)
  assert.match(text, /結果：過／沒過／部分/)
  assert.match(text, /看了什麼/)
  assert.match(text, /對照單上哪一條/)
})

const fakeTool = () => {
  const calls = []
  return { calls, comment: (n, body) => calls.push(['comment', n, body]) }
}
const commentEnv = over => ({
  EVENT: 'comment',
  ISSUE_NUMBER: '4644',
  ISSUE_IS_PR: 'false',
  ISSUE_LABELS: JSON.stringify([LABEL_VERIFY]),
  COMMENT_AUTHOR_TYPE: 'User',
  COMMENT_BODY: '驗過了',
  ...over,
})

test('#4644 等驗收的單上格式缺的驗收留言會被提醒，格式對的不提醒', () => {
  const tool = fakeTool()
  assert.deepEqual(runEvent(commentEnv(), tool), [4644])
  assert.equal(tool.calls.length, 1)
  assert.match(tool.calls[0][2], /格式還缺/)
  const ok = fakeTool()
  assert.deepEqual(runEvent(commentEnv({ COMMENT_BODY: okPass }), ok), [])
  assert.deepEqual(ok.calls, [])
})

test('#4644 沒掛等驗收、PR 上的留言、機器人留言、一般討論都不提醒', () => {
  for (const over of [
    { ISSUE_LABELS: '[]' },
    { ISSUE_IS_PR: 'true' },
    { COMMENT_AUTHOR_TYPE: 'Bot' },
    { COMMENT_BODY: '我明天再看' },
  ]) {
    const tool = fakeTool()
    assert.deepEqual(runEvent(commentEnv(over), tool), [])
    assert.deepEqual(tool.calls, [])
  }
})

test('#4644 workflow：留言事件觸發，留言內容只走環境變數不進命令列，只拿預設分支的程式', () => {
  const y = read('.github/workflows/asn-issue-status.yml')
  assert.match(y, /issue_comment:\n {4}types: \[created\]/)
  assert.match(y, /COMMENT_BODY: \$\{\{ github\.event\.comment\.body \}\}/)
  assert.match(y, /ISSUE_LABELS: \$\{\{ toJson\(github\.event\.issue\.labels\.\*\.name\) \}\}/)
  for (const line of y.split('\n').filter(l => /^\s+run:/.test(l))) assert.doesNotMatch(line, /\$\{\{/, '命令列不插值')
  assert.doesNotMatch(y, /pull_request_target|secrets\./)
})
