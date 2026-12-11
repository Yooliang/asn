import type { Register } from 'claude-code'
import { bashTargets, buildSendArgv, guardBash, isForwarded, planAutoReply, resolveCli, resolveMailbox, startNotice, trackFromText, unwrapDelivery, unwrapForwarded, type StopLike } from './lib'
import { createTurns, MISSED_BODY, remindText, type Mail } from './turns'
import { ABANDONED_NOTE, createControl, POLL_MS } from './control'
import { createTrial } from './trial'
import { agentsWithin, createStatus, questionDetail, questionPrompt } from './status'

const TOOL = 'mcp__asn__asn_send'

export const register: Register = (on, options) => {
  const str = (k: string): string => (typeof options[k] === 'string' ? (options[k] as string) : '')
  const st = createStatus() // 視窗狀態檔，見 status.ts
  const ctl = createControl(st) // 橋寫的控制檔（rename／model），見 control.ts
  let ctlTimer: { cancel: () => void } | undefined
  // 來信輪次自動回信（見 README「第三期」）：turn.start 記下來信、本輪寄過就標已回、turn.complete 才寄
  const turns = createTurns()
  const trial = createTrial()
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
    trial.log({ path: async () => (await $.env.get('ASN_TRIAL_LOG')) || undefined, read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), now: () => Date.now() }, 'prompt.submit', { origin: e.origin, turnId: e.turnId, text: e.text, tracked: trackFromText(e.text, e.turnId ?? '') !== undefined, command: e.command })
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
    if (e.agentId !== undefined || e.door === 'queue' || (!queued && e.door !== 'prompt')) return next(e)
    const blocks = e.message.content
    const text = blocks.map(b => (b.type === 'text' ? b.text : '')).join('\n')
    const box = queued && isForwarded(text)
      ? await mailbox(
          async () => [await $.env.get('ASN_MAILBOX_NAME'), await $.env.get('IRORI_MAILBOX_NAME')],
          async () => (await resolveCli(cfg(), () => $.env.get('LOCALAPPDATA'), p => $.fs.stat(p) as never)).asnCliPath,
          argv => $.process.run(argv, { timeoutMs: 15000 }),
          t => $.ui.log(t),
        )
      : undefined
    const forwarded = queued ? unwrapForwarded(text, box) : undefined
    trial.log({ path: async () => (await $.env.get('ASN_TRIAL_LOG')) || undefined, read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), now: () => Date.now() }, 'session.append', { origin: (e as { origin?: unknown }).origin, turnId: (e as { turnId?: unknown }).turnId, text, tracked: (forwarded === undefined ? trackFromText(text, '') : trackFromText(forwarded, '')) !== undefined, door: e.door, rowKind, agentId: e.agentId })
    const note = turns.appended(text, queued, forwarded === undefined ? undefined : trackFromText(forwarded, ''))
    const last = blocks.map(b => b.type).lastIndexOf('text')
    if (!note || last < 0) return next(e)
    const content = blocks.map((b, i) => (i === last && b.type === 'text' ? { ...b, text: `${b.text}\n\n${note}` } : b))
    return next({ ...e, message: { ...e.message, content } })
  }).catch(($, e, next) => next(e))

  on('session.start', async ($, e, next) => {
    st.sessionStart({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() })
    // 控制檔輪詢：每 POLL_MS 看一次 ~/.asn/control/<sessionId>.json；重載時先停舊的
    try {
      ctlTimer?.cancel()
      ctlTimer = $.clock.every(POLL_MS, () => {
        // 心跳：狀態沒變也定時重寫 at 與上下文用量（忙碌每 30 秒、其餘每 5 分鐘，見 status.ts heartbeat），讓收發室不把閒置視窗當成沒外掛，也看得到忙碌中途長到幾 %
        void st.heartbeat({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() })
        void ctl.poll({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage(), run: (command, args) => $.command.run({ command, args }), submit: (text, o) => $.prompt.submit({ text, wait: o.wait, ...(o.asUser ? { asUser: true as const } : {}) }), now: () => Date.now() })
      })
    } catch (err) {
      $.ui.log(`asn 控制檔輪詢啟動失敗：${err instanceof Error ? err.message : String(err)}`)
    }
    await $.tool.register({
      name: 'asn_send',
      isDeferred: false,
      description:
        '寄信給 ASN 收發室的成員或群組。寄給成員（to）一定要明說 expects_reply：true＝我在等對方回信（會計時提醒），false＝只是告知。群組用 room（與 to 二選一，不計時）。回信時帶 reply_to（信件 id）。',
      inputSchema: {
        type: 'object',
        properties: {
          to: { type: 'string', description: '成員代號或 節點/視窗名；與 room 二選一' },
          room: { type: 'string', description: '群組 id；與 to 二選一' },
          body: { type: 'string', description: '內文' },
          expects_reply: { type: 'boolean', description: '寄給 to 時必填：true＝等回信、false＝只是告知' },
          reply_to: { type: 'string', description: '回信時帶被回的信件 id（uuid），選填' },
        },
        required: ['body'],
      },
    })
    return next(e)
  })

  // 這台有 ASN 與 asn 技能的提示：放系統提示（每次請求都帶；/clear 後 session.start 不再觸發、append 的列也會被清掉或壓縮摘掉）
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
    const c = await resolveCli(cfg(), () => $.env.get('LOCALAPPDATA'), p => $.fs.stat(p) as never)
    const built = buildSendArgv(e as never, c)
    if ('error' in built) return { result: `asn_send 失敗：${built.error}`, isError: true } as never
    const r = await $.process.run(built.argv, { timeoutMs: 60000 })
    const ok = r.exitCode === 0
    const sent = e as unknown as { to?: string; reply_to?: string }
    if (ok) turns.replied({ to: sent.to, replyTo: sent.reply_to })
    const text = ok ? r.stdout.trim() : `asn_send 失敗（exit ${r.exitCode}）：${(r.stderr || r.stdout).trim()}`
    return { result: text, ...(ok ? {} : { isError: true }) } as never
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'asn_send 發生內部錯誤' }))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const why = guardBash(e.command)
    if (why) return { deny: why }
    const r = await next(e)
    if (!(r as { isError?: boolean } | undefined)?.isError) for (const t of bashTargets(e.command)) turns.replied(t)
    return r
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'asn 寄信守門發生內部錯誤' }))

  // ───── 視窗狀態檔（只看主迴圈 e.agentId === undefined；全部純觀察、一律 next(e)）─────
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      stopSeen = undefined
      const box = isForwarded(e.text)
        ? await mailbox(
            async () => [await $.env.get('ASN_MAILBOX_NAME'), await $.env.get('IRORI_MAILBOX_NAME')],
            async () => (await resolveCli(cfg(), () => $.env.get('LOCALAPPDATA'), p => $.fs.stat(p) as never)).asnCliPath,
            argv => $.process.run(argv, { timeoutMs: 15000 }),
            t => $.ui.log(t),
          )
        : undefined
      const tr = trackFromText(unwrapDelivery(e.text, box), e.turnId)
      trial.log({ path: async () => (await $.env.get('ASN_TRIAL_LOG')) || undefined, read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), now: () => Date.now() }, 'turn.start', { origin: (e as { origin?: unknown }).origin, turnId: e.turnId, text: e.text, tracked: tr !== undefined, agentId: e.agentId })
      turns.start(e.turnId, e.text, tr)
    }
    if (e.agentId === undefined) st.turnStart({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }, e.turnId)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.Stop', async ($, e, next) => {
    stopSeen = { background_tasks: e.background_tasks, session_crons: e.session_crons }
    // #1368：有背景工作時取子代理／teammate 的在跑／閒置（最多等 300ms；拿不到就退回只看 background_tasks）
    const agents = e.background_tasks?.length ? await agentsWithin(() => $.agent.list(), ms => $.clock.sleep(ms)) : undefined
    st.stop({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }, { background_tasks: e.background_tasks, session_crons: e.session_crons, agents })
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) st.turnComplete({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }, e.reason)
    const closed = e.agentId === undefined ? turns.close(e.turnId) : undefined
    if (closed) {
      const send = async (t: Mail, body: string, expectsReply: boolean) => {
        const c = await resolveCli(cfg(), () => $.env.get('LOCALAPPDATA'), p => $.fs.stat(p) as never)
        const built = buildSendArgv({ to: t.from, body, expects_reply: expectsReply, reply_to: t.id }, c)
        if ('error' in built) $.ui.log(`asn 自動回信略過：${built.error}`)
        else {
          const r = await $.process.run(built.argv, { timeoutMs: 60000 })
          if (r.exitCode !== 0) $.ui.log(`asn 自動回信失敗（exit ${r.exitCode}）`)
        }
      }
      try {
        // classic.Stop 與 turn.complete 的先後沒保證：Stop 還沒到就稍等一下再判斷有沒有背景工作
        if (e.reason === 'answer' && stopSeen === undefined) await $.clock.sleep(600).catch(() => undefined)
        const stop = stopSeen
        const out = turns.settle(closed, e.reason, (stop?.background_tasks?.length ?? 0) > 0)
        if (out.auto) {
          const plan = planAutoReply(e.reason, e.answer, stop, out.auto.replied)
          if ('body' in plan) await send(out.auto, plan.body, plan.expects_reply)
        }
        const why = planAutoReply(e.reason, '', undefined, false)
        for (const m of out.notices) await send(m, e.reason !== 'answer' && 'body' in why ? why.body : MISSED_BODY, false)
        if (out.remind.length > 0) {
          const missed = async () => {
            $.ui.log('asn 回信提醒送不出去，改寄通知給寄件人')
            for (const m of turns.giveUp(out.remind)) await send(m, MISSED_BODY, false)
          }
          void Promise.resolve()
            .then(() => $.prompt.submit({ text: remindText(out.remind) }))
            .then(r => (r.drop !== undefined ? missed() : undefined))
            .catch(missed)
            .catch(err => $.ui.log(`asn 自動回信失敗：${err instanceof Error ? err.message : String(err)}`))
        }
      } catch (err) {
        try {
          $.ui.log(`asn 自動回信失敗：${err instanceof Error ? err.message : String(err)}`)
        } catch {
          /* 吞掉 */
        }
      }
    }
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

  // 控制檔排進去的指令真正執行前再確認一次：橋已逾時刪掉控制檔（或換了 id）就不執行（見 control.ts gate）
  on('command.run', async ($, e, next) => {
    const io = { home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: (p: string) => $.fs.read(p), write: (p: string, t: string) => $.fs.write(p, t), sid: () => $.session.id(), log: (t: string) => $.ui.log(t), root: $.plugin.root }
    if (await ctl.gate(io, e)) return next(e)
    return { text: `ASN ${ABANDONED_NOTE}，這個遠端指令沒有執行` }
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    // 引擎給 session.end 約 1.5 秒：等寫完再放行
    await st.write({ home: async () => (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')), read: p => $.fs.read(p), write: (p, t) => $.fs.write(p, t), sid: () => $.session.id(), log: t => $.ui.log(t), root: $.plugin.root, model: () => $.session.model(), usage: () => $.session.usage() }, 'idle', '已結束')
    return next(e)
  }).catch(($, e, next) => next(e))
}
