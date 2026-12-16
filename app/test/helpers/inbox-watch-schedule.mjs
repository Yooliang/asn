const USED = '使用中', NOT_ENABLED = '尚未啟用'
export const stripSqlComments = src => src.replace(/^[ \t]*--.*$/gm, '')
export const lineOf = (src, i) => src.slice(0, i).split('\n').length
export const sqlLiteral = s => /^'([^']*)'$/.exec(s)?.[1] ?? null

export function argAt(src, from, n) {
  let depth = 0, cur = '', k = 0
  for (let i = from; i < src.length; i++) {
    const c = src[i]
    const dollar = /^\$[A-Za-z_][\w]*\$|^\$\$/.exec(src.slice(i, i + 40))?.[0]
    if (dollar) {
      const close = src.indexOf(dollar, i + dollar.length)
      const end = close < 0 ? src.length : close + dollar.length
      cur += src.slice(i, end)
      i = end - 1
      continue
    }
    if (c === "'") {
      let j = i + 1
      while (j < src.length && !(src[j] === "'" && src[j + 1] !== "'")) j += src[j] === "'" ? 2 : 1
      cur += src.slice(i, j + 1)
      i = j
      continue
    }
    if (c === '(') depth++
    else if (c === ')' && depth > 0) depth--
    else if ((c === ',' || c === ')') && depth === 0) {
      if (k === n) return cur.trim()
      if (c === ')') return null
      k++
      cur = ''
      continue
    }
    cur += c
  }
  return null
}

export function scanInboxWatchSchedule(entries) {
  let state = null
  const unknown = []
  const cron = String.raw`(?:"cron"|cron)\s*\.\s*`
  const fnName = String.raw`(?:"asn_relay_inbox_watch"|asn_relay_inbox_watch)`
  const callArgs = (src, from) => {
    const positional = [], named = {}
    for (let n = 0; n < 10; n++) {
      const arg = argAt(src, from, n)
      if (arg === null) break
      const m = /^([a-z_]+)\s*:=\s*([\s\S]+)$/i.exec(arg)
      if (m) named[m[1].toLowerCase()] = m[2].trim()
      else positional.push(arg)
    }
    return { positional, named }
  }
  for (const { rel, src: raw } of entries) {
    const src = stripSqlComments(raw)
    const at = i => `${rel} 第 ${lineOf(src, i)} 行`
    const events = []
    for (const m of src.matchAll(new RegExp(String.raw`(?<![\w$"])${cron}(?:"schedule_in_database"|schedule_in_database|"schedule"|schedule)\s*\(`, 'gi'))) {
      const inDatabase = /schedule_in_database/i.test(m[0])
      const { positional, named } = callArgs(src, m.index + m[0].length)
      const job = sqlLiteral(named.job_name ?? named.jobname ?? positional[0] ?? '')
      const command = named.command ?? positional[2] ?? null
      const active = named.active ?? (inDatabase ? positional[5] : undefined)
      if (job === null || command === null || !/^(\$[A-Za-z_][\w]*\$|\$\$|')/.test(command)) unknown.push(`${at(m.index)}：排程的名稱或指令不是明寫的字面值，看不出是不是收信卡住監控（守門認固定 job 名 asn-inbox-watch 與函式 asn_relay_inbox_watch，改名要同步更新取法），請更新測試的取法`)
      if (active !== undefined && !/^(true|false)$/i.test(active)) unknown.push(`${at(m.index)}：排程的 active 不是明寫的 true／false，看不出收信卡住監控排程有沒有啟用，請更新測試的取法`)
      if (positional.length > (inDatabase ? 6 : 3)) unknown.push(`${at(m.index)}：排程的參數比認得的多，看不出是不是收信卡住監控，請更新測試的取法`)
      if (job === 'asn-inbox-watch' || (command !== null && new RegExp(fnName, 'i').test(command))) events.push({ index: m.index, kind: 'schedule', command, active: active?.toLowerCase() })
    }
    for (const m of src.matchAll(new RegExp(String.raw`(?<![\w$"])${cron}(?:"unschedule"|unschedule)\s*\(`, 'gi'))) {
      const { positional, named } = callArgs(src, m.index + m[0].length)
      const job = sqlLiteral(named.job_name ?? named.jobname ?? positional[0] ?? '')
      if (job === null) unknown.push(`${at(m.index)}：取消排程的名稱不是明寫的字面值，看不出是不是收信卡住監控（守門認固定 job 名 asn-inbox-watch，改名要同步更新取法），請更新測試的取法`)
      if (job === 'asn-inbox-watch') events.push({ index: m.index, kind: 'unschedule' })
    }
    for (const m of src.matchAll(new RegExp(String.raw`(?<![\w$"])${cron}(?:"alter_job"|alter_job)\s*\(`, 'gi'))) {
      unknown.push(`${at(m.index)}：migration 裡有 cron.alter_job，它可能用編號改到收信卡住監控排程，測試一律看不懂，請更新測試的取法`)
    }
    for (const m of src.matchAll(new RegExp(String.raw`\b(?:update|delete\s+from|insert\s+into|merge\s+into|truncate(?:\s+table)?)\s+${cron}(?:"job"|job)(?![\w$])`, 'gi'))) {
      const statement = src.slice(m.index, src.indexOf(';', m.index) < 0 ? src.length : src.indexOf(';', m.index))
      const knownRename = rel.endsWith('20261023040000_asn_relay_rename.sql') && /replace\(\s*command\s*,\s*'irori_relay_'\s*,\s*'asn_relay_'\s*\)/.test(statement)
      if (!knownRename) unknown.push(`${at(m.index)}：migration 裡直接改 cron.job，它可能改到收信卡住監控排程，測試一律看不懂，請更新測試的取法`)
    }
    for (const event of events.sort((a, b) => a.index - b.index)) {
      if (event.kind === 'unschedule' || event.active === 'false') {
        state = { mode: 'unscheduled', enabled: false, where: at(event.index) }
        continue
      }
      const calls = [...(event.command ?? '').matchAll(new RegExp(String.raw`(?:(?:"public"|public)\s*\.\s*)?${fnName}\s*\(\s*(true|false)\s*\)`, 'gi'))]
      if (calls.length !== 1) {
        unknown.push(`${at(event.index)}：收信卡住監控排程沒有明寫 asn_relay_inbox_watch(true／false)，看不出有沒有開寄信`)
        continue
      }
      const enabled = calls[0][1].toLowerCase() === 'true'
      state = { mode: enabled ? 'enabled' : 'shadow', enabled, where: at(event.index) }
    }
  }
  return { state, unknown }
}

export function checkInboxWatchWhen(rows, inboxWatch, doc) {
  const row = rows.find(r => r.code === 'inbox_watch')
  if (!row || !inboxWatch) return []
  const at = `${doc} 第 ${row.line} 行的 inbox_watch「什麼時候寄」`
  if (inboxWatch.mode === 'shadow' && !(row.when.includes('影子跑') && row.when.includes('不寄'))) return [`${at}：排程是影子跑（${inboxWatch.where}），這一欄要寫明目前影子跑、只記狀態、不寄，現在寫「${row.when}」`]
  if (inboxWatch.mode === 'unscheduled' && (row.when.includes('影子跑') || !/(已取消排程|沒有排程|未排程)/.test(row.when) || !row.when.includes('不寄'))) return [`${at}：排程已取消（${inboxWatch.where}），這一欄不能宣稱影子跑，要寫明已取消排程、不寄，現在寫「${row.when}」`]
  if (inboxWatch.mode === 'enabled' && /(影子跑|尚未啟用|不寄)/.test(row.when)) return [`${at}：排程已開寄信（${inboxWatch.where}），這一欄不能再寫影子跑、尚未啟用或不寄，現在寫「${row.when}」`]
  return []
}

export function checkSentRegistered(rows, sent, inboxWatch, { coded, doc, migrations }) {
  const by = new Map(coded(rows).map(r => [r.code, r]))
  const errs = []
  for (const [kind, where] of sent) {
    const r = by.get(kind)
    let want = USED, why = `後台有寄 ${kind}（${where[0]}）`
    if (kind === 'inbox_watch') {
      if (!inboxWatch) {
        errs.push(`${migrations} 裡找不到收信卡住監控的排程設定，看不出 inbox_watch 有沒有開寄信；請補排程，或更新測試的取法`)
        continue
      }
      want = inboxWatch.enabled ? USED : NOT_ENABLED
      why = inboxWatch.mode === 'enabled' ? `收信卡住監控排程已開寄信（${inboxWatch.where}）`
        : inboxWatch.mode === 'shadow' ? `收信卡住監控排程影子跑、還沒開寄信（${inboxWatch.where}）`
          : `收信卡住監控排程已取消、還沒開寄信（${inboxWatch.where}）`
    }
    if (!r) errs.push(`${why}，但 ${doc} 表一沒有登記 ${kind}。請在表一加一列：種類代碼、分類、誰寄出、什麼時候寄，狀態寫「${want}」`)
    else if (r.status !== want) errs.push(`${why}，但 ${doc} 第 ${r.line} 行的 ${kind} 狀態是「${r.status}」，要改成「${want}」`)
  }
  return errs
}
