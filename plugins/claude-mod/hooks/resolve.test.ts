import { expect, test } from 'claude-code/testing'
import { resolveCli } from './lib'

const file = async () => ({ kind: 'file' })
const find = (o: { app?: string; home?: string; note?: string; stat?: typeof file }) =>
  resolveCli({ asnCliPath: '', replyTo: 'PC1' } as never, async () => o.app, async () => o.home, o.stat ?? file, async () => o.note ?? '')

test('找 asn-cli：找到時其他設定照留，Windows 的位置先用', async () => {
  const note = '{"path":"/opt/asn-cli"}'
  expect(await find({ app: 'C:\\App\\', home: '/home/u', note })).toEqual({ asnCliPath: 'C:\\App\\ASN\\asn-cli.exe', replyTo: 'PC1' } as never)
  expect(await find({ home: '/home/u', note })).toEqual({ asnCliPath: '/opt/asn-cli', replyTo: 'PC1' } as never)
})

test('找 asn-cli：不知道家目錄、記的不是完整路徑、那裡不是檔案，都當沒找到', async () => {
  const none = { asnCliPath: '', replyTo: 'PC1' } as never
  expect(await find({ note: '{"path":"/opt/asn-cli"}' })).toEqual(none)
  expect(await find({ home: '/home/u', note: '{"path":"asn-cli"}' })).toEqual(none)
  expect(await find({ home: '/home/u', note: '{"path":["/opt/asn-cli"]}' })).toEqual(none)
  expect(await find({ home: '/home/u', note: '{"path":"/opt/asn-cli"}', stat: async () => ({ kind: 'dir' }) })).toEqual(none)
})
