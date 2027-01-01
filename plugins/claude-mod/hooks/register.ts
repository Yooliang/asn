import type { Register } from 'claude-code'
import { MAX_FILES, buildNoteArgv, buildSendArgv, buildStatusArgv, buildWhoArgv, guardBash, isForwarded, planAutoReply, resolveCli, resolveMailbox, sendFiles, SEND_TIMEOUT_MS, startNotice, ownerMailFromText, trackFromText, unwrapDelivery, unwrapForwarded, NOTE_DESCRIPTION, NOTE_TEXT_HINT, STATUS_DESCRIPTION, STATUS_TEXT_HINT, WHO_DESCRIPTION, WHO_NAME_HINT, WHO_OPEN_HINT, type SendConfig, type StopLike, createPace } from './lib'
import { createOutbox, createTurns, failedText, isOwner, MISSED_BODY, mergedNote, noticeBody, ownerNote, remindText, type Mail, type OutboxIo, type SegmentOutcome } from './turns'
import { readFrame } from './frame'
import { createLetters } from './letters'
import { PAIR_OLD_TEXT, WHO_OLD_TEXT, createRooms, pairTooOld, runLetter, whoTooOld, type Rooms } from './rooms'
import { ASK_TIMEOUT_MS, type Asker, type Reply, createAsker, isKnown, isReplied, whyLine, whyLog } from './replied'
import { commandReply, createControl, POLL_MS, SUBMIT_AS_USER, SUBMIT_WAIT } from './control'
import { createCommands } from './commands'
import { agentsWithin, createStatus, effortOf, effortSaid, questionDetail, questionPrompt } from './status'

const TOOL = 'mcp__asn__asn_send'
const STATUS_TOOL = 'mcp__asn__asn_status'
const NOTE_TOOL = 'mcp__asn__asn_set_note'
const WHO_TOOL = 'mcp__asn__asn_who'
const SENT_LACKS_FILE = 5

const findCli = ($: any, cfg: SendConfig) => resolveCli(cfg, () => $.env.get('LOCALAPPDATA'), async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), p => $.fs.stat(p) as never, p => $.fs.read(p))

const askOf = ($: any, cfg: SendConfig, rooms: Rooms): Asker => {
  const ask = createAsker(async () => (await findCli($, cfg)).asnCliPath, argv => $.process.run(argv, { timeoutMs: ASK_TIMEOUT_MS }))
  return async ids => rooms.withSent(await ask(ids))
}

const mergedOf = async ($: any, cfg: SendConfig, rooms: Rooms, mails: readonly Mail[] | undefined): Promise<string | undefined> => {
  if (!mails || mails.length === 0) return undefined
  const answers = await askOf($, cfg, rooms)(mails.map(m => m.id))
  const open = mails.filter(m => !isReplied(answers, m.id))
  for (const line of whyLog(answers, open.map(m => m.id))) $.ui.log(line)
  return open.length > 0 ? mergedNote(open, m => rooms.of(m.id, m.from)) : undefined
}

function outboxIo($: any, cfg: SendConfig, rooms: Rooms, report?: (outcome: SegmentOutcome) => void): OutboxIo {
  return {
    send: async input => {
      const r = await runLetter(input, rooms.of(input.reply_to, input.to), await findCli($, cfg), argv => $.process.run(argv, { timeoutMs: SEND_TIMEOUT_MS }), t => $.ui.log(t))
      if ('error' in r) return r.error
      if (r.exitCode === 0) return undefined
      const detail = (r.stderr || r.stdout).trim()
      return detail ? `exit ${r.exitCode}：${detail}` : `exit ${r.exitCode}`
    },
    sid: () => $.session.id(),
    load: key => $.store.get(key),
    save: (key, value) => $.store.set(key, value),
    log: text => $.ui.log(text),
    ...(report ? { report } : {}),
  }
}

function statusIo($: any) {
  return { home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: (p: string) => $.fs.read(p), write: (p: string, t: string) => $.fs.write(p, t), sid: () => $.session.id(), log: (t: string) => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }
}

function commandsIo($: any) {
  return { ...statusIo($), commands: () => $.command.list(), config: () => $.config.list(), sleep: (ms: number) => $.clock.sleep(ms) }
}

export const register: Register = (on, options) => {
  const str = (k: string): string => (typeof options[k] === 'string' ? (options[k] as string) : '')
  const st = createStatus()
  const cmds = createCommands()
  const ctl = createControl(st)
  let ctlTimer: { cancel: () => void } | undefined
  let pollControl: (() => Promise<void>) | undefined
  let ctlReady = false
  const turns = createTurns()
  const pace = createPace()
  const outbox = createOutbox(turns)
  const letters = createLetters(turns.where)
  const rooms = createRooms()
  let stopSeen: StopLike | undefined
  const cfg = () => ({ asnCliPath: str('asn_cli_path') })
  let mailboxSeen: string | undefined
  const mailbox = async (
    named: () => Promise<(string | undefined)[]>,
    cli: () => Promise<string | undefined>,
    run: (argv: string[]) => Promise<{ exitCode: number; stdout: string }>,
    log: (text: string) => void,
  ) => {
    mailboxSeen ??= await resolveMailbox(named, async () => {
      const path = await cli()
      if (!path) return undefined
      const r = await run([path, 'send', '--whoami'])
      return r.exitCode === 0 ? r.stdout : undefined
    }).catch(() => undefined)
    if (!mailboxSeen) log('asn 認不出收發室名稱，這封代送來信不自動回信')
    return mailboxSeen
  }

  on('tool.call', async ($, e, next) => {
    try {
      return await next(e)
    } finally {
      if (e.agentId === undefined) turns.toolDone()
    }
  }).catch(($, e, next) => next(e))

  on('prompt.submit', async ($, e, next) => {
    rooms.note(e.text)
    const kind = e.origin?.kind
    const typed = e.command === undefined && (kind === 'composer' || kind === 'bridge')
    const entry = typed ? turns.submit(e.text, e.turnId, trackFromText(e.text, e.turnId ?? '')) : undefined
    const r = await next(e)
    if (entry && r.drop !== undefined) turns.forget(entry)
    return r
  }).catch(($, e, next) => next(e))

  on('session.append', async ($, e, next) => {
    const { name: rowKind } = e.message
    const queued = rowKind === 'queued_command'
    if (e.agentId !== undefined || e.door === 'queue') return next(e)
    const blocks = e.message.content
    const text = blocks.map(b => (b.type === 'text' ? b.text : '')).join('\n')
    if (e.door === 'response') {
      const kept = await next(e)
      if (e.message.type === 'assistant') void outbox.row(outboxIo($, cfg(), rooms, outcome => void st.setSegment(statusIo($), outcome)), e.uuid, text)
      return kept
    }
    if (e.door === 'command') {
      ctl.heard(text)
      void st.setEffort(statusIo($), effortSaid(commandReply(text)))
      return next(e)
    }
    if (!queued && e.door !== 'prompt') return next(e)
    const box = isForwarded(text)
      ? await mailbox(
          async () => [await $.env.get('ASN_MAILBOX_NAME'), await $.env.get('IRORI_MAILBOX_NAME')],
          async () => (await findCli($, cfg())).asnCliPath,
          argv => $.process.run(argv, { timeoutMs: 15000 }),
          t => $.ui.log(t),
        )
      : undefined
    const inner = queued ? unwrapForwarded(text, box) : unwrapDelivery(text, box)
    const forwarded = inner === text ? undefined : inner
    rooms.note(forwarded ?? text)
    const phoned = e.origin?.kind === 'plugin' && (e.origin as { asUser?: boolean }).asUser ? turns.takePhone(text) : undefined
    const relayed = phoned || queued ? undefined : trackFromText(text, '')
    const ownerMail = forwarded !== undefined ? ownerMailFromText(forwarded) : queued ? undefined : ownerMailFromText(text)
    const owners = readFrame(forwarded ?? text) ? undefined : phoned ? ownerNote(phoned.mail) : relayed && isOwner(relayed.from) ? ownerNote(relayed) : ownerMail ? ownerNote(ownerMail) : undefined
    const sentHere = forwarded === undefined ? undefined : trackFromText(forwarded, '')
    const merged = await mergedOf($, cfg(), rooms, !queued && forwarded !== undefined ? turns.opening(sentHere) : turns.appended(text, queued, sentHere))
    void st.setLetters(statusIo($), letters.moved())
    const note = [owners, merged].filter(Boolean).join('\n\n')
    if (queued || ownerMail) await outbox.remember(outboxIo($, cfg(), rooms, outcome => void st.setSegment(statusIo($), outcome)), ownerMail?.from ?? turns.lastOwner()?.from)
    const last = blocks.map(b => b.type).lastIndexOf('text')
    if (!note || last < 0) return next(e)
    const content = blocks.map((b, i) => (i === last && b.type === 'text' ? { ...b, text: `${b.text}\n\n${note}` } : b))
    return next({ ...e, message: { ...e.message, content } })
  }).catch(($, e, next) => next(e))

  on('session.start', async ($, e, next) => {
    void cmds.refresh(commandsIo($))
    st.sessionStart({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() })
    try {
      ctlTimer?.cancel()
      ctlTimer = $.clock.every(POLL_MS, () => {
        void st.heartbeat({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() })
        pollControl?.()
      })
      pollControl = () => {
        const io = { home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p: string, t: string) => $.fs.write(p, t), sid: () => $.session.id(), log: (t: string) => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage(), run: (command: string, args: string) => $.command.run({ command, args }), pause: (ms: number) => $.clock.sleep(ms).catch(() => undefined), submit: async (text: string, mail?: { from: string; id: string; reply?: boolean }) => {
        rooms.note(text)
        const entry = mail ? turns.expect(text, mail) : undefined
        if (entry && mail?.track) letters.follow(mail.id)
        const unphone = turns.phone(text, mail)
        const forget = () => {
          unphone()
          if (entry) turns.forget(entry)
        }
        await outbox.remember(outboxIo($, cfg(), rooms, outcome => void st.setSegment(statusIo($), outcome)), mail?.from)
        try {
          const r = await $.prompt.submit({ text, wait: SUBMIT_WAIT, asUser: SUBMIT_AS_USER })
          if (r.drop !== undefined) forget()
          return r
        } catch (err) {
          forget()
          throw err
        }
        }, now: () => Date.now() }
        if (ctlReady) return ctl.poll(io)
        return ctl.snapshot(io).then(ok => { if (ok) { ctlReady = true; return ctl.poll(io) } return undefined })
      }
      await pollControl()
    } catch (err) {
      $.ui.log(`asn 控制檔輪詢啟動失敗：${err instanceof Error ? err.message : String(err)}`)
    }
    await $.tool.register({
      name: 'asn_send',
      isDeferred: false,
      description:
        '寄信給 ASN 的夥伴、本人或群組。room 給一對一房間編號 dm-…（信上有就照抄），一定要明說 expects_reply：true＝我在等對方回信（會計時提醒），false＝只是告知。room 給群組編號時不用說。信上沒有房間編號時才用 to，與 room 二選一。回信時帶 reply_to（信件 id）。要傳照片或檔案給對方看，路徑放 files。',
      inputSchema: {
        type: 'object',
        properties: {
          to: { type: 'string', description: '成員代號或 節點/視窗名；與 room 二選一' },
          room: { type: 'string', description: '群組編號，或一對一房間編號 dm-…（來信寫了「房間編號」就照抄過來）；與 to 二選一' },
          body: { type: 'string', description: '內文；只傳檔案時可以不給' },
          expects_reply: { type: 'boolean', description: '寄給 to 或一對一房間時必填：true＝等回信、false＝只是告知' },
          reply_to: { type: 'string', description: '回信時帶被回的信件 id（uuid）；room 給一對一房間編號時也可以給房間序號，選填' },
          files: { type: 'array', items: { type: 'string' }, maxItems: MAX_FILES, description: '要一起傳的檔案，寫完整路徑，選填。照片 png、jpg、webp；檔案 pdf、txt、md、json、csv、zip、docx、xlsx、pptx' },
        },
      },
    })
    await $.tool.register({
      name: 'asn_status',
      isDeferred: false,
      description: STATUS_DESCRIPTION,
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string', description: STATUS_TEXT_HINT } },
        required: ['text'],
      },
    })
    await $.tool.register({
      name: 'asn_set_note',
      isDeferred: false,
      description: NOTE_DESCRIPTION,
      inputSchema: { type: 'object', properties: { text: { type: 'string', description: NOTE_TEXT_HINT } } },
    })
    await $.tool.register({
      name: 'asn_who',
      isDeferred: false,
      description: WHO_DESCRIPTION,
      inputSchema: { type: 'object', properties: { name: { type: 'string', description: WHO_NAME_HINT }, open_room: { type: 'boolean', description: WHO_OPEN_HINT } } },
    })
    return next(e)
  })

  on('tool.call', { tool: STATUS_TOOL }, async ($, e) => {
    const built = buildStatusArgv(e as never, await findCli($, cfg()))
    if ('error' in built) return { result: `asn_status 失敗：${built.error}`, isError: true } as never
    const r = await $.process.run(built.argv, { timeoutMs: 30000 })
    if (r.exitCode !== 0) return { result: `asn_status 失敗（exit ${r.exitCode}）：${(r.stderr || r.stdout).trim()}`, isError: true } as never
    return { result: r.stdout.trim() } as never
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'asn_status 發生內部錯誤' }))

  on('tool.call', { tool: NOTE_TOOL }, async ($, e) => {
    const built = buildNoteArgv(e as never, await findCli($, cfg()))
    if ('error' in built) return { result: `asn_set_note 失敗：${built.error}`, isError: true } as never
    const r = await $.process.run(built.argv, { timeoutMs: 30000 })
    if (r.exitCode !== 0) return { result: `asn_set_note 失敗（exit ${r.exitCode}）：${(r.stderr || r.stdout).trim()}`, isError: true } as never
    return { result: r.stdout.trim() } as never
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'asn_set_note 發生內部錯誤' }))

  on('tool.call', { tool: WHO_TOOL }, async ($, e) => {
    const built = buildWhoArgv(e as never, await findCli($, cfg()))
    if ('error' in built) return { result: `asn_who 失敗：${built.error}`, isError: true } as never
    const r = await $.process.run(built.argv, { timeoutMs: 30000 }).catch(err => ({ exitCode: -1, stdout: '', stderr: `asn-cli 跑不起來，${err instanceof Error ? err.message : String(err)}` }))
    if (whoTooOld(r)) return { result: `asn_who 失敗：${WHO_OLD_TEXT}`, isError: true } as never
    if (r.exitCode !== 0) return { result: `asn_who 失敗（exit ${r.exitCode}）：${(r.stderr || r.stdout).trim()}`, isError: true } as never
    return { result: r.stdout.trim() } as never
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'asn_who 發生內部錯誤' }))

  let versionP: Promise<string> | undefined
  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    versionP ??= $.fs
      .read(`${$.plugin.root}/.claude-plugin/plugin.json`)
      .then(t => String(JSON.parse(String(t)).version ?? ''))
      .catch(() => '')
    const version = await versionP
    return { ...r, sections: [...r.sections, { id: 'asn:installed', scope: 'session' as const, text: startNotice(version) }] }
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: TOOL }, async ($, e) => {
    const c = await findCli($, cfg())
    const built = buildSendArgv(e as never, c)
    if ('error' in built) return { result: `asn_send 失敗：${built.error}`, isError: true } as never
    const sent = e as unknown as { to?: string; room?: string; reply_to?: string; body?: string }
    const files = sendFiles(e as never)
    let r = { exitCode: 0, stdout: '', stderr: '' }
    const run = async () => {
      r = await $.process.run(built.argv, { timeoutMs: files.length ? 300000 : SEND_TIMEOUT_MS })
      return r.exitCode === 0 || r.exitCode === SENT_LACKS_FILE
    }
    const to = (sent.to ?? '').trim() || rooms.who(sent.room ?? '') || ''
    const outcome = e.agentId === undefined && to ? await outbox.tool(to, [sent.body ?? '', ...files].join('\n'), rooms.asked(sent.room ?? '', (sent.reply_to ?? '').trim()), run) : (await run()) ? 'sent' : 'failed'
    if (outcome === 'duplicate') return { result: '已寄過：這一輪已經寄出同樣內容給同一位收件人，沒有重寄' } as never
    const ok = outcome === 'sent'
    if (ok && !(sent.reply_to ?? '').trim()) rooms.sent(sent.room ?? '')
    const text = !ok && pairTooOld(r) ? `asn_send 失敗：${PAIR_OLD_TEXT}` : ok ? [r.stdout, r.exitCode ? r.stderr : ''].join('\n').trim() : `asn_send 失敗（exit ${r.exitCode}）：${(r.stderr || r.stdout).trim()}`
    return { result: text, ...(ok ? {} : { isError: true }) } as never
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'asn_send 發生內部錯誤' }))

  for (const tool of ['Bash', 'PowerShell'] as const) {
    on('tool.call', { tool }, async ($, e, next) => {
      const why = guardBash(e.command)
      if (why) return { deny: why }
      return next(e)
    }).catch(($, e, next) => (next.called ? next(e) : { deny: 'asn 寄信守門發生內部錯誤' }))
  }

  // ───── 視窗狀態檔（只看主迴圈 e.agentId === undefined；全部純觀察、一律 next(e)）─────
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      stopSeen = undefined
      const box = isForwarded(e.text)
        ? await mailbox(
            async () => [await $.env.get('ASN_MAILBOX_NAME'), await $.env.get('IRORI_MAILBOX_NAME')],
            async () => (await findCli($, cfg())).asnCliPath,
            argv => $.process.run(argv, { timeoutMs: 15000 }),
            t => $.ui.log(t),
          )
        : undefined
      const letter = unwrapDelivery(e.text, box)
      const track = trackFromText(letter, e.turnId)
      pace.heard(letter)
      rooms.note(letter)
      turns.start(e.turnId, e.text, track)
      outbox.begin(e.turnId, e.text)
      await outbox.remember(outboxIo($, cfg(), rooms, outcome => void st.setSegment(statusIo($), outcome)), ownerMailFromText(letter)?.from ?? turns.lastOwner()?.from)
    }
    if (e.agentId === undefined) st.turnStart({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }, e.turnId)
    if (e.agentId === undefined) void st.setLetters(statusIo($), letters.moved())
    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.Stop', async ($, e, next) => {
    stopSeen = { background_tasks: e.background_tasks, session_crons: e.session_crons }
    void st.setEffort({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }, effortOf(e.effort?.level))
    const agents = e.background_tasks?.length ? await agentsWithin(() => $.agent.list(), ms => $.clock.sleep(ms)) : undefined
    st.stop({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }, { background_tasks: e.background_tasks, session_crons: e.session_crons, agents })
    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.PostModelSwitch', async ($, e, next) => {
    void cmds.refresh(commandsIo($))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) void cmds.refresh(commandsIo($))
    if (e.agentId === undefined) st.turnComplete({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }, e.reason)
    const failed = e.agentId === undefined && outbox.busy(e.turnId) ? await outbox.end(outboxIo($, cfg(), rooms, outcome => void st.setSegment(statusIo($), outcome)), e.turnId) : []
    const closed = e.agentId === undefined ? turns.close(e.turnId) : undefined
    const entered = letters.entered(closed?.here.map(i => i.id) ?? [])
    const unsent = e.reason === 'answer' ? failed : []
    const answers = closed ? await askOf($, cfg(), rooms)(turns.owedIds(closed)) : new Map<string, Reply>()
    const again = letters.failed(e.reason === 'error' ? (closed?.here.filter(i => !isReplied(answers, i.id)).map(i => i.id) ?? []) : [], Date.now())
    void st.setLetters(statusIo($), [...entered, ...again])
    if (closed || unsent.length > 0) {
      const send = async (t: Mail, body: string, expectsReply: boolean) => {
        const r = await runLetter({ to: t.from, body, expects_reply: expectsReply, reply_to: t.id }, rooms.of(t.id, t.from), await findCli($, cfg()), argv => $.process.run(argv, { timeoutMs: SEND_TIMEOUT_MS }), t => $.ui.log(t))
        if ('error' in r) $.ui.log(`asn 自動回信略過：${r.error}`)
        else if (r.exitCode !== 0) $.ui.log(`asn 自動回信失敗（exit ${r.exitCode}）：${(r.stderr || r.stdout).trim()}`)
      }
      try {
        if (closed && e.reason === 'answer' && stopSeen === undefined) await $.clock.sleep(600).catch(() => undefined)
        const stop = stopSeen
        const out = closed ? turns.settle({ ...closed, here: closed.here.filter(i => !again.some(m => m.id === i.id)) }, e.reason, (stop?.background_tasks?.length ?? 0) > 0, { answers }) : { notices: [], remind: [], withheld: [] }
        if (out.withheld.length > 0) {
          const ids = out.withheld.map(m => m.id)
          for (const line of whyLog(answers, ids)) $.ui.log(line)
          $.ui.log(`asn 沒有寄漏回通知：${whyLine(answers, ids) ?? '問不到這封信回過沒'}`)
        }
        for (const line of whyLog(answers, out.remind.map(m => m.id))) $.ui.log(line)
        if (out.auto) {
          const plan = planAutoReply(e.reason, e.answer, stop, isReplied(answers, out.auto.id))
          if ('body' in plan) {
            const { body, expects_reply } = pace.reply(out.auto.from, e.answer, plan)
            await send(out.auto, body, expects_reply)
          }
        }
        const why = planAutoReply(e.reason, '', undefined, false)
        for (const m of out.notices) await send(m, noticeBody(e.reason !== 'answer' && 'body' in why ? why.body : MISSED_BODY, m.count), false)
        const unanswered = out.remind.filter(m => !unsent.some(f => f.id === m.id))
        const asks = [...(unanswered.length > 0 ? [remindText(unanswered, m => rooms.of(m.id, m.from))] : []), ...(unsent.length > 0 ? [failedText(unsent.map(f => f.text))] : [])]
        if (asks.length > 0) {
          const missed = async () => {
            $.ui.log('asn 回信提醒送不出去，改寄通知給寄件人')
            const fresh = await askOf($, cfg(), rooms)(out.remind.map(m => m.id))
            const dropped = out.remind.filter(m => !isKnown(fresh, m.id)).map(m => m.id)
            for (const line of whyLog(fresh, dropped)) $.ui.log(line)
            if (dropped.length > 0) $.ui.log(`asn 沒有寄漏回通知：${whyLine(fresh, dropped) ?? '問不到這封信回過沒'}`)
            for (const m of turns.giveUp(out.remind, fresh)) await send(m, noticeBody(MISSED_BODY, m.count), false)
            void st.setLetters(statusIo($), letters.moved())
          }
          void Promise.resolve()
            .then(() => $.prompt.submit({ text: asks.join('\n\n') }))
            .then(r => (r.drop !== undefined ? missed() : undefined))
            .catch(missed)
            .catch(err => $.ui.log(`asn 自動回信失敗：${err instanceof Error ? err.message : String(err)}`))
        }
      } catch (err) {
        try {
          $.ui.log(`asn 自動回信失敗：${err instanceof Error ? err.message : String(err)}`)
        } catch {}
      }
    }
    if (e.agentId === undefined) void st.setLetters(statusIo($), letters.moved())
    if (e.agentId === undefined) pollControl?.()
    return next(e)
  }).catch(($, e, next) => next(e))

  // 跳權限框：只記工具名（AskUserQuestion 由下面那段處理）
  on('classic.PermissionRequest', ($, e, next) => {
    const io = { home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: (p: string) => $.fs.read(p), write: (p: string, t: string) => $.fs.write(p, t), sid: () => $.session.id(), log: (t: string) => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }
    if (e.tool_name !== 'AskUserQuestion') void st.setWaitingTool(io, e.tool_name)
    return next(e)
  }).catch(($, e, next) => next(e))

  // 權限框回答了（工具跑完、失敗或被拒）：工具名清掉
  on('classic.PostToolUse', ($, e, next) => {
    const io = { home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: (p: string) => $.fs.read(p), write: (p: string, t: string) => $.fs.write(p, t), sid: () => $.session.id(), log: (t: string) => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }
    void st.clearWaitingTool(io)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.PostToolUseFailure', ($, e, next) => {
    const io = { home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: (p: string) => $.fs.read(p), write: (p: string, t: string) => $.fs.write(p, t), sid: () => $.session.id(), log: (t: string) => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }
    void st.clearWaitingTool(io)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.PermissionDenied', ($, e, next) => {
    const io = { home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: (p: string) => $.fs.read(p), write: (p: string, t: string) => $.fs.write(p, t), sid: () => $.session.id(), log: (t: string) => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }
    void st.clearWaitingTool(io)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const isMain = e.agentId === undefined
    const io = { home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: (p: string) => $.fs.read(p), write: (p: string, t: string) => $.fs.write(p, t), sid: () => $.session.id(), log: (t: string) => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }
    if (isMain) void st.write(io, 'waiting_user', questionDetail(e as never), undefined, questionPrompt(e as never))
    try {
      return await next(e)
    } finally {
      if (isMain) void st.write(io, 'busy', '')
    }
  }).catch(($, e, next) => next(e))

  on('command.run', async ($, e, next) => {
    const io = { home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: (p: string) => $.fs.read(p), write: (p: string, t: string) => $.fs.write(p, t), sid: () => $.session.id(), log: (t: string) => $.ui.log(t), root: $.plugin.root }
    const ran = await next(e)
    if (e.command === 'effort') void st.setEffort({ ...io, model: () => $.session.model(), usage: () => $.session.usage() }, effortSaid(ran?.text))
    return ran
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    // 引擎給 session.end 約 1.5 秒：等寫完再放行
    await st.write({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }, 'idle', '已結束')
    return next(e)
  }).catch(($, e, next) => next(e))
}
