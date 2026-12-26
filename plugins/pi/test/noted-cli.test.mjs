import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import * as nodeModule from 'node:module'
import { resolveConfig } from '../lib.mjs'
import { tmpDir } from '../../../app/test/helpers/tmp-dir.mjs'

nodeModule.registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'typebox') return { url: 'data:text/javascript,export const Type = new Proxy({}, { get: () => () => ({}) })', shortCircuit: true }
    return next(spec, ctx)
  },
})
const { default: extension } = await import('../index.ts')

async function send(t, note) {
  const home = tmpDir('pi-noted-')
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, ASN_CLI_PATH: process.env.ASN_CLI_PATH }
  t.after(() => { for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v) })
  Object.assign(process.env, { HOME: home, USERPROFILE: home })
  delete process.env.ASN_CLI_PATH
  const cli = path.join(home, 'asn-cli')
  fs.writeFileSync(cli, '#!/bin/sh\necho "sent $*"\n', { mode: 0o755 })
  fs.mkdirSync(path.join(home, '.asn'))
  if (note) fs.writeFileSync(path.join(home, '.asn', 'cli.json'), JSON.stringify({ path: note(cli) }))
  let tool
  extension({ on: () => {}, registerTool: x => { if (x.label === 'ASN 寄信') tool = x }, getSessionName: () => undefined })
  return JSON.stringify(await tool.execute('c1', { to: 'PC1', body: 'hi', expects_reply: false }, undefined, undefined, {}).catch(e => String(e)))
}

test('#7750 pi 寄信用 ASN 記下的位置；沒記、那裡沒有檔案、記的不是文字，都說先打開 ASN', { skip: process.platform === 'win32' }, async t => {
  assert.match(await send(t, cli => cli), /sent send --to PC1 --body hi --no-reply/)
  for (const note of [undefined, cli => `${cli}-gone`, cli => [cli], cli => path.relative(process.cwd(), cli)]) assert.match(await send(t, note), /先把這台的 ASN 打開/)
})

test('#7750 只有 Windows 才用 LOCALAPPDATA；Windows 沒有它就用記下的位置', () => {
  assert.equal(resolveConfig({ LOCALAPPDATA: '/x' }, {}, 'linux', '/opt/asn-cli').asnCliPath, '/opt/asn-cli')
  assert.equal(resolveConfig({}, {}, 'win32', 'D:/asn-cli.exe').asnCliPath, 'D:/asn-cli.exe')
  const at = there => resolveConfig({ LOCALAPPDATA: 'C:\\x' }, {}, 'win32', 'D:/asn-cli.exe', () => there).asnCliPath
  assert.deepEqual([at(true), at(false)], ['C:\\x\\ASN\\asn-cli.exe', 'D:/asn-cli.exe'])
})
