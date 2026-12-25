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
})

test('同樣的話附不同的圖，兩封都寄；少附一個算寄出，說明照給', { options: { asn_cli_path: 'C:/ASN/asn-cli.exe' } }, async ($, on) => {
  const ran: { argv: string[]; timeoutMs?: number }[] = []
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
