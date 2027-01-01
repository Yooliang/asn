import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { tmpDir } from '../helpers/tmp-dir.mjs'

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'typebox') return { url: 'data:text/javascript,export const Type = new Proxy({}, { get: (_, k) => (...a) => ({ kind: k, a }) })', shortCircuit: true }
    return next(/^\.\/[a-z]+$/.test(spec) && ctx.parentURL?.includes('/claude-mod/hooks/') ? `${spec}.ts` : spec, ctx)
  },
})
const { register } = await import('../../../plugins/claude-mod/hooks/register.ts')
const { default: piExtension } = await import('../../../plugins/pi/index.ts')

const isWho = ({ name: tool }) => tool === 'asn_who'
const LIST = 'T/雯雯\t在線\t家用機（本機）\nW/雯雯\t離線\t公司機'

function claude(answer) {
  const handlers = [], tools = [], ran = []
  register((event, ...rest) => { handlers.push({ event, tool: rest.length > 1 ? rest[0].tool : undefined, fn: rest.at(-1) }); return { catch: () => {} } }, { asn_cli_path: answer ? '/asn/asn-cli' : '' })
  const $ = {
    env: { get: async () => undefined }, fs: { read: async () => { throw new Error('ENOENT') }, write: async () => {}, stat: async () => undefined },
    session: { id: async () => 's', model: async () => 'm', usage: async () => ({}) }, clock: { every: () => ({ cancel() {} }), sleep: async () => {} },
    ui: { log: () => {} }, plugin: { root: 'R' }, tool: { register: async t => void tools.push(t) },
    process: { run: async (argv, init) => { ran.push({ argv, init }); return answer() } },
  }
  const on = event => handlers.filter(h => h.event === event)
  return {
    ran, tools: async () => { for (const h of on('session.start')) await h.fn($, {}, async () => ({})); return tools },
    who: async input => { const r = await on('tool.call').find(h => h.tool === 'mcp__asn__asn_who').fn($, input); return { text: r.result, failed: r.isError === true } },
  }
}

function pi(t, script) {
  const home = tmpDir('asn-who-'), keep = Object.fromEntries(['HOME', 'USERPROFILE', 'ASN_CLI_PATH', 'LOCALAPPDATA'].map(k => [k, process.env[k]]))
  t.after(() => { for (const [k, v] of Object.entries(keep)) v === undefined ? delete process.env[k] : (process.env[k] = v) })
  for (const k of Object.keys(keep)) delete process.env[k]
  Object.assign(process.env, { HOME: home, USERPROFILE: home })
  if (script) {
    const cli = path.join(home, 'asn-cli')
    if (script !== 'gone') fs.writeFileSync(cli, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
    process.env.ASN_CLI_PATH = cli
  }
  const tools = []
  piExtension({ on: () => {}, registerTool: x => tools.push(x), getSessionName: () => undefined })
  return { tools, who: async input => { const r = await tools.find(isWho).execute('c', input); return { text: r.content[0].text, failed: r.isError === true } } }
}

const posix = { skip: process.platform === 'win32' }

test('Claude 的 asn_who：帶名字就查那一位，沒帶列全部，結果原樣給', async () => {
  const c = claude(() => ({ exitCode: 0, stdout: `${LIST}\n`, stderr: '' }))
  assert.deepEqual(await c.who({ name: ' 雯雯 ' }), { text: LIST, failed: false })
  await c.who({})
  await c.who({ name: '  ' })
  assert.deepEqual(c.ran.map(r => r.argv), [['/asn/asn-cli', 'who', '雯雯'], ['/asn/asn-cli', 'who'], ['/asn/asn-cli', 'who']])
})

test('Claude 的 asn_who：找不到照說；沒有 asn-cli、結束碼不是 0、跑不起來都算失敗並講原因', async () => {
  assert.deepEqual(await claude(() => ({ exitCode: 0, stdout: '沒有符合的夥伴\n', stderr: '' })).who({ name: 'x' }), { text: '沒有符合的夥伴', failed: false })
  const none = await claude(null).who({ name: 'x' })
  assert.ok(none.failed && /^asn_who 失敗：.*先把這台的 ASN 打開/.test(none.text), none.text)
  assert.deepEqual(await claude(() => ({ exitCode: 4, stdout: '', stderr: '後台連不上\n' })).who({}), { text: 'asn_who 失敗（exit 4）：後台連不上', failed: true })
  const broken = await claude(() => { throw new Error('ENOENT') }).who({})
  assert.ok(broken.failed && broken.text.includes('asn-cli 跑不起來，ENOENT'), broken.text)
})

test('pi 的 asn_who：帶名字就查那一位，沒帶列全部，結果原樣給', posix, async t => {
  const p = pi(t, 'printf "%s|" "$@"')
  assert.deepEqual(await p.who({ name: ' 雯雯 a ' }), { text: 'who|雯雯 a|', failed: false })
  assert.deepEqual([(await p.who({})).text, (await p.who({ name: '' })).text], ['who|', 'who|'])
})

test('pi 的 asn_who：找不到照說；沒有 asn-cli、結束碼不是 0、檔案不見都算失敗並講原因', posix, async t => {
  assert.deepEqual(await pi(t, 'echo 沒有符合的夥伴').who({ name: 'x' }), { text: '沒有符合的夥伴', failed: false })
  const none = await pi(t).who({ name: 'x' })
  assert.ok(none.failed && /^asn_who 失敗：.*先把這台的 ASN 打開/.test(none.text), none.text)
  assert.deepEqual(await pi(t, 'echo 後台連不上 >&2; exit 4').who({}), { text: 'asn_who 失敗（4）：後台連不上', failed: true })
  const gone = await pi(t, 'gone').who({})
  assert.ok(gone.failed && /^asn_who 失敗（ENOENT）/.test(gone.text), gone.text)
})

test('兩邊的 asn_who 說法一樣；會被當成參數的名字、不是文字的都不跑', async t => {
  const c = claude(() => ({ exitCode: 0, stdout: '', stderr: '' })), p = pi(t, 'gone')
  const ours = (await c.tools()).find(isWho), theirs = p.tools.find(isWho)
  assert.equal(ours.description, theirs.description)
  assert.ok(JSON.stringify(theirs.parameters).includes(ours.inputSchema.properties.name.description))
  assert.equal(ours.inputSchema.required, undefined)
  for (const name of ['--json', '-h', 5]) {
    const [a, b] = [await c.who({ name }), await p.who({ name })]
    assert.ok(a.failed && a.text.startsWith('asn_who 失敗：name '), a.text)
    assert.deepEqual(a, b)
  }
  assert.deepEqual(c.ran, [])
})

test('#9412 兩邊的 asn_who：open_room 給 true 才請命令列順便開房間；不是真假值的不跑；兩邊寫的一樣', posix, async t => {
  const c = claude(() => ({ exitCode: 0, stdout: LIST, stderr: '' })), p = pi(t, 'printf "%s|" "$@"')
  await c.who({ name: '雯雯', open_room: true })
  await c.who({ name: '雯雯', open_room: false })
  assert.deepEqual(c.ran.map(r => r.argv.slice(1)), [['who', '雯雯', '--open-room'], ['who', '雯雯']])
  assert.deepEqual([(await p.who({ name: '雯雯', open_room: true })).text, (await p.who({ open_room: false })).text], ['who|雯雯|--open-room|', 'who|'])
  const [a, b] = [await c.who({ open_room: 'yes' }), await p.who({ open_room: 'yes' })]
  assert.ok(a.failed && a.text.includes('open_room'), a.text)
  assert.deepEqual(a, b)
  assert.equal(c.ran.length, 2)
  const hint = (await c.tools()).find(isWho).inputSchema.properties.open_room.description
  assert.ok(hint && JSON.stringify(p.tools.find(isWho).parameters).includes(hint), hint)
})

test('#9412 asn-cli 太舊、不認得 --open-room：講要更新、這次先怎麼做，不貼整份用法', posix, async t => {
  const c = await claude(() => ({ exitCode: 1, stdout: '', stderr: '不認得的參數 --open-room\n用法：…' })).who({ name: 'x', open_room: true })
  const p = await pi(t, 'echo "不認得的參數 --open-room" >&2; echo 用法 >&2; exit 1').who({ name: 'x', open_room: true })
  assert.ok(c.failed && c.text.startsWith('asn_who 失敗：') && c.text.includes('更新 ASN') && c.text.includes('先不帶 open_room') && !c.text.includes('用法'), c.text)
  assert.deepEqual(p, c)
  const other = await claude(() => ({ exitCode: 1, stdout: '', stderr: '不認得的參數 --x' })).who({ open_room: true })
  assert.equal(other.text, 'asn_who 失敗（exit 1）：不認得的參數 --x')
})
