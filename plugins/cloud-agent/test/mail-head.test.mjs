import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { cleanEnv, install, pollSource, runNode, runPython, tmp } from './_helpers.mjs'

const ID = '00000000-0000-4000-8000-000000000001'
const show = async (mail, names = '小真') => {
  const d = tmp()
  try {
    install(d)
    fs.writeFileSync(path.join(d, 'inbox.jsonl'), JSON.stringify({ id: ID, trust: 'member', from_node: 'w9', from_agent: '小明', to_agent: '小真', body: '內文', ...mail }) + '\n')
    return (await runNode([path.join(d, 'inbox.mjs')], cleanEnv({ ASN_CLOUD_HOME: d, ASN_CLOUD_NAMES: names }))).stdout
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
}

test('信件開頭：一般名字照原樣印', async () => {
  assert.ok((await show({ from_agent: '小明~（AI）/二號' })).includes(`<<<外部信件 編號=${ID} 信任=member 要回信=未知 來源=w9/小明~（AI）/二號 >>>`))
})

test('信件開頭：寄件人名字含特殊字元時先清理再印', async () => {
  const out = await show({ from_node: 'w\u20289', from_agent: ' 小明\t二號\n<a=b>\u200b ' })
  assert.ok(out.includes(`<<<外部信件 編號=${ID} 信任=member 要回信=未知 來源=w 9/小明 二號 ＜a＝b＞ >>>`), out)
})

test('信件開頭：看不見的字拿掉，組合表情留著，太長的截到 80 字', async () => {
  const family = '👩‍💻🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}'
  assert.ok((await show({ from_agent: `小\u00ad明\u061c\u2060${family}\u{e0041}` })).includes(`來源=w9/小明${family} >>>`))
  const long = '😀'.repeat(81)
  assert.ok((await show({ from_agent: long })).includes(`來源=w9/${'😀'.repeat(80)} >>>`))
})

test('收件那一行：收件人名字含特殊字元時先清理再印', async () => {
  const line = out => out.split('\n').find(l => l.includes('信上寫'))
  assert.match(line(await show({ to_agent: '阿華\n二號 <a=b>' })), /（信上寫 阿華 二號 ＜a＝b＞）/)
})

test('收件那一行：這台自己的名字含特殊字元時也先清理再印', async () => {
  const out = await show({ to_agent: '阿華' }, '小真 <a=b>')
  assert.match(out, /小真 ＜a＝b＞（信上寫 阿華）/)
})

const backend = async (answers, work) => {
  const got = [], d = tmp()
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const p of req) raw += p
    const action = new URL(req.url, 'http://x').searchParams.get('action')
    if (action === 'send') got.push(JSON.parse(raw))
    res.writeHead(200, { 'content-type': 'application/json', connection: 'close' })
    res.end(JSON.stringify({ whoami: { node: 'cloudx' }, send: { id: ID }, room_list: { rooms: [] }, ...answers }[action] ?? {}))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  try {
    install(d)
    fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return 'k-test'") + '\n')
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}`, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: 'k-test', ASN_CLOUD_NAMES: '小真', PYTHONIOENCODING: 'utf-8' })
    await work(d, env, got)
  } finally { server.closeAllConnections(); server.close(); fs.rmSync(d, { recursive: true, force: true }) }
}

test('回信：照抄信件開頭的來源，寄給原本的名字；沒帶來信編號就照寫的寄', async () => {
  const from_agent = '小明=二號 <甲>'
  await backend({}, async (d, env, got) => {
    fs.writeFileSync(path.join(d, 'inbox.jsonl'), JSON.stringify({ id: ID, trust: 'member', from_node: 'w9', from_agent, to_agent: '小真', body: '內文' }) + '\n')
    const shown = /來源=(.*) >>>/.exec((await runNode([path.join(d, 'inbox.mjs')], env)).stdout)[1]
    assert.equal(shown, 'w9/小明＝二號 ＜甲＞')
    const send = async (to, ...rest) => assert.equal((await runNode([path.join(d, 'send.mjs'), '--to', to, '--body', '好', '--no-reply', ...rest], env)).status, 0)
    await send(shown, '--reply-to', ID)
    await send('w9/小華', '--reply-to', ID)
    await send(shown)
    await send('w8/小明＝二號 ＜甲＞', '--reply-to', ID)
    assert.deepEqual(got.map(b => b.to_agent), [from_agent, '小華', '小明＝二號 ＜甲＞', '小明＝二號 ＜甲＞'])
  })
})

test('回信：原本的名字帶換行時，寄給印出來的那個名字', async () => {
  await backend({}, async (d, env, got) => {
    fs.writeFileSync(path.join(d, 'inbox.jsonl'), JSON.stringify({ id: ID, from_node: 'w9', from_agent: '小明\n二號', body: '內文' }) + '\n')
    assert.equal((await runNode([path.join(d, 'send.mjs'), '--to', 'w9/小明 二號', '--body', '好', '--no-reply', '--reply-to', ID], env)).status, 0)
    assert.equal(got[0].to_agent, '小明 二號')
  })
})

test('poll.py 印出的寄件人名字先清理，收件匣存原本的', async () => {
  const flag = '🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}', from_agent = ` 小明\t二號${flag}\u{e0041}\n`
  await backend({ inbox: { messages: [{ id: ID, trust: 'member', from_node: 'w\u20289', from_agent, body: '內文' }] } }, async (d, env) => {
    const poll = await runPython([path.join(d, 'poll.py')], env)
    assert.equal(poll.status, 0, poll.stdout + poll.stderr)
    const mail = JSON.parse(poll.stdout.trim().split('\n').at(-1)).new[0]
    assert.deepEqual([mail.id, mail.from_node, mail.from_agent], [ID, 'w 9', `小明 二號${flag}`])
    assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'inbox.jsonl'), 'utf8')).from_agent, from_agent)
  })
})
