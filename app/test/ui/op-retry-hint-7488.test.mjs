import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { opErrorText } from '../../ui/lib/partner/partner-ops.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { PID, fid } from '../fake-relay.mjs'

const FRIEND = { id: fid('H', '小文'), node: 'H', partnerId: PID('H', '小文'), agent: '小文', nick: '小文', status: 'online', engine: 'claude', device: '設備' }
const HINT = '，再按一次就會重試'

async function failed(message, op = 'close') {
  const info = console.info
  console.info = () => {}
  try {
    const v = await runPartnerOp({ partnerOp: async () => { throw new Error(message) } }, FRIEND, op, { newName: '小華' })
    return { v, line: runBanner({ view: v }).text }
  } finally { console.info = info }
}

test('#7488 已經寫了該怎麼做的原因：只寫原因，不接再按一次', async () => {
  for (const code of ['name_taken', 'busy', 'no_launcher', 'forbidden', 'unauthorized', 'protected', 'already_online', 'not_claude', 'rate_limited', 'bad_name', 'bad_model', 'bad_note', 'bad_request', 'no_session']) {
    const message = `partner_op HTTP 409 ${code}`
    const { v, line } = await failed(message, 'rename')
    assert.equal(line, `沒有成功：${opErrorText(message)}`, code)
    assert.notEqual(opErrorText(message), opErrorText('partner_op HTTP 500 沒聽過的'), `${code} 有自己的說明`)
    assert.equal(v.noRetry, true, code)
  }
})

test('#7488 一時的問題：照舊接再按一次', async () => {
  for (const message of ['partner_op HTTP 500 internal', 'partner_op HTTP 404 not_found', 'partner_op HTTP 409 device_offline', 'partner_op HTTP 502', 'Failed to fetch']) {
    const { v, line } = await failed(message)
    assert.ok(line.endsWith(HINT), `${message}：${line}`)
    assert.equal(v.noRetry, undefined, message)
  }
})
