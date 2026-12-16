import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LABEL_FIX, LABEL_VERIFY, adoptComment, assignComment, commentAuthors, deviceRemainder, mergedComment, remindComment, runEvent, verifyCommentCheck, verifyReminder } from '../../../.github/scripts/issue-status.mjs'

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

const PERMISSIONS = { cwen0708: 'admin', gsit1206: 'write' }
const fakeTool = (issue = { state: 'open', labels: [{ name: LABEL_VERIFY }] }) => {
  const calls = []
  return {
    calls,
    comment: (n, body) => calls.push(['comment', n, body]),
    issue: () => issue,
    trusted: commentAuthors('o/r', args => JSON.stringify({ permission: PERMISSIONS[args[1].split('/')[4]] ?? 'read' })),
  }
}
const commentEnv = over => ({
  EVENT: 'comment',
  ISSUE_NUMBER: '4644',
  ISSUE_IS_PR: 'false',
  ISSUE_LABELS: JSON.stringify([LABEL_VERIFY]),
  COMMENT_AUTHOR: 'cwen0708',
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
    { COMMENT_AUTHOR: 'some-app[bot]', COMMENT_AUTHOR_TYPE: 'Bot' },
    { COMMENT_BODY: '我明天再看' },
  ]) {
    const tool = fakeTool()
    assert.deepEqual(runEvent(commentEnv(over), tool), [])
    assert.deepEqual(tool.calls, [])
  }
})

test('#4644 指定驗收人照指定留言署名寫「名字：結果：…」也算格式對，不提醒', () => {
  assert.deepEqual(verifyCommentCheck(`布丁：${okPass}`).missing, [])
  assert.deepEqual(verifyCommentCheck(`【布丁】${okPartial}`).missing, [])
  assert.equal(verifyCommentCheck('布丁：結果：過').missing.length, 4)
})

test('#4644 workflow：與真機轉單共用同一個留言觸發，格式檢查只在等驗收的單跑，留言內容只走環境變數不進命令列，只拿預設分支的程式', () => {
  const y = read('.github/workflows/asn-issue-status.yml')
  assert.match(y, /issue_comment:\n {4}types: \[created\]/)
  assert.equal((y.match(/issue_comment:/g) ?? []).length, 1, '留言觸發只有一個')
  assert.match(y, /verify-comment:\n {4}needs: device-remainder\n {4}if: \$\{\{ always\(\) && !cancelled\(\) && github\.event_name\s+==\s+'issue_comment' && !github\.event\.issue\.pull_request && contains\(github\.event\.issue\.labels\.\*\.name, '狀態-等驗收'\) \}\}/, '排在真機轉單後面跑；轉單失敗或被跳過也要跑（always），但條件式仍擋 PR 與沒掛等驗收的單，取消時不跑')
  assert.match(y, /EVENT: comment\n {10}ISSUE_NUMBER: \$\{\{ github\.event\.issue\.number \}\}\n {10}ISSUE_IS_PR: \$\{\{ github\.event\.issue\.pull_request != null \}\}\n {10}ISSUE_LABELS: \$\{\{ toJson\(github\.event\.issue\.labels\.\*\.name\) \}\}\n {10}COMMENT_BODY: \$\{\{ github\.event\.comment\.body \}\}\n {10}COMMENT_AUTHOR: \$\{\{ github\.event\.comment\.user\.login \}\}\n {10}COMMENT_AUTHOR_TYPE: \$\{\{ github\.event\.comment\.user\.type \}\}/, '留言內容、標籤與留言者只走 env')
  for (const line of y.split('\n').filter(l => /^\s+run:/.test(l))) assert.doesNotMatch(line, /\$\{\{/, '命令列不插值')
  assert.doesNotMatch(y, /pull_request_target|secrets\./)
})

test('#4644 只認可信留言者：外人與別家機器人不提醒，夥伴經 asn-console 機器人署名留言缺格式會提醒，機器自己的提醒不自觸發', () => {
  for (const over of [
    { COMMENT_AUTHOR: 'passerby', COMMENT_AUTHOR_TYPE: 'User' },
    { COMMENT_AUTHOR: 'some-app[bot]', COMMENT_AUTHOR_TYPE: 'Bot' },
  ]) {
    const tool = fakeTool()
    assert.deepEqual(runEvent(commentEnv(over), tool), [], over.COMMENT_AUTHOR)
    assert.deepEqual(tool.calls, [])
  }
  const mate = fakeTool()
  assert.deepEqual(runEvent(commentEnv({ COMMENT_AUTHOR: 'asn-console-yooliang[bot]', COMMENT_AUTHOR_TYPE: 'Bot', COMMENT_BODY: '布丁：結果：過' }), mate), [4644], '可信機器人帶夥伴署名的留言照查')
  assert.match(mate.calls[0][2], /格式還缺/)
  const own = fakeTool()
  assert.deepEqual(runEvent(commentEnv({ COMMENT_AUTHOR: 'github-actions[bot]', COMMENT_AUTHOR_TYPE: 'Bot', COMMENT_BODY: verifyReminder(['依據「看了什麼：…」']) }), own), [], '機器自己的【自動】提醒不自觸發')
  assert.deepEqual(own.calls, [])
})

test('#4644 workflow 沒帶留言者身分：格式缺的驗收留言不靜默略過，整個工作失敗講清楚缺什麼', () => {
  const tool = fakeTool()
  assert.throws(() => runEvent(commentEnv({ COMMENT_AUTHOR: '' }), tool), /COMMENT_AUTHOR/)
  assert.deepEqual(tool.calls, [])
})

test('#4644 留言前重查單現況：真機轉單已關單、改掛待修、拿掉等驗收、變成 PR 或讀不到，都不貼做不到的提醒', () => {
  for (const issue of [
    { state: 'closed', labels: [{ name: LABEL_VERIFY }] },
    { state: 'open', labels: [{ name: LABEL_VERIFY }, { name: LABEL_FIX }] },
    { state: 'open', labels: [] },
    { state: 'open', pull_request: {}, labels: [{ name: LABEL_VERIFY }] },
    null,
  ]) {
    const tool = fakeTool(issue)
    assert.deepEqual(runEvent(commentEnv({ COMMENT_BODY: '結果：部分\n剩：真機：安卓推播' }), tool), [], JSON.stringify(issue))
    assert.deepEqual(tool.calls, [])
  }
  const still = fakeTool()
  assert.deepEqual(runEvent(commentEnv({ COMMENT_BODY: '結果：部分\n剩：真機：安卓推播' }), still), [4644], '單還開著掛等驗收、缺三樣依據，照樣提醒')
})

test('#4644 格式檢查與真機轉單認同一套寫法：格式判「部分」滿分的留言，轉單都認得', () => {
  const basis = '\n看了什麼：程式面差異\n跑了什麼：本機測試\n對照單上哪一條：驗收第二條'
  for (const head of [
    '結果：部分\n剩：真機：安卓推播',
    '布丁：結果：部分\n剩：真機：安卓推播',
    '【布丁】結果：部分\n剩：真機：安卓推播',
    '**布丁：結果：部分**\n剩：真機：安卓推播',
    '## 結果：部分\n剩：真機：安卓推播',
    '結果 : 部分\n剩 : 真機 : 安卓推播',
    '- 結果：部分\n- 剩：真機：安卓推播',
    '> 結果：部分\n> 剩：真機：安卓推播',
    '結果：部分\n**剩：真機：安卓推播**',
  ]) {
    const body = head + basis
    assert.deepEqual(verifyCommentCheck(body).missing, [], head)
    assert.equal(deviceRemainder(body), '安卓推播', head)
  }
})

test('#4644 署名只認合理形狀：注意、自動、領取開頭不算署名，兩支解析器一致不認', () => {
  const basis = '\n看了什麼：程式面差異\n跑了什麼：本機測試\n對照單上哪一條：驗收第二條'
  const noted = `注意：結果：部分\n剩：真機：安卓推播${basis}`
  assert.equal(deviceRemainder(noted), null)
  assert.match(verifyCommentCheck(noted).missing[0], /第一行/, '不算署名就不是固定第一行，提醒補')
  for (const head of ['【自動】結果：部分', '【領取】結果：部分', '【自動】布丁：結果：部分']) {
    const body = `${head}\n剩：真機：安卓推播${basis}`
    assert.equal(deviceRemainder(body), null, head)
    assert.equal(verifyCommentCheck(body).isVerify, false, head)
  }
  assert.equal(deviceRemainder('結果：部分\n剩：真機：〈項目〉'), null, '佔位項目不轉單，與格式檢查一致')
})

test('#4644 一般討論不誤判、真驗收留言不漏：問句與談做法不算，結果詞後接標點或行尾才算', () => {
  for (const body of ['通過了嗎？我還沒看', '部分同意這個做法', '驗收標準是什麼？', '沒過的話要怎麼辦', '布丁：通過了嗎？', '結果是什麼？']) {
    assert.equal(verifyCommentCheck(body).isVerify, false, body)
  }
  for (const body of ['驗過了，可以關單', '通過了，可以關單', '沒過，畫面還是舊的', '部分：真機還沒驗', '驗收：過', '結果是過', '部分通過。']) {
    assert.equal(verifyCommentCheck(body).isVerify, true, body)
  }
})

test('#4644 指定、接手、提醒、合併四種留言教的都是完整格式：兩行開頭加三樣依據，照寫不會被提醒', () => {
  const texts = [
    assignComment({ who: '布丁', authors: ['皮皮'] }),
    assignComment({ who: '布丁', previous: '芋圓', authors: ['皮皮'] }),
    adoptComment({ who: '布丁', authors: ['皮皮'] }),
    remindComment({ who: '布丁' }),
    mergedComment({ pr: 4753, sha: 'abcdef0123' }),
  ]
  for (const text of texts) {
    assert.match(text, /結果：過／沒過／部分/, text)
    assert.match(text, /剩：無/, text)
    assert.match(text, /剩：真機：〈項目〉/, text)
    assert.match(text, /看了什麼/, text)
    assert.match(text, /跑了什麼/, text)
    assert.match(text, /對照單上哪一條/, text)
  }
  for (const text of texts.slice(0, 4)) assert.match(text, /布丁：結果：過／沒過／部分/, '指定驗收人照署名寫法教')
})
