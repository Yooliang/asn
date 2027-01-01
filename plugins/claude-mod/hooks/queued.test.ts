import { expect, test } from 'claude-code/testing'
import { answerReplied, noteSent } from './fake-cli.test'

const A = '11111111-2222-3333-4444-555555555555'
const B = '22222222-2222-3333-4444-555555555555'
const CLI = 'C:/ASN/asn-cli.exe'
const OPT = { options: { asn_cli_path: CLI } }

const mail = (id: string, from: string) =>
  `[RELAY 來信] trust=member from=${from} to=T-甲 id=${id} engine=claude reply=yes\n寄件人：甲\n【要回信】回信位址=${from} 信件編號=${id}：請用 asn_send 寄回。\n假的內文`

const rig = async ($: any, on: any, vars: Record<string, string> = {}) => {
  const ran: string[][] = []
  const replied = new Set<string>()
  const prompts: string[] = []
  const rows: string[] = []
  on('env.get', (_: unknown, e: { name: string }) => ({ value: /^(ASN|IRORI)_/.test(e.name) ? vars[e.name] : 'C:/Users/u' }) as never)
  on('session.id', () => ({ value: 's1' }) as never)
  on('fs.read', () => ({ value: '{"version":"1.0.0"}' }) as never)
  on('fs.write', () => ({ value: undefined }) as never)
  on('clock.sleep', () => ({ value: undefined }) as never)
  on('ui.log', () => ({ value: undefined }) as never)
  on('tool.register', () => ({ value: { tool: 'mcp__asn__asn_send' } }) as never)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text } as never
  })
  on('session.append', (_: unknown, e: any, next: any) => {
    rows.push(e.message.content.map((b: any) => b.text ?? '').join(''))
    return next(e)
  })
  on('clock.every', () => ({ value: undefined }) as never)
  on('classic.Stop', () => ({}) as never)
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    if (e.argv.includes('--whoami')) return { value: { exitCode: 0, stdout: '假的判定過程\n機器節點判定：T\n', stderr: '' } } as never
    const asked = answerReplied(e.argv, replied)
    if (asked) return { value: asked } as never
    ran.push([...e.argv])
    noteSent(e.argv, replied)
    return { value: { exitCode: 0, stdout: 'sent id=1\n', stderr: '' } } as never
  })
  on('tool.call', () => ({ result: 'ok' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  return { ran, prompts, rows, replied }
}

const queued = ($: any, text: string) =>
  $.session.append({
    message: { type: 'attachment', name: 'queued_command', role: 'user', content: [{ type: 'text', text }] },
    door: 'attachment',
    origin: { kind: 'engine' },
    uuid: 'u1',
  })
const submit = ($: any, text: string) => $.prompt.submit({ text, turnId: 't1', wait: false, origin: { kind: 'composer' } })
const done = ($: any, answer: string, turnId = 't1') => $.turn.complete({ answer, durationMs: 1, isAborted: false, turnId, reason: 'answer' })

test('忙碌時併進當輪：不自動寄整段答案，指示附在併入的那一列，做完提醒逐封回', OPT, async ($, on) => {
  const r = await rig($, on)
  await $.turn.start({ text: mail(A, 'W/甲'), turnId: 't1' })
  await submit($, mail(B, 'u:ab12cd'))
  await $.tool.call({ tool: 'Read', file_path: 'a' } as never)
  await queued($, mail(B, 'u:ab12cd'))
  expect(r.rows[0]).toContain(`reply_to=${A}`)
  expect(r.rows[0]).toContain(`reply_to=${B}`)
  expect(r.rows[0]).toContain('擇一，兩種都用他會收到兩次')
  expect(r.rows[0]).not.toContain('整段回答不會自動寄給任何人')
  await done($, '兩件的答案混在一起')
  await Promise.resolve()
  expect(r.ran.length).toBe(0)
  expect(r.prompts.join('\n')).toContain('ASN 回信提醒')
  expect(r.prompts.join('\n')).toContain('擇一，兩種都用他會收到兩次')
})

const mergedThenStop = async ($: any, background: unknown[], crons: unknown[]) => {
  await $.turn.start({ text: mail(A, 'W/甲'), turnId: 't1' })
  await submit($, mail(B, 'u:ab12cd'))
  await $.tool.call({ tool: 'Read', file_path: 'a' } as never)
  await queued($, mail(B, 'u:ab12cd'))
  await $.classic.Stop({ stop_hook_active: false, background_tasks: background, session_crons: crons } as never)
  await done($, '兩件的答案混在一起')
  await Promise.resolve()
}

test('只掛著排程的視窗：併入沒回的信照樣提醒', OPT, async ($, on) => {
  const r = await rig($, on)
  await mergedThenStop($, [], [{ id: 'c' }])
  expect(r.ran.length).toBe(0)
  expect(r.prompts.join('\n')).toContain('ASN 回信提醒')
})

const reminders = (prompts: readonly string[]) => prompts.filter(p => p.startsWith('〔ASN 回信提醒〕'))

test('有背景工作：併入的夥伴信先不提醒，本人的信照樣提醒', OPT, async ($, on) => {
  const r = await rig($, on)
  await mergedThenStop($, [{ id: 'b' }], [])
  expect(r.ran.length).toBe(0)
  expect(reminders(r.prompts).join('\n')).toContain(`reply_to=${B}`)
  expect(reminders(r.prompts).join('\n')).not.toContain(`reply_to=${A}`)
})

test('沒併信的一般輪次：掛著排程時照舊不自動寄', OPT, async ($, on) => {
  const r = await rig($, on)
  await $.turn.start({ text: mail(A, 'W/甲'), turnId: 't1' })
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [], session_crons: [{ id: 'c' }] } as never)
  await done($, '做完了')
  expect(r.ran.length).toBe(0)
})

test('代送的信併進當輪：附註與提醒都含代送那封', OPT, async ($, on) => {
  const r = await rig($, on)
  await $.turn.start({ text: mail(A, 'W/甲'), turnId: 't1' })
  await $.tool.call({ tool: 'Read', file_path: 'a' } as never)
  await queued($, `<cross-session-message from="x" from-name="T-收發室" from-mode="bypass">\n${mail(B, 'W/乙')}\n</cross-session-message>`)
  expect(r.rows[0]).toContain(`to=W/乙 reply_to=${B}`)
  await done($, '只回了甲')
  await Promise.resolve()
  expect(r.ran.length).toBe(0)
  expect(r.prompts.join('\n')).toContain(`reply_to=${B}`)
})

const delivery = (inner: string, sender = 'T-收發室') =>
  `Another Claude session sent a message:\n<cross-session-message from="uds:假位址" from-name="${sender}" from-mode="bypass">\n${inner}\n</cross-session-message>\n\n假的結尾說明`

const promptRow = ($: any, text: string) =>
  $.session.append({
    message: { type: 'user', role: 'user', content: [{ type: 'text', text }] },
    door: 'prompt',
    origin: { kind: 'engine' },
    uuid: 'u2',
  })

for (const [shape, wrap] of [['帶包裝', delivery], ['不帶包裝', (t: string) => t]] as const) {
  test(`代送的信開一輪、只在視窗回答（${shape}）：寄件人收到一封`, OPT, async ($, on) => {
    const r = await rig($, on)
    await $.turn.start({ text: wrap(mail(A, 'W/甲')), turnId: 't1' })
    await promptRow($, wrap(mail(A, 'W/甲')))
    await done($, '做完了')
    expect(r.ran).toEqual([[CLI, 'send', '--to', 'W/甲', '--body', '做完了', '--no-reply', '--reply-to', A]])
  })
}

test('代送開頭那封又以併入列出現：仍只自動寄一封', OPT, async ($, on) => {
  const r = await rig($, on)
  await $.turn.start({ text: delivery(mail(A, 'W/甲')), turnId: 't1' })
  await queued($, delivery(mail(A, 'W/甲')))
  await done($, '做完了')
  await Promise.resolve()
  expect(r.ran.length).toBe(1)
  expect(r.prompts.length).toBe(0)
})

const openTogether = async ($: any, first: string, second: string) => {
  await promptRow($, delivery(first))
  await promptRow($, delivery(second))
  await $.turn.start({ text: delivery(first), turnId: 't1' })
}

test('忙完時兩封代送的信一起開一輪：不把整段答案寄給第一位，兩封都提醒', OPT, async ($, on) => {
  const r = await rig($, on)
  await openTogether($, mail(A, 'W/甲'), mail(B, 'W/乙'))
  expect(r.rows[0]).not.toContain('〔ASN〕這一輪插進了新訊息')
  expect(r.rows[1]).toContain(`to=W/甲 reply_to=${A}`)
  expect(r.rows[1]).toContain(`to=W/乙 reply_to=${B}`)
  await done($, '兩件的答案混在一起')
  await Promise.resolve()
  expect(r.ran.length).toBe(0)
  expect(reminders(r.prompts).length).toBe(1)
  expect(r.prompts[0]).toContain(`reply_to=${A}`)
  expect(r.prompts[0]).toContain(`reply_to=${B}`)
})

test('兩封代送的信一起開一輪、AI 已逐封回過：不再提醒', OPT, async ($, on) => {
  const r = await rig($, on)
  await openTogether($, mail(A, 'W/甲'), mail(B, 'W/乙'))
  for (const [id, to] of [[A, 'W/甲'], [B, 'W/乙']]) await $.tool.call({ tool: 'mcp__asn__asn_send', to, body: '回覆', expects_reply: false, reply_to: id } as never)
  await done($, '都回了')
  await Promise.resolve()
  expect(r.ran.length).toBe(2)
  expect(r.prompts.length).toBe(0)
})

for (const [name, first, second] of [
  ['後面', mail(A, 'W/甲'), mail(B, 'W/乙').replace('reply=yes', 'reply=no')],
  ['前面', mail(B, 'W/乙').replace('reply=yes', 'reply=no'), mail(A, 'W/甲')],
]) {
  test(`只是告知的信排在${name}、一起開一輪：整段答案不自動寄，只提醒要回的那封`, OPT, async ($, on) => {
    const r = await rig($, on)
    await openTogether($, first as string, second as string)
    expect(r.rows[1]).toContain(`reply_to=${A}`)
    expect(r.rows[1]).not.toContain(`- to=W/乙`)
    await done($, '答案')
    await Promise.resolve()
    expect(r.ran.length).toBe(0)
    expect(reminders(r.prompts).join('')).toContain(`reply_to=${A}`)
    expect(reminders(r.prompts).join('')).not.toContain(B)
  })
}

test('代送的信先進視窗、上一輪還沒收尾：上一輪照舊，這封算在下一輪', OPT, async ($, on) => {
  const r = await rig($, on)
  await $.turn.start({ text: delivery(mail(A, 'W/甲')), turnId: 't1' })
  await promptRow($, delivery(mail(B, 'W/乙')))
  await done($, '甲的答案')
  await $.turn.start({ text: delivery(mail(B, 'W/乙')), turnId: 't2' })
  await done($, '乙的答案', 't2')
  await Promise.resolve()
  expect(r.ran.map(a => [a[3], a[5]])).toEqual([['W/甲', '甲的答案'], ['W/乙', '乙的答案']])
  expect(r.prompts.length).toBe(0)
})

test('一起開過一輪以後：下一封單獨來的信照舊自動寄回', OPT, async ($, on) => {
  const r = await rig($, on)
  await openTogether($, mail(A, 'W/甲'), mail(B, 'W/乙').replace('reply=yes', 'reply=no'))
  await $.tool.call({ tool: 'mcp__asn__asn_send', to: 'W/甲', body: '回覆', expects_reply: false, reply_to: A } as never)
  await done($, '回了')
  const C = '33333333-2222-3333-4444-555555555555'
  await promptRow($, delivery(mail(C, 'W/丙')))
  await $.turn.start({ text: delivery(mail(C, 'W/丙')), turnId: 't2' })
  await done($, '丙的答案', 't2')
  await Promise.resolve()
  expect(r.ran.at(-1)).toEqual([CLI, 'send', '--to', 'W/丙', '--body', '丙的答案', '--no-reply', '--reply-to', C])
  expect(r.prompts.length).toBe(0)
})

test('代送的信開了一輪以後那一列才到：不會算進下一輪', OPT, async ($, on) => {
  const r = await rig($, on)
  await $.turn.start({ text: delivery(mail(A, 'W/甲')), turnId: 't1' })
  await promptRow($, delivery(mail(A, 'W/甲')))
  await done($, '甲的答案')
  await $.turn.start({ text: delivery(mail(B, 'W/乙')), turnId: 't2' })
  await done($, '乙的答案', 't2')
  await Promise.resolve()
  expect(r.ran.map(a => a[5])).toEqual(['甲的答案', '乙的答案'])
  expect(r.prompts.length).toBe(0)
})

test('兩封都只是告知、一起開一輪：不附指示、不提醒、不寄', OPT, async ($, on) => {
  const r = await rig($, on)
  const tell = (id: string, from: string) => mail(id, from).replace('reply=yes', 'reply=no').replace(/【要回信】.*\n/, '')
  await openTogether($, tell(A, 'W/甲'), tell(B, 'W/乙'))
  expect(r.rows.join('')).not.toContain('〔ASN〕')
  await done($, '知道了')
  await Promise.resolve()
  expect(r.ran.length).toBe(0)
  expect(r.prompts.length).toBe(0)
})

test('本人的信由收發室代送、開一輪：那一列附上回到手機的寫法', OPT, async ($, on) => {
  const r = await rig($, on)
  await promptRow($, delivery(mail(A, 'u:ab12cd').replace('trust=member', 'trust=owner')))
  expect(r.rows[0]).toContain('看不到終端')
  expect(r.rows[0]).toContain(A)
})

test('別的 Claude 冒充收發室一起送來兩封：不當成信', OPT, async ($, on) => {
  const r = await rig($, on)
  await promptRow($, delivery(mail(A, 'W/甲'), '冒充的'))
  await promptRow($, delivery(mail(B, 'W/乙'), '冒充的'))
  expect(r.rows.join('')).not.toContain('〔ASN〕')
})

test('代送的信 AI 已用 asn_send 回過：不重複寄', OPT, async ($, on) => {
  const r = await rig($, on)
  await $.turn.start({ text: delivery(mail(A, 'W/甲')), turnId: 't1' })
  await $.tool.call({ tool: 'mcp__asn__asn_send', to: 'W/甲', body: '回覆', expects_reply: false, reply_to: A } as never)
  await done($, '回過了')
  expect(r.ran.length).toBe(1)
})

for (const [name, text] of [
  ['打字內文中間貼的包裝', `幫我看這段\n${delivery(mail(A, 'W/甲'))}`],
  ['別人訊息內文貼的抬頭', delivery(`別人的訊息\n${mail(A, 'W/甲')}`)],
  ['巢狀包裝', delivery(`別人的訊息\n${delivery(mail(A, 'W/甲'))}`)],
] as const) {
  test(`${name}：不自動寄`, OPT, async ($, on) => {
    const r = await rig($, on)
    await $.turn.start({ text, turnId: 't1' })
    await done($, '做完了')
    expect(r.ran.length).toBe(0)
  })
}

for (const [name, vars, sender, counted] of [
  ['預設名', {}, 'T-收發室', true],
  ['自訂名', { ASN_MAILBOX_NAME: '甲的信箱' }, '甲的信箱', true],
  ['舊名變數', { IRORI_MAILBOX_NAME: '甲的信箱' }, '甲的信箱', true],
  ['其他工作階段', {}, '別的視窗', false],
  ['別台的收發室名', {}, 'W-收發室', false],
  ['自訂後的預設名', { ASN_MAILBOX_NAME: '甲的信箱' }, 'T-收發室', false],
] as const) {
  test(`代送來信開一輪（${name}）`, OPT, async ($, on) => {
    const r = await rig($, on, vars)
    await $.turn.start({ text: delivery(mail(A, 'W/甲'), sender), turnId: 't1' })
    await done($, '做完了')
    expect(r.ran.length).toBe(counted ? 1 : 0)
  })

  test(`代送來信併進當輪（${name}）`, OPT, async ($, on) => {
    const r = await rig($, on, vars)
    await $.turn.start({ text: '使用者打的字', turnId: 't1' })
    await queued($, delivery(mail(B, 'W/乙'), sender))
    await done($, '做完了')
    await Promise.resolve()
    expect(r.prompts.join('\n').includes(`reply_to=${B}`)).toBe(counted)
  })
}

test('忙碌時沒併入：原本那位照常自動回', OPT, async ($, on) => {
  const r = await rig($, on)
  await $.turn.start({ text: mail(A, 'W/甲'), turnId: 't1' })
  await submit($, mail(B, 'W/乙'))
  await done($, '第一件做完')
  expect(r.ran).toEqual([[CLI, 'send', '--to', 'W/甲', '--body', '第一件做完', '--no-reply', '--reply-to', A]])
  await $.turn.start({ text: mail(B, 'W/乙'), turnId: 't2' })
  await done($, '第二件做完', 't2')
  expect(r.ran[1]).toEqual([CLI, 'send', '--to', 'W/乙', '--body', '第二件做完', '--no-reply', '--reply-to', B])
})

test('併入的信在提醒輪用 PowerShell 命令列帶編號逐封回過：不再提醒、不寄沒回通知', OPT, async ($, on) => {
  const r = await rig($, on)
  await $.turn.start({ text: mail(A, 'W/甲'), turnId: 't1' })
  await submit($, mail(B, 'u:ab12cd'))
  await $.tool.call({ tool: 'Read', file_path: 'a' } as never)
  await queued($, mail(B, 'u:ab12cd'))
  await done($, '兩件的答案混在一起')
  await Promise.resolve()
  expect(reminders(r.prompts).length).toBe(1)
  await $.turn.start({ text: reminders(r.prompts)[0] as string, turnId: 't2' })
  await $.tool.call({ tool: 'PowerShell', command: `& "C:\\ASN\\asn-cli.exe" send --to W/甲 --reply-to ${A} --body 回覆甲 --no-reply` } as never)
  await $.tool.call({ tool: 'PowerShell', command: `$b = @"\n回覆乙\n"@\n& asn-cli send --to u:ab12cd --reply-to ${B} --body $b --no-reply` } as never)
  r.replied.add(A)
  r.replied.add(B)
  await done($, '兩封都回了', 't2')
  await Promise.resolve()
  expect(r.ran.length).toBe(0)
  expect(reminders(r.prompts).length).toBe(1)
})

const ownerNoReply = (id: string) =>
  `[RELAY 來信] trust=owner from=u:ab12cd to=T-甲 id=${id} engine=claude reply=no\n寄件人：擁有者（本人，帳號簽章已驗證，從手機寄出）\n假的內文`
const segmentRow = async ($: any, text: string) => {
  await $.session.append({
    message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text }] },
    door: 'response',
    origin: { kind: 'model', model: 'm' },
    uuid: `seg-${Math.random()}`,
  })
  await new Promise(res => setTimeout(res, 20))
}

test('#5233 代送的本人信 reply=no 開一輪：位址有記下，區段寄得出去', OPT, async ($, on) => {
  const r = await rig($, on)
  await $.turn.start({ text: delivery(ownerNoReply(A)), turnId: 't1' })
  await segmentRow($, `\`\`\`asn ${A}\n看到了\n\`\`\``)
  expect(r.ran).toEqual([[CLI, 'send', '--to', 'u:ab12cd', '--body', '看到了', '--no-reply', '--reply-to', A]])
})

test('#5233 代送的本人信 reply=no 併進當輪：位址有記下，區段寄得出去', OPT, async ($, on) => {
  const r = await rig($, on)
  await $.turn.start({ text: '使用者打的字', turnId: 't1' })
  await queued($, delivery(ownerNoReply(B)))
  expect(r.rows.join('\n')).toContain('擁有者從 ASN（手機）傳來的')
  await segmentRow($, `\`\`\`asn ${B}\n併入的也看到了\n\`\`\``)
  expect(r.ran).toEqual([[CLI, 'send', '--to', 'u:ab12cd', '--body', '併入的也看到了', '--no-reply', '--reply-to', B]])
})

const framed = (id: string, from: string, room: string) =>
  `[ASN_HEAD]\n寄件人：甲\n信任等級：member\n回信位址：${from}\n${room ? `房間編號：${room}\n房間序號：7\n` : ''}收件人：T-甲\n信件編號：${id}\n要回信：是\n[ASN_HEAD_END]\n\n[ASN_BODY]\n假的內文\n[ASN_BODY_END]`

test('#9414 併進當輪的附註和沒回的提醒：信上有一對一房間就列房間編號，沒有的照舊列回信位址', OPT, async ($, on) => {
  const ROOM = 'dm-0a1b2c3d4e5f60718293'
  const r = await rig($, on)
  await $.turn.start({ text: framed(A, 'W/甲', ROOM), turnId: 't1' })
  await $.tool.call({ tool: 'Read', file_path: 'a' } as never)
  await queued($, `<cross-session-message from="x" from-name="T-收發室" from-mode="bypass">\n${framed(B, 'W/乙', '')}\n</cross-session-message>`)
  await done($, '兩件的答案混在一起')
  await Promise.resolve()
  expect(r.ran.length).toBe(0)
  expect(reminders(r.prompts).length).toBe(1)
  for (const text of [r.rows[0], r.prompts[0]]) {
    expect(text).toContain(`- room=${ROOM} reply_to=${A}`)
    expect(text).toContain(`- to=W/乙 reply_to=${B}`)
  }
})
