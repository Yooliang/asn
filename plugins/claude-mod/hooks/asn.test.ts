import { expect, test } from 'claude-code/testing'
import { buildNoteArgv, buildSendArgv, guardBash, mentionsPersonSignature, startNotice } from './lib'

const CLI = { asnCliPath: 'C:/ASN/asn-cli.exe' }

test('argv：--reply／--no-reply／--reply-to／--room', () => {
  expect(buildSendArgv({ to: 'W/W-政策', body: 'hi', expects_reply: true }, CLI)).toEqual({
    argv: ['C:/ASN/asn-cli.exe', 'send', '--to', 'W/W-政策', '--body', 'hi', '--reply'],
  })
  expect(buildSendArgv({ to: 'PC1', body: 'hi', expects_reply: false, reply_to: '  abc ' }, CLI)).toEqual({
    argv: ['C:/ASN/asn-cli.exe', 'send', '--to', 'PC1', '--body', 'hi', '--no-reply', '--reply-to', 'abc'],
  })
  expect(buildSendArgv({ room: 'r1', body: 'hi' }, CLI)).toEqual({
    argv: ['C:/ASN/asn-cli.exe', 'send', '--room', 'r1', '--body', 'hi'],
  })
})

test('#2040 asn_set_note：給內容就整份換掉，空的清掉，不給只看；換行原樣帶過去', () => {
  const cli = CLI.asnCliPath
  expect(buildNoteArgv({ text: ' 第一行\n--第二行 ' }, CLI)).toEqual({ argv: [cli, 'note', 'set', '第一行\n--第二行'] })
  expect(buildNoteArgv({ text: ' \n' }, CLI)).toEqual({ argv: [cli, 'note', 'clear'] })
  expect(buildNoteArgv({ text: '' }, CLI)).toEqual({ argv: [cli, 'note', 'clear'] })
  expect(buildNoteArgv({}, CLI)).toEqual({ argv: [cli, 'note', 'show'] })
  for (const [i, c] of [[{ text: 3 }, CLI], [{ text: null }, CLI], [{ text: 'x' }, {}]] as const) expect('error' in buildNoteArgv(i, c as never)).toBe(true)
})

test('#9410 argv：一對一房間要說 expects_reply 才寄，帶得出旗標與房間序號；群組照舊', () => {
  const room = 'dm-0123456789abcdef0123', argv = ['C:/ASN/asn-cli.exe', 'send', '--room', room, '--body', 'hi']
  expect('error' in buildSendArgv({ room, body: 'hi' }, CLI)).toBe(true)
  expect(buildSendArgv({ room, body: 'hi', expects_reply: true }, CLI)).toEqual({ argv: [...argv, '--reply'] })
  expect(buildSendArgv({ room: ` ${room} `, body: 'hi', expects_reply: false, reply_to: '12' }, CLI)).toEqual({ argv: [...argv, '--no-reply', '--reply-to', '12'] })
  expect(buildSendArgv({ room: 'g1', body: 'hi', expects_reply: true }, CLI)).toEqual({ argv: ['C:/ASN/asn-cli.exe', 'send', '--room', 'g1', '--body', 'hi'] })
})

test('argv：缺欄位一律回錯誤，不組命令', () => {
  expect('error' in buildSendArgv({ to: 'X', body: 'hi' }, CLI)).toBe(true)
  expect('error' in buildSendArgv({ to: 'X', room: 'r', body: 'hi', expects_reply: true }, CLI)).toBe(true)
  expect('error' in buildSendArgv({ body: 'hi' }, CLI)).toBe(true)
  expect('error' in buildSendArgv({ to: 'X', expects_reply: true }, CLI)).toBe(true)
  expect('error' in buildSendArgv({ to: 'X', body: 'hi', expects_reply: true }, {})).toBe(true)
})

test('argv：本人簽章字樣被擋（路徑、to、reply_to），內文不受限', () => {
  for (const bad of ['--as_person', 'x-asn-user', 'as-person']) {
    expect('error' in buildSendArgv({ to: 'X', body: 'hi', expects_reply: true, reply_to: bad }, CLI)).toBe(true)
    expect('error' in buildSendArgv({ to: bad, body: 'hi', expects_reply: true }, CLI)).toBe(true)
  }
  expect('error' in buildSendArgv({ to: 'X', body: 'hi', expects_reply: true }, { asnCliPath: 'C:/x/as_person/asn-cli.exe' })).toBe(true)
  expect('argv' in buildSendArgv({ to: 'X', body: '討論 x-asn-user 標頭', expects_reply: false }, CLI)).toBe(true)
})

test('Bash 守門：--to 沒旗標擋、有旗標與 --room 放行', () => {
  const need = '請加 --reply 或 --no-reply，或改用 asn_send 工具'
  expect(guardBash('node scripts/send.mjs --to PC1 --body hi')).toBe(need)
  expect(guardBash('asn send --to PC1 --body hi')).toBe(need)
  expect(guardBash('"C:/ASN/asn-cli.exe" send --to PC1 --reply-to abc --body hi')).toBe(need)
  expect(guardBash('node send.mjs --to PC1 --body hi --reply')).toBeUndefined()
  expect(guardBash('asn send --to PC1 --body hi --no-reply')).toBeUndefined()
  expect(guardBash('node send.mjs --room r1 --body hi')).toBeUndefined()
  expect(guardBash('ls -la')).toBeUndefined()
  expect(guardBash('asn recv --once')).toBeUndefined()
})

test('Bash 守門：多行續行（Bash \\／PowerShell 反引號）的寄信指令照同一條看（#8736）', () => {
  const need = '請加 --reply 或 --no-reply，或改用 asn_send 工具'
  expect(guardBash('asn send --to PC1 \\\n  --no-reply --body hi')).toBeUndefined()
  expect(guardBash('asn send --to PC1 `\n  --reply --body hi')).toBeUndefined()
  expect(guardBash('asn send --to PC1 \\\r\n  --no-reply')).toBeUndefined()
  expect(guardBash('asn send --to PC1 \\\n  --body hi')).toBe(need)
  expect(guardBash('asn send --to PC1 --no-reply \\\n  --as_person')).toContain('本人簽章')
  expect(guardBash('asn send --to PC1\n--no-reply')).toBe(need)
  expect(guardBash('asn send --to PC1 \\\\\n  --no-reply')).toBe(need)
  expect(guardBash('asn send --to PC1 ``\n  --no-reply')).toBe(need)
})

test('Bash 守門：本人簽章相關一律擋（即使有旗標）', () => {
  expect(guardBash('node send.mjs --to X --body hi --reply --person')).toContain('本人簽章')
  expect(guardBash('ASN_USER_TOKEN=1 asn send --to X --body hi --no-reply')).toContain('本人簽章')
  expect(guardBash('asn send --room r --body hi -H "x-asn-user: Bearer a"')).toContain('本人簽章')
  expect(mentionsPersonSignature('as_person')).toBe(true)
  expect(mentionsPersonSignature('hello')).toBe(false)
})

test('Bash 守門：只認真正的指令呼叫，引號／heredoc 裡的字不算', () => {
  const need = '請加 --reply 或 --no-reply，或改用 asn_send 工具'
  // 不擋：commit 訊息、PR 描述、heredoc 內文、echo 裡出現寄信字樣
  expect(guardBash('git commit -m "改 asn send --to X 的守門；send.mjs --to Y"')).toBeUndefined()
  expect(guardBash("git commit -m 'asn-cli send --to X --body hi'")).toBeUndefined()
  expect(guardBash('gh pr create --title t --body "用 node scripts/send.mjs --to X --body hi 寄信"')).toBeUndefined()
  expect(guardBash('git commit -F - <<EOF\nnode send.mjs --to X --body hi\nasn send --to X\nEOF')).toBeUndefined()
  expect(guardBash("git commit -F - <<'EOF'\nasn-cli send --to X --as_person\nEOF\ngit push")).toBeUndefined()
  expect(guardBash('echo "asn send --to X"')).toBeUndefined()
  // 要擋：真的指令呼叫（行首、&& 後、環境變數前導、Windows 路徑）沒旗標
  expect(guardBash('node scripts/send.mjs --to X --body hi')).toBe(need)
  expect(guardBash('cd x && asn-cli send --to X')).toBe(need)
  expect(guardBash('echo hi; asn send --to X --body hi')).toBe(need)
  expect(guardBash('cat f | node send.mjs --to X')).toBe(need)
  expect(guardBash('FOO=1 asn-cli.exe send --to X')).toBe(need)
  expect(guardBash('"C:\\ASN\\asn-cli.exe" send --to X --body hi')).toBe(need)
  expect(guardBash('git commit -F - <<EOF\nx\nEOF\nasn send --to X')).toBe(need)
  // 放行：有旗標、--room
  expect(guardBash('cd x && asn-cli send --to X --no-reply')).toBeUndefined()
  expect(guardBash('node scripts/send.mjs --to X --body hi --reply')).toBeUndefined()
  expect(guardBash('asn send --room r --body hi')).toBeUndefined()
  // 簽章字樣仍擋（在真正的呼叫裡）
  expect(guardBash('cd x && asn-cli send --to X --no-reply --as_person')).toContain('本人簽章')
  expect(guardBash('ASN_USER_TOKEN=1 asn send --room r --body hi')).toContain('本人簽章')
})

test('外掛本體：asn_send 走 $.process.run、缺欄位不執行', { options: { asn_cli_path: 'C:/ASN/asn-cli.exe' } }, async ($, on) => {
  const ran: string[][] = []
  const named: string[] = []
  on('tool.register', (_, e) => {
    named.push((e as { name: string }).name)
    return { value: { tool: `mcp__asn__${(e as { name: string }).name}` } } as never
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    ran.push([...(e as { argv: string[] }).argv])
    return { value: { exitCode: 0, stdout: 'sent id=1\n', stderr: '' } } as never
  })
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect([...named].sort()).toEqual(['asn_send', 'asn_set_note', 'asn_status', 'asn_who'])
  const denied = await $.tool.call({ tool: 'Bash', command: 'node send.mjs --to X --body hi' })
  expect(denied.deny).toContain('--reply')
  const ok = await $.tool.call({ tool: 'Bash', command: 'node send.mjs --to X --body hi --no-reply' })
  expect(ok.deny).toBeUndefined()

  const sent = await $.tool.call({ tool: 'mcp__asn__asn_send', to: 'PC1', body: 'hi', expects_reply: false } as never)
  expect(ran).toEqual([['C:/ASN/asn-cli.exe', 'send', '--to', 'PC1', '--body', 'hi', '--no-reply']])
  expect(JSON.stringify(sent)).toContain('sent id=1')
  // 註冊工具沒有輸出 schema：引擎只收字串或內容區塊陣列（10-22 實際載入時物件被拒）
  expect(typeof (sent as { result: unknown }).result).toBe('string')

  await $.tool.call({ tool: 'mcp__asn__asn_send', to: 'PC1', body: 'hi' } as never)
  expect(ran.length).toBe(1)

  const noted = await $.tool.call({ tool: 'mcp__asn__asn_set_note', text: '記得交接' } as never)
  expect(ran.slice(1)).toEqual([['C:/ASN/asn-cli.exe', 'note', 'set', '記得交接']])
  expect(JSON.stringify(noted)).toContain('sent id=1')
})

const DEFAULT_CLI = 'C:\\Users\\u\\AppData\\Local\\ASN\\asn-cli.exe'
const autoFind = async ($: any, on: any, present: boolean) => {
  const ran: string[][] = []
  on('tool.register', () => ({ value: { tool: 'mcp__asn__asn_send' } }) as never)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('env.get', () => ({ value: 'C:\\Users\\u\\AppData\\Local' }) as never)
  on('fs.stat', (_: unknown, e: { path: string }) => {
    if (present && e.path.replace(/\\/g, '/').endsWith('AppData/Local/ASN/asn-cli.exe')) return { value: { kind: 'file', size: 1, mtimeMs: 0, isLink: false } } as never
    throw new Error('ENOENT')
  })
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: 'sent id=2\n', stderr: '' } } as never
  })
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const sent = await $.tool.call({ tool: 'mcp__asn__asn_send', to: 'PC1', body: 'hi', expects_reply: false } as never)
  return { ran, sent }
}

test('自動找預設 asn-cli：LOCALAPPDATA 下存在就用它', { options: { asn_cli_path: '' } }, async ($, on) => {
  const { ran, sent } = await autoFind($, on, true)
  expect(ran).toEqual([[DEFAULT_CLI, 'send', '--to', 'PC1', '--body', 'hi', '--no-reply']])
  expect(typeof (sent as { result: unknown }).result).toBe('string')
})

test('自動找預設 asn-cli：都沒有就回清楚的錯誤字串、不執行', { options: { asn_cli_path: '' } }, async ($, on) => {
  const { ran, sent } = await autoFind($, on, false)
  expect(ran.length).toBe(0)
  const r = (sent as { result: unknown }).result
  expect(typeof r).toBe('string')
  expect(r as string).toContain('尚未設定')
})

const linuxFind = async ($: any, on: any, note: string | undefined, exists: boolean) => {
  const ran: string[][] = []
  on('tool.register', () => ({ value: { tool: 'mcp__asn__asn_send' } }) as never)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  const vars: Record<string, string> = { HOME: '/home/u' }
  on('env.get', (_: unknown, e: { name: string }) => ({ value: vars[e.name] }) as never)
  on('fs.stat', (_: unknown, e: { path: string }) => {
    if (exists && e.path === '/tmp/.mount_a/usr/bin/asn-cli') return { value: { kind: 'file', size: 1, mtimeMs: 0, isLink: false } } as never
    throw new Error('ENOENT')
  })
  on('fs.read', (_: unknown, e: { path: string }) => {
    if (note !== undefined && e.path === '/home/u/.asn/cli.json') return { value: note } as never
    throw new Error('ENOENT')
  })
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: 'sent id=2\n', stderr: '' } } as never
  })
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const sent = await $.tool.call({ tool: 'mcp__asn__asn_send', to: 'PC1', body: 'hi', expects_reply: false } as never)
  return { ran, text: (sent as { result: unknown }).result as string }
}
const NOTE = '{"path":"/tmp/.mount_a/usr/bin/asn-cli"}'

test('不是 Windows：用 ASN 記在 ~/.asn/cli.json 的位置寄', { options: { asn_cli_path: '' } }, async ($, on) => {
  const { ran } = await linuxFind($, on, NOTE, true)
  expect(ran).toEqual([['/tmp/.mount_a/usr/bin/asn-cli', 'send', '--to', 'PC1', '--body', 'hi', '--no-reply']])
})

test('不是 Windows：記的位置已經不在（ASN 關了），說要先打開 ASN、不執行', { options: { asn_cli_path: '' } }, async ($, on) => {
  const { ran, text } = await linuxFind($, on, NOTE, false)
  expect(ran.length).toBe(0)
  expect(text).toContain('先把這台的 ASN 打開')
})

for (const bad of [undefined, '', 'null', '{"path":3}', '{"path":"asn-cli"}']) {
  test(`不是 Windows：沒有記或記壞了（${bad}）不執行`, { options: { asn_cli_path: '' } }, async ($, on) => {
    const { ran, text } = await linuxFind($, on, bad, true)
    expect(ran.length).toBe(0)
    expect(text).toContain('尚未設定')
  })
}

test('開窗提示：帶版本、指向 asn 技能；版本空白時不留空', () => {
  expect(startNotice('0.1.33')).toContain('ASN 0.1.33')
  expect(startNotice('0.1.33')).toContain('asn 技能')
  expect(startNotice('  ')).toContain('（版本不明）')
})

test('系統提示最後多一段 asn:installed（session、帶版本），原有段落不動', async ($, on) => {
  const base = [
    { id: 'intro', text: 'A', scope: 'shared' },
    { id: 'tone', text: 'B', scope: 'session' },
  ]
  on('fs.read', () => ({ value: JSON.stringify({ name: 'asn', version: '9.8.7' }) }) as never)
  on('prompt.compose', () => ({ sections: base }) as never)
  const r = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] })
  expect(r.sections.slice(0, 2)).toEqual(base)
  const last = r.sections[r.sections.length - 1]
  expect(r.sections.length).toBe(3)
  expect(last.id).toBe('asn:installed')
  expect(last.scope).toBe('session')
  expect(last.text).toContain('ASN 9.8.7')
  expect(last.text).toContain('asn 技能')
})

test('開窗不再用 session.append 附提示', async ($, on) => {
  let appended = 0
  on('env.get', () => ({ value: 'C:/Users/u' }) as never)
  on('session.id', () => ({ value: 's1' }) as never)
  on('fs.read', () => ({ value: '{"version":"1.0.0"}' }) as never)
  on('fs.write', () => ({ value: undefined }) as never)
  on('ui.log', () => ({ value: undefined }) as never)
  on('tool.register', () => ({ value: { tool: 'mcp__asn__asn_send' } }) as never)
  on('session.append', (_: unknown, e: unknown, next: (x: unknown) => unknown) => {
    appended++
    return next(e) as never
  })
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  const out = await $.session.start({ cwd: '/x', surface: 'terminal', isInteractive: true })
  expect(out).toMatchObject({ cwd: '/x' })
  expect(appended).toBe(0)
})
