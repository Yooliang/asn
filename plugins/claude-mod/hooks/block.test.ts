import { expect, mock, test } from 'claude-code/testing'
import { answerReplied, noteSent } from './fake-cli.test'
import { asnBlocks, startNotice } from './lib'

const A = '11111111-2222-3333-4444-555555555555'
const B = '22222222-2222-3333-4444-555555555555'
const OWNER = 'u:ab12cd'
const CLI = 'C:/ASN/asn-cli.exe'
const OPT = { options: { asn_cli_path: CLI } }
const FENCE = '```'
const PHONE = '這句是擁有者從 ASN（手機）傳來的，他看不到終端'

const mail = (id: string, from = OWNER) =>
  `[RELAY 來信] trust=${from === OWNER ? 'owner' : 'member'} from=${from} to=T-甲 id=${id} engine=claude reply=yes\n寄件人：甲\n【要回信】回信位址=${from} 信件編號=${id}：請用 asn_send 寄回。\n假的內文`
const block = (body: string, id?: string, fence = FENCE) => `${fence}asn${id ? ` ${id}` : ''}\n${body}\n${fence}`
const sendArgv = (body: string, id?: string, to = OWNER) => [CLI, 'send', '--to', to, '--body', body, '--no-reply', ...(id ? ['--reply-to', id] : [])]

type Opts = { hold?: Promise<unknown>; sid?: string; store?: Record<string, unknown>; fail?: boolean; brokenStore?: boolean; control?: string }

const rig = async ($: any, on: any, o: Opts = {}) => {
  const ran: string[][] = []
  const replied = new Set<string>()
  const prompts: string[] = []
  const logs: string[] = []
  const rows: string[] = []
  const writes: { path: string; doc: { segment?: { id?: string; ok: boolean; detail: string }; control?: { id: string; ok: boolean; detail: string } } }[] = []
  const state: { control?: string; fail: boolean; drop?: string } = { fail: !!o.fail, control: o.control }
  const clock = mock.clock(on, { now: Date.now() })
  if (o.brokenStore) {
    on('store.get', () => {
      throw new Error('鎖住了')
    })
    on('store.set', () => {
      throw new Error('鎖住了')
    })
  } else mock.store(on, o.store)
  on('env.get', () => ({ value: 'C:/Users/u' }) as never)
  on('session.id', () => ({ value: o.sid ?? 's1' }) as never)
  on('fs.read', (_: unknown, e: { path: string }) => {
    if (/[\\/]control[\\/]/.test(e.path)) {
      if (state.control === undefined) throw new Error('ENOENT')
      return { value: state.control } as never
    }
    return { value: '{"version":"1.0.0"}' } as never
  })
  on('fs.write', (_: unknown, e: { path: string; text: string }) => { writes.push({ path: e.path, doc: JSON.parse(e.text) }); return { value: undefined } as never })
  on('ui.log', (_: unknown, e: { text: string }) => {
    logs.push(e.text)
    return { value: undefined } as never
  })
  on('tool.register', () => ({ value: { tool: 'mcp__asn__asn_send' } }) as never)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.Stop', () => ({}) as never)
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return (state.drop ? { drop: state.drop } : { text: e.text }) as never
  })
  on('session.append', (_: unknown, e: any, next: any) => {
    rows.push(e.message.content.map((b: any) => b.text ?? '').join(''))
    return next(e)
  })
  on('process.run', async (_: unknown, e: { argv: string[] }) => {
    const asked = answerReplied(e.argv, replied)
    if (asked) return { value: asked } as never
    ran.push([...e.argv])
    await o.hold
    if (!state.fail) noteSent(e.argv, replied)
    return { value: { exitCode: state.fail ? 1 : 0, stdout: 'sent id=1\n', stderr: state.fail ? '可能已經送到，請勿重寄' : '' } } as never
  })
  on('tool.call', () => ({ result: 'ok' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const reminders = () => prompts.filter(p => p.startsWith('〔ASN 回信提醒〕') || p.startsWith('〔ASN 區段未寄出〕'))
  const segment = () => writes.filter(w => w.doc.segment).at(-1)?.doc.segment
  return { ran, prompts, logs, rows, state, clock, reminders, writes, segment, replied }
}

let serial = 0
const append = ($: any, text: string, uuid = `row-${++serial}`, extra: object = {}) =>
  $.session.append({
    message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text }] },
    door: 'response',
    origin: { kind: 'model', model: 'm' },
    uuid,
    ...extra,
  })
const settle = () => new Promise(res => setTimeout(res, 20))
const say = async ($: any, text: string, uuid?: string, extra?: object) => {
  const out = await append($, text, uuid, extra)
  await settle()
  return out
}

const start = ($: any, text: string, turnId = 't1') => $.turn.start({ text, turnId })
const stop = ($: any, background: unknown[] = [], crons: unknown[] = []) =>
  $.classic.Stop({ stop_hook_active: false, background_tasks: background, session_crons: crons } as never)
const done = async ($: any, turnId = 't1', answer = '終端上的話', reason = 'answer') => {
  await $.turn.complete({ answer, durationMs: 1, isAborted: reason === 'aborted', turnId, reason })
  await Promise.resolve()
  await Promise.resolve()
}
const busy = ($: any, text: string) => $.prompt.submit({ text, turnId: 't1', wait: false, origin: { kind: 'composer' } })
const queued = ($: any, text: string, origin: object = { kind: 'engine' }) =>
  $.session.append({
    message: { type: 'attachment', name: 'queued_command', role: 'user', content: [{ type: 'text', text }] },
    door: 'delivery',
    origin,
    uuid: `q-${++serial}`,
  })
const promptRow = ($: any, text: string, origin: object) =>
  $.session.append({ message: { type: 'user', role: 'user', content: [{ type: 'text', text }] }, door: 'prompt', origin, uuid: `p-${++serial}` })
const asnSend = ($: any, body: string, reply_to?: string, to = OWNER) =>
  $.tool.call({ tool: 'mcp__asn__asn_send', to, body, expects_reply: false, ...(reply_to ? { reply_to } : {}) } as never)

const PLUGIN = { kind: 'plugin', name: 'asn', asUser: true }
const phoneIn = async ($: any, r: Awaited<ReturnType<typeof rig>>, text: string, withMail?: string, reply?: boolean) => {
  r.state.control = JSON.stringify({ id: `c-${++serial}`, op: 'submit', text, at: Date.now() + 5, ...(withMail ? { mail: { from: OWNER, id: withMail, ...(reply === undefined ? {} : { reply }) } } : {}) })
  await r.clock.advance(1600)
}

test('#8736 視窗開啟時就在的 submit 不重送，開啟後新到的照送', OPT, async ($, on) => {
  const r = await rig($, on, { control: JSON.stringify({ id: 'old-1', op: 'submit', text: '舊的話', at: Date.now() - 1000 }) })
  await r.clock.advance(1600)
  expect(r.prompts).toEqual([])
  expect(r.writes.map(w => w.doc.control).filter(c => c?.id === 'old-1')[0]?.ok).toBe(false)
  await phoneIn($, r, '新的話')
  expect(r.prompts).toContain('新的話')
})

test('掛著定時工作的視窗：本人一句話、夥伴用區段回，寫出當下就寄一封', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, mail(A))
  await say($, `在終端講的\n${block('做好了')}`)
  expect(r.ran).toEqual([sendArgv('做好了', A)])
  await stop($, [{ id: 'b' }], [{ id: 'c' }])
  await done($)
  expect(r.ran.length).toBe(1)
  expect(r.reminders()).toEqual([])
})

test('沒包也沒用 asn_send：有背景工作與排程照樣提醒，再沒回就通知本人', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, mail(A))
  await say($, '只在終端講')
  await stop($, [{ id: 'b' }], [{ id: 'c' }])
  await done($)
  expect(r.ran).toEqual([])
  expect(r.reminders().length).toBe(1)
  expect(r.reminders()[0]).toContain(`reply_to=${A}`)
  expect(r.reminders()[0]).toContain('```asn')
  await start($, r.reminders()[0] as string, 't2')
  await stop($, [{ id: 'b' }])
  await done($, 't2')
  expect(r.ran.length).toBe(1)
  expect(r.ran[0]?.slice(0, 4)).toEqual([CLI, 'send', '--to', OWNER])
  expect(r.ran[0]?.join(' ')).toContain('沒有逐封回覆')
})

test('#6934 同一位兩封併成一則通知：沒回、中斷、提醒送不出去都寫 2 封', OPT, async ($, on) => {
  const r = await rig($, on)
  const twoMails = async () => {
    await start($, mail(A))
    await busy($, mail(B))
    await queued($, mail(B))
    await stop($)
  }
  const missed = sendArgv('你傳來的 2 封信是在忙別的工作時插進來的，AI 沒有逐封回覆。需要回覆請再問一次，或到那個視窗查看。', B)
  await twoMails()
  await done($)
  await start($, r.reminders()[0] as string, 't2')
  await stop($)
  await done($, 't2')
  expect(r.ran).toEqual([missed])
  r.replied.clear()
  await twoMails()
  await done($, 't1', '', 'aborted')
  expect(r.ran[1]).toEqual(sendArgv('你傳來的 2 封信的處理中斷了', B))
  r.replied.clear()
  await twoMails()
  r.state.drop = '忙'
  await done($)
  await settle()
  expect(r.ran.slice(2)).toEqual([missed])
})

test('一般程式碼區段、包在別的區段裡的 asn 範例不寄；四個反引號可包住含程式碼的內文', () => {
  const nested = ['````markdown', block('範例'), '````', '```text', 'asn', '```', '~~~', block('又一個範例'), '~~~', '行內 ```asn 不算'].join('\n')
  expect(asnBlocks(nested)).toEqual([])
  expect(asnBlocks(block('看這段\n```js\n1\n```\n完', A, '````'))).toEqual([{ id: A, body: '看這段\n```js\n1\n```\n完', closed: true }])
  expect(asnBlocks('```asn\r\n嗨\r\n`````')).toEqual([{ body: '嗨', closed: true }])
  expect(asnBlocks('```asnx\n嗨\n```\n```asn\n\n```')).toEqual([])
  expect(asnBlocks('前言\n```asn\n沒收尾')).toEqual([{ body: '沒收尾', closed: false }])
})

test('兩句話各帶編號：各回各的', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, mail(A))
  await busy($, mail(B))
  await queued($, mail(B))
  await say($, `${block('回第二句', B)}\n${block('回第一句', A)}`)
  expect(r.ran).toEqual([sendArgv('回第二句', B), sendArgv('回第一句', A)])
  await stop($)
  await done($)
  expect(r.reminders()).toEqual([])
})

test('沒帶編號回本輪最後一句本人的話', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, mail(A))
  await busy($, mail(B))
  await queued($, mail(B))
  await say($, block('回最後一句'))
  expect(r.ran).toEqual([sendArgv('回最後一句', B)])
})

test('區段和 asn_send 同一段：只寄一封，不管誰先', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, mail(A))
  await say($, block('好 了\n收工', A))
  const later = await asnSend($, '好了收工', A)
  expect(JSON.stringify(later)).toContain('已寄過')
  expect(r.ran.length).toBe(1)
  await start($, mail(B), 't2')
  await asnSend($, '第二件好了', B)
  await say($, block('第二件好了'))
  expect(r.ran.length).toBe(2)
  await stop($)
  await done($, 't2')
  expect(r.reminders()).toEqual([])
})

test('寄失敗的 asn_send 不算寄過，區段照樣寄', OPT, async ($, on) => {
  const r = await rig($, on, { fail: true })
  await start($, mail(A))
  await asnSend($, '好了', A)
  r.state.fail = false
  await say($, block('好了', A))
  expect(r.ran.length).toBe(2)
})

test('接回對話、壓縮重播舊回答：不在輪次中的列不寄，同一列只寄一次，重開後也不重寄', OPT, async ($, on) => {
  const kept: Record<string, unknown> = {}
  const r = await rig($, on, { store: kept })
  await $.turn.start({ text: mail(A), turnId: 't1' })
  await say($, block('舊話', A), 'old-row')
  expect(r.ran.length).toBe(1)
  await say($, block('舊話', A), 'old-row')
  await stop($)
  await done($)
  await say($, block('歷史裡的另一句'), 'history-row')
  expect(r.ran.length).toBe(1)
  await start($, '鍵盤打的', 't2')
  await say($, block('舊話', A), 'old-row')
  await $.session.append({ message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text: block('壓縮帶回來的') }] }, door: 'compaction', origin: { kind: 'engine' }, uuid: 'c-row' })
  expect(r.ran.length).toBe(1)
})

test('記寄過的列寫不進去：照樣寄，同一列仍只寄一次', OPT, async ($, on) => {
  const r = await rig($, on, { brokenStore: true })
  await start($, mail(A))
  await say($, block('好了', A), 'same-row')
  await say($, block('好了嗎', A), 'same-row')
  expect(r.ran.length).toBe(1)
  expect(r.logs.join('\n')).toContain('記下已寄區段失敗')
})

test('重開之後記得寄過的列：store 裡有的不重寄', { options: { asn_cli_path: CLI } }, async ($, on) => {
  const r = await rig($, on, { store: { 'asn:sent-rows': ['old-row'], 'asn:owner': { s1: OWNER } } })
  await start($, '定時工作醒來')
  await say($, block('舊話'), 'old-row')
  expect(r.ran).toEqual([])
  await say($, block('新話'), 'new-row')
  expect(r.ran).toEqual([sendArgv('新話')])
})

test('沒有本人信的那一輪：寄給這個視窗最近一次的本人位址，當新信', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, mail(A))
  await say($, block('先回', A))
  await stop($)
  await done($)
  await start($, '背景工作做完了', 't2')
  await say($, block('背景結果出來了'))
  expect(r.ran[1]).toEqual(sendArgv('背景結果出來了'))
})

test('不知道本人位址：不寄，終端寫原因，提醒改用 asn_send', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, '定時工作醒來')
  await say($, block('有結果了'))
  await stop($)
  await done($)
  expect(r.ran).toEqual([])
  expect(r.logs.join('\n')).toContain('不知道本人的收件位址')
  expect(r.reminders().length).toBe(1)
  expect(r.reminders()[0]).toContain('asn_send')
})

test('開了頭沒收尾：本輪結束時寄到結尾', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, mail(A))
  await say($, '```asn\n做到一半\n第二行')
  expect(r.ran).toEqual([])
  await stop($)
  await done($)
  expect(r.ran).toEqual([sendArgv('做到一半\n第二行', A)])
  expect(r.reminders()).toEqual([])
})

test('寄失敗：終端看得到，走回信提醒，不當成寄了', OPT, async ($, on) => {
  const r = await rig($, on, { fail: true })
  await start($, mail(A))
  await say($, block('好了', A))
  await stop($)
  await done($)
  expect(r.logs.join('\n')).toContain('asn 區段沒寄出')
  expect(r.reminders().length).toBe(1)
  expect(r.reminders()[0]).toContain(`reply_to=${A}`)
  expect(r.reminders()[0]).toContain('區段未確認寄出')
  expect(r.reminders()[0]).toContain('可能已經送到，請勿重寄')
  expect(r.reminders()[0]).not.toContain('本人沒收到')
  await start($, r.reminders()[0] as string, 't2')
  await say($, block('好了', A))
  await stop($)
  await done($, 't2')
  expect(r.reminders().length).toBe(1)
})

test('內文太長照上限截；結尾是問句就要回信', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, mail(A))
  await say($, block('字'.repeat(30000), A))
  const body = r.ran[0]?.[5] ?? ''
  expect([...body].length).toBeLessThanOrEqual(20000)
  expect(body).toContain('內容過長，已截斷')
  await say($, block('要繼續嗎？', A))
  expect(r.ran[1]).toEqual([CLI, 'send', '--to', OWNER, '--body', '（對方在問）要繼續嗎？', '--reply', '--reply-to', A])
})

test('子代理寫的區段不寄；夥伴的信編號不從區段寄', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, mail(A, 'W/甲'))
  await say($, block('子代理的話'), 'sub-row', { agentId: 'ag' })
  await say($, block('寫給夥伴', A))
  expect(r.ran).toEqual([])
})

test('手機傳進閒置視窗的一句話：夥伴看得到說明；沒帶 mail 欄的也附', OPT, async ($, on) => {
  const r = await rig($, on)
  await phoneIn($, r, '幫我看一下', A)
  expect(r.prompts).toEqual(['幫我看一下'])
  await promptRow($, '幫我看一下', PLUGIN)
  expect(r.rows[0]?.startsWith('幫我看一下\n\n〔ASN〕' + PHONE)).toBe(true)
  expect(r.rows[0]).toContain(`\`\`\`asn ${A}`)
  await phoneIn($, r, '再幫我看一下')
  await promptRow($, '再幫我看一下', PLUGIN)
  expect(r.rows[1]).toContain(PHONE)
  expect(r.rows[1]).toContain('```asn 區段')
})

test('#9005 手機傳進來的是三段格式：標頭已經寫了怎麼回，不再附說明；回覆照樣寄回那一封', OPT, async ($, on) => {
  const r = await rig($, on)
  const letter = `[ASN_HEAD]\n寄件人：擁有者（本人）\n信任等級：owner\n回信位址：${OWNER}\n信件編號：${A}\n要回信：是，把回覆寫在 [ASN_REPLY ${A}] 和 [ASN_REPLY_END] 中間\n[ASN_HEAD_END]\n[ASN_BODY]\n幫我看一下\n[ASN_BODY_END]`
  await phoneIn($, r, letter, A)
  await promptRow($, letter, PLUGIN)
  expect(r.rows[0]).toBe(letter)
  await start($, letter)
  await say($, `[ASN_REPLY ${A}]\n看好了\n[ASN_REPLY_END]`)
  await stop($)
  await done($)
  expect(r.ran).toEqual([sendArgv('看好了', A)])
  expect(r.reminders()).toEqual([])
})

test('手機傳的話忙碌時併進當輪：併入列附同一句說明', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, '正在做的事')
  await phoneIn($, r, '順便看這個')
  await queued($, '<system-reminder>\nThe user sent a new message while you were working:\n順便看這個\n</system-reminder>', PLUGIN)
  expect(r.rows[0]).toContain(PHONE)
})

test('鍵盤打的字絕對不附，就算和手機傳的一模一樣', OPT, async ($, on) => {
  const r = await rig($, on)
  await phoneIn($, r, '幫我看一下', A)
  await promptRow($, '幫我看一下', { kind: 'composer' })
  await start($, '正在做的事')
  await queued($, '幫我看一下', { kind: 'composer' })
  await promptRow($, '別的打字', { kind: 'composer' })
  expect(r.rows.join('\n')).not.toContain(PHONE)
})

test('開窗提示寫明用 asn 區段回本人', () => {
  expect(startNotice('1.0.0')).toContain('```asn <信件編號>')
  expect(startNotice('1.0.0')).toContain('沒包的不寄')
})

test('寄信指令一直不回時，回答那一列照樣立刻放行，回了才算寄出', OPT, async ($, on) => {
  let release = () => {}
  const hold = new Promise<void>(resolve => { release = resolve })
  const r = await rig($, on, { hold })
  await start($, mail(A))
  const state = await Promise.race([say($, block('做好了')).then(() => 'returned'), new Promise(res => setTimeout(() => res('still waiting'), 1000))])
  expect([state, r.ran.length, r.rows.length]).toEqual(['returned', 1, 1])
  release()
  await stop($)
  await done($)
  expect(r.ran).toEqual([sendArgv('做好了', A)])
  expect(r.reminders()).toEqual([])
})

for (const reply of [true, false]) {
  const kind = reply ? '要求回覆' : '不要求回覆'
  test(`#4828 手機傳的${kind}的話：沒包區段也沒用 asn_send，做完提醒一次，說明照附`, OPT, async ($, on) => {
    const r = await rig($, on)
    await phoneIn($, r, '幫我看一下', A, reply)
    await promptRow($, '幫我看一下', PLUGIN)
    expect(r.rows[0]).toContain(PHONE)
    await start($, '幫我看一下')
    await say($, '只在終端講')
    await stop($)
    await done($)
    expect(r.ran).toEqual([])
    expect(r.reminders().length).toBe(1)
    expect(r.reminders()[0]).toContain(`reply_to=${A}`)
  })

  test(`#4828 手機傳的${kind}的話：用區段回了就寄出、不提醒`, OPT, async ($, on) => {
    const r = await rig($, on)
    await phoneIn($, r, '幫我看一下', A, reply)
    await promptRow($, '幫我看一下', PLUGIN)
    await start($, '幫我看一下')
    await say($, `終端的話\n${block('看完了', A)}`)
    await stop($)
    await done($)
    expect(r.ran).toEqual([sendArgv('看完了', A)])
    expect(r.reminders()).toEqual([])
  })
}

test('#5233 區段沒寄出寫進狀態檔給橋看，不帶內文；寄成功後改成已寄出', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, '定時工作醒來')
  await say($, block('祕密結果不要進狀態檔'))
  await settle()
  expect(r.segment()?.ok).toBe(false)
  expect(r.segment()?.detail).toContain('不知道本人的收件位址')
  expect(r.segment()?.detail).not.toContain('祕密結果')
  await stop($)
  await done($)
  await start($, mail(A), 't2')
  await say($, block('好了', A))
  await settle()
  expect(r.segment()).toMatchObject({ id: A, ok: true, detail: '區段已寄出' })
})

test('#5233 區段寄信指令失敗、編號是夥伴的信：狀態檔都記下沒寄出與原因', OPT, async ($, on) => {
  const r = await rig($, on, { fail: true })
  await start($, mail(A))
  await say($, block('好了', A))
  await settle()
  expect(r.segment()).toMatchObject({ id: A, ok: false })
  expect(r.segment()?.detail).toContain('exit 1')
  await start($, mail(B, 'W/甲'), 't2')
  await say($, block('寫給夥伴', B))
  await settle()
  expect(r.segment()).toMatchObject({ id: B, ok: false })
  expect(r.segment()?.detail).toContain('夥伴')
})

test('#9412 本人的信有房間編號：區段寄進房間；同一句再用 asn_send 給房間編號不會寄兩次；舊格式的信照舊寄回信位址', OPT, async ($, on) => {
  const r = await rig($, on)
  const room = 'dm-0a1b2c3d4e5f60718293'
  await start($, `[ASN_HEAD]\n寄件人：甲\n信任等級：owner\n回信位址：${OWNER}\n房間編號：${room}\n房間序號：8\n收件人：T-甲\n信件編號：${A}\n要回信：是\n[ASN_HEAD_END]\n\n[ASN_BODY]\n在嗎\n[ASN_BODY_END]`)
  await say($, block('在', A))
  await say($, block('舊格式那封', B))
  const again = await $.tool.call({ tool: 'mcp__asn__asn_send', room, body: '在', expects_reply: false, reply_to: '8' } as never)
  expect(JSON.stringify(again)).toContain('已寄過')
  expect(r.ran).toEqual([[CLI, 'send', '--pair', room, '--body', '在', '--no-reply', '--reply-to', A], sendArgv('舊格式那封', B)])
})
