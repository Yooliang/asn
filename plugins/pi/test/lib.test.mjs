import assert from 'node:assert/strict'
import { test } from 'node:test'
import http from 'node:http'
import { execFile } from 'node:child_process'
import { buildNoteArgv, buildSendArgv, guardAsnSendInput, guardBash, mentionsPersonSignature, resolveConfig, runSend } from '../lib.mjs'

const CLI = { asnCliPath: 'C:/ASN/asn-cli.exe' }

test('argv：--reply／--no-reply／--reply-to／--room', () => {
  assert.deepEqual(buildSendArgv({ to: 'W/W-政策', body: 'hi', expects_reply: true }, CLI), {
    argv: ['C:/ASN/asn-cli.exe', 'send', '--to', 'W/W-政策', '--body', 'hi', '--reply'],
  })
  assert.deepEqual(buildSendArgv({ to: 'PC1', body: 'hi', expects_reply: false, reply_to: '  abc ' }, CLI), {
    argv: ['C:/ASN/asn-cli.exe', 'send', '--to', 'PC1', '--body', 'hi', '--no-reply', '--reply-to', 'abc'],
  })
  assert.deepEqual(buildSendArgv({ room: 'r1', body: 'hi' }, CLI), {
    argv: ['C:/ASN/asn-cli.exe', 'send', '--room', 'r1', '--body', 'hi'],
  })
})

test('#9410 argv：一對一房間要說 expects_reply 才寄，帶得出旗標與房間序號；群組照舊', () => {
  const room = 'dm-0123456789abcdef0123', argv = ['C:/ASN/asn-cli.exe', 'send', '--pair', room, '--body', 'hi']
  assert.match(buildSendArgv({ room, body: 'hi' }, CLI).error, /expects_reply 必填/)
  assert.deepEqual(buildSendArgv({ room, body: 'hi', expects_reply: true }, CLI), { argv: [...argv, '--reply'] })
  assert.deepEqual(buildSendArgv({ room: ` ${room} `, body: 'hi', expects_reply: false, reply_to: '12' }, CLI), { argv: [...argv, '--no-reply', '--reply-to', '12'] })
  assert.equal(buildSendArgv({ room: 'g1', body: 'hi', expects_reply: true }, CLI).argv.includes('--reply'), false)
})

test('argv：缺欄位一律回錯誤', () => {
  for (const [i, c] of [
    [{ to: 'X', body: 'hi' }, CLI],
    [{ to: 'X', room: 'r', body: 'hi', expects_reply: true }, CLI],
    [{ body: 'hi' }, CLI],
    [{ to: 'X', expects_reply: true }, CLI],
    [{ to: 'X', body: 'hi', expects_reply: true }, {}],
  ]) assert.ok('error' in buildSendArgv(i, c))
})

test('argv：本人簽章字樣被擋（路徑、to、reply_to），內文不受限', () => {
  for (const bad of ['--as_person', 'x-asn-user', 'as-person', 'user_token']) {
    assert.ok('error' in buildSendArgv({ to: 'X', body: 'hi', expects_reply: true, reply_to: bad }, CLI))
    assert.ok('error' in buildSendArgv({ to: bad, body: 'hi', expects_reply: true }, CLI))
  }
  assert.ok('error' in buildSendArgv({ to: 'X', body: 'hi', expects_reply: true }, { asnCliPath: 'C:/x/as_person/asn-cli.exe' }))
  assert.ok('argv' in buildSendArgv({ to: 'X', body: '討論 x-asn-user 標頭', expects_reply: false }, CLI))
})

test('設定：env 優先、Windows 預設 LOCALAPPDATA、Linux 無預設', () => {
  assert.equal(resolveConfig({ LOCALAPPDATA: 'C:\\U\\AppData\\Local' }, {}, 'win32').asnCliPath, 'C:\\U\\AppData\\Local\\ASN\\asn-cli.exe')
  assert.equal(resolveConfig({ ASN_CLI_PATH: 'D:/a.exe', LOCALAPPDATA: 'C:\\x' }, { asnCliPath: 'E:/b.exe' }, 'win32').asnCliPath, 'D:/a.exe')
  assert.equal(resolveConfig({}, { asnCliPath: 'E:/b.exe' }, 'linux').asnCliPath, 'E:/b.exe')
  const lx = resolveConfig({}, {}, 'linux')
  assert.equal(lx.asnCliPath, '')
  assert.ok('error' in buildSendArgv({ to: 'X', body: 'hi', expects_reply: true }, lx))
  assert.equal(resolveConfig({}, {}, 'linux', '/opt/asn/asn-cli').asnCliPath, '/opt/asn/asn-cli')
  assert.equal(resolveConfig({ ASN_CLI_PATH: '/a' }, {}, 'linux', '/opt/asn/asn-cli').asnCliPath, '/a')
})

test('設定：舊的 Node 版寄信設定不再有作用', () => {
  const old = { ASN_SEND_MJS: '/r/send.mjs', ASN_NODE_PATH: '/r/node' }
  const file = { sendMjsPath: '/r/send.mjs', nodePath: '/r/node' }
  assert.deepEqual(resolveConfig(old, file, 'linux'), { asnCliPath: '' })
  assert.equal(resolveConfig({ ...old, LOCALAPPDATA: 'C:\\x' }, file, 'win32').asnCliPath, 'C:\\x\\ASN\\asn-cli.exe')
  assert.match(buildSendArgv({ room: 'r', body: 'hi' }, resolveConfig(old, file, 'linux')).error, /ASN_CLI_PATH/)
})

test('bash 守門：--to 沒旗標擋、有旗標與 --room 放行', () => {
  const need = '請加 --reply 或 --no-reply，或改用 asn_send 工具'
  assert.equal(guardBash('node scripts/send.mjs --to PC1 --body hi'), need)
  assert.equal(guardBash('asn send --to PC1 --body hi'), need)
  assert.equal(guardBash('"C:/ASN/asn-cli.exe" send --to PC1 --reply-to abc --body hi'), need)
  assert.equal(guardBash('node send.mjs --to PC1 --body hi --reply'), undefined)
  assert.equal(guardBash('asn send --to PC1 --body hi --no-reply'), undefined)
  assert.equal(guardBash('node send.mjs --room r1 --body hi'), undefined)
  assert.equal(guardBash('ls -la'), undefined)
  assert.equal(guardBash('asn recv --once'), undefined)
})

test('bash 守門：本人簽章一律擋（即使有旗標）；asn_send 參數同', () => {
  assert.match(guardBash('node send.mjs --to X --body hi --reply --person'), /本人簽章/)
  assert.match(guardBash('ASN_USER_TOKEN=1 asn send --to X --body hi --no-reply'), /本人簽章/)
  assert.match(guardBash('asn send --room r --body hi -H "x-asn-user: Bearer a"'), /本人簽章/)
  assert.equal(mentionsPersonSignature('as_person'), true)
  assert.equal(mentionsPersonSignature('hello'), false)
  assert.ok(guardAsnSendInput({ to: 'X', body: 'hi', reply_to: 'as_person' }))
  assert.equal(guardAsnSendInput({ to: 'X', body: '講 x-asn-user 標頭', expects_reply: false }), undefined)
})

test('runSend：execFile 不經 shell、不帶 env；成功與失敗文字', async () => {
  const calls = []
  const ok = (file, args, opts, cb) => { calls.push({ file, args, opts }); cb(null, 'sent id=1\n', '') }
  const r = await runSend(['C:/ASN/asn-cli.exe', 'send', '--room', 'r', '--body', 'a; rm -rf / & echo $HOME'], ok)
  assert.deepEqual(r, { ok: true, text: 'sent id=1' })
  assert.equal(calls[0].file, 'C:/ASN/asn-cli.exe')
  assert.deepEqual(calls[0].args, ['send', '--room', 'r', '--body', 'a; rm -rf / & echo $HOME'])
  assert.equal('env' in calls[0].opts, false)
  assert.equal('shell' in calls[0].opts, false)

  const bad = (file, args, opts, cb) => cb(Object.assign(new Error('x'), { code: 2 }), '', 'no node key')
  assert.deepEqual(await runSend(['x'], bad), { ok: false, text: 'asn_send 失敗（2）：no node key' })
})

test('#9412 asn-cli 太舊、不認得一對一房間：講要更新，不印整段用法；別的失敗照舊', async () => {
  const says = err => (file, args, opts, cb) => cb(Object.assign(new Error('x'), { code: 1 }), '', err)
  const old = await runSend(['x'], says('不認得的參數 --pair\n用法：…'))
  assert.deepEqual([old.ok, /太舊/.test(old.text), /沒有寄出/.test(old.text), /用法/.test(old.text)], [false, true, true, false])
  assert.equal((await runSend(['x'], says('不認得的參數 --file'))).text, 'asn_send 失敗（1）：不認得的參數 --file')
})

test('runSend：真 execFile 打 127.0.0.1 假伺服器（node -e 當假 asn-cli）', async () => {
  let got = ''
  const srv = http.createServer((req, res) => {
    req.on('data', (d) => (got += d))
    req.on('end', () => res.end('sent id=fake'))
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const { port } = srv.address()
  const script = `fetch('http://127.0.0.1:${port}/',{method:'POST',body:process.argv.slice(1).join('|')}).then(r=>r.text()).then(t=>console.log(t))`
  const r = await runSend([process.execPath, '-e', script, '--', '--to', 'X', '--reply'], execFile)
  srv.close()
  assert.deepEqual(r, { ok: true, text: 'sent id=fake' })
  assert.equal(got, '--to|X|--reply')
})

test('要傳的檔案：跟在後面一個一個給、可以沒有內文、最多四個、路徑不當成簽章字樣', () => {
  assert.deepEqual(buildSendArgv({ to: 'PC1', body: '畫面', expects_reply: false, files: ['/t/a b.png', ' ', '/t/報告.pdf'] }, CLI).argv.slice(1), ['send', '--to', 'PC1', '--body', '畫面', '--no-reply', '--file', '/t/a b.png', '--file', '/t/報告.pdf'])
  const only = { room: 'r1', files: ['/t/as_person.png'] }
  assert.deepEqual(buildSendArgv(only, CLI).argv.slice(1), ['send', '--room', 'r1', '--file', '/t/as_person.png'])
  assert.equal(guardAsnSendInput(only), undefined)
  assert.match(buildSendArgv({ room: 'r1', files: [] }, CLI).error, /body 必填/)
  assert.match(buildSendArgv({ room: 'r1', files: [1, 2, 3, 4, 5] }, CLI).error, /最多傳 4 個/)
  assert.equal(buildSendArgv({ room: 'r1', files: [1, 2, 3, 4, undefined] }, CLI).argv.at(-1), '4')
  assert.equal(guardAsnSendInput(undefined), undefined)
})

test('帶檔案的信給足時間；少附一個算寄出，說明照給', async () => {
  const seen = []
  const exec = code => (_f, _a, o, cb) => { seen.push(o.timeout); cb(code ? Object.assign(new Error('x'), { code }) : null, 'sent id=1\n', code ? 'a.png 沒附上' : '') }
  assert.deepEqual(await runSend(['cli', 'send', '--file', '/t/a.png'], exec(5)), { ok: true, text: 'sent id=1\na.png 沒附上' })
  assert.equal((await runSend(['cli', 'send'], exec(4))).ok, false)
  assert.deepEqual(seen, [300000, 120000])
})

test('#2040 asn_set_note：給內容就整份換掉，空的清掉，不給只看；換行原樣帶過去', () => {
  const cli = CLI.asnCliPath
  assert.deepEqual(buildNoteArgv({ text: ' 第一行\n--第二行 ' }, CLI), { argv: [cli, 'note', 'set', '第一行\n--第二行'] })
  assert.deepEqual(buildNoteArgv({ text: ' \n' }, CLI), { argv: [cli, 'note', 'clear'] })
  assert.deepEqual(buildNoteArgv({ text: '' }, CLI), { argv: [cli, 'note', 'clear'] })
  assert.deepEqual(buildNoteArgv({}, CLI), { argv: [cli, 'note', 'show'] })
  for (const [i, c] of [[{ text: 3 }, CLI], [{ text: null }, CLI], [{ text: 'x' }, {}]]) assert.ok('error' in buildNoteArgv(i, c))
})
