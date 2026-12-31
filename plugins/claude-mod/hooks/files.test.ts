import { expect, test } from 'claude-code/testing'
import { buildSendArgv } from './lib'

const CLI = { asnCliPath: 'C:/ASN/asn-cli.exe' }
const HEAD = ['C:/ASN/asn-cli.exe', 'send', '--to', 'PC1']

test('要傳的檔案跟在後面，一個一個給', () => {
  expect(buildSendArgv({ to: 'PC1', body: '畫面', expects_reply: false, files: ['/t/a b.png', ' /t/報告.pdf ', ''] }, CLI)).toEqual({ argv: [...HEAD, '--body', '畫面', '--no-reply', '--file', '/t/a b.png', '--file', '/t/報告.pdf'] })
  expect(buildSendArgv({ to: 'PC1', expects_reply: true, files: ['/t/a.png'] }, CLI)).toEqual({ argv: [...HEAD, '--reply', '--file', '/t/a.png'] })
  expect(buildSendArgv({ room: 'g1', body: ' ', files: ['/t/as_person.png'] }, CLI)).toEqual({ argv: ['C:/ASN/asn-cli.exe', 'send', '--room', 'g1', '--file', '/t/as_person.png'] })
})

test('沒內文也沒檔案、超過四個：不寄', () => {
  expect(JSON.stringify(buildSendArgv({ to: 'PC1', body: '', expects_reply: false, files: [] }, CLI))).toContain('body 必填')
  expect(JSON.stringify(buildSendArgv({ to: 'PC1', body: 'x', expects_reply: false, files: ['1', '2', '3', '4', '5'] }, CLI))).toContain('最多傳 4 個')
  expect(JSON.stringify(buildSendArgv({ to: 'PC1', body: 'x', expects_reply: false, files: ['1', '2', '3', '4', undefined as never] }, CLI))).toContain('"--file","4"]')
})

test('同樣的話附不同的圖，兩封都寄；少附一個算寄出，說明照給', { options: { asn_cli_path: 'C:/ASN/asn-cli.exe' } }, async ($, on) => {
  const ran: { argv: string[] }[] = []
  const said = { exitCode: 0, stdout: 'sent id=1\n', stderr: '' }
  on('tool.register', () => ({ value: { tool: 'mcp__asn__asn_send' } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    ran.push(e as never)
    return { value: { ...said } } as never
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const send = (files: string[]) => $.tool.call({ tool: 'mcp__asn__asn_send', to: 'u:aaaaaaaaaaaa', body: '看圖', expects_reply: false, files } as never)
  await send(['/t/1.png'])
  await send(['/t/2.png'])
  expect(JSON.stringify(await send(['/t/2.png']))).toContain('已寄過')
  expect(ran.map(r => r.argv.at(-1))).toEqual(['/t/1.png', '/t/2.png'])
  Object.assign(said, { exitCode: 5, stderr: '信已寄出，但 3.png 沒附上' })
  const part = JSON.stringify(await send(['/t/3.png']))
  expect(part).toContain('sent id=1')
  expect(part).toContain('沒附上')
  expect(part).not.toContain('isError')
  expect(JSON.stringify(await send(['/t/3.png']))).toContain('已寄過')
})

test('寄不出去：說原因、算沒寄過，同樣的檔案再寄一次照寄；寄到群組也一樣；帶檔案的等久一點', { options: { asn_cli_path: 'C:/ASN/asn-cli.exe' } }, async ($, on) => {
  const ran: { argv: string[]; init?: { timeoutMs?: number } }[] = []
  const said = { exitCode: 1, stdout: '印在這裡的', stderr: '' }
  on('tool.register', () => ({ value: { tool: 'mcp__asn__asn_send' } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    ran.push(e as never)
    return { value: { ...said } } as never
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const send = async (where: object, files: string[]) => JSON.stringify(await $.tool.call({ tool: 'mcp__asn__asn_send', ...where, files } as never))
  const owner = { to: 'u:aaaaaaaaaaaa', body: '看圖', expects_reply: false }
  expect(await send(owner, ['/t/1.png'])).toContain('asn_send 失敗（exit 1）：印在這裡的')
  said.stderr = '檔案太大'
  const again = await send(owner, ['/t/1.png'])
  expect(again).toContain('檔案太大')
  expect(again).toContain('isError')
  expect(await send({ room: 'g1' }, ['/t/1.png'])).toContain('檔案太大')
  Object.assign(said, { exitCode: 0, stdout: 'sent id=9', stderr: '不必說的' })
  const ok = await send({ room: 'g1' }, ['/t/1.png'])
  expect(ok).toContain('sent id=9')
  expect(ok).not.toContain('不必說的')
  await send({ room: 'g1', body: '沒有檔案' }, [])
  expect(ran.map(r => r.init?.timeoutMs)).toEqual([300000, 300000, 300000, 300000, 120000])
})
