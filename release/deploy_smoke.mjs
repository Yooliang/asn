export const SMOKE_GROUP_PREFIX = '煙測-6880-'
export const PERM_REJECT_CODES = Object.freeze(['perm_over_max', 'perm_web_denied', 'consent_required'])
export const WEB_ONLY_FORBIDDEN = Object.freeze(['room_create', 'room_add', 'group_upgrade'])
export const CARDS_OVER = 100

export const MANUAL_ROWS = Object.freeze([
  { row: 4376, title: '被新登入取代的舊網頁登入打動作被拒；寄信給本人含推播、群組三台看得到、寄給夥伴視窗、名單正常', needs: '同一帳號兩個瀏覽器、一支手機' },
  { row: 4385, title: '電腦與手機各叫一次列出網頁登入、登出指定一筆、登出全部', needs: '電腦版與手機版 ASN' },
  { row: 4386, title: 'LIFF 用 LINE 登入建帳號、一次性連結換憑證', needs: '一個 LINE 帳號（第二個測試帳號）' },
  { row: 4390, title: '開著網頁時群組有人發言，網頁收到門鈴並讀到新訊息', needs: '第二台裝置或第二個測試帳號' },
  { row: 4391, title: '改閒置檔位並等到時登出；設備頁逐台、全部登出', needs: '手機 ASN' },
  { row: 5133, title: '正式庫 relay.nodes 沒有 roster_bell_at、節點回報持續進來', needs: '能查後台的人（雯）' },
  { row: 5535, title: '名單用量：Claude 五欄都在、Codex／pi 沒有壓縮鍵', needs: '電腦版 ASN 上有 Claude、Codex 夥伴' },
  { row: 5653, title: 'DGX 節點擁有者信未送達的唯讀統計前後對照', needs: '能查後台的人（雯）' },
  { row: 5897, title: 'AI 扣卡 room_card_use 扣得到、剩 0 回 card_empty', needs: '第二個測試帳號當受邀者，加上邀請人的 AI 設備' },
  { row: 5899, title: 'asn-cli room card-use 對真群組實扣一次，看剩餘張數與結束碼', needs: '同上（#5897）' },
  { row: 5957, title: '附件被退回後不再佔上傳額度與頻率', needs: '電腦版 ASN 傳一個會被退回的附件' },
  { row: 5113, title: '名單鈴節流：30 秒內改三次忙閒，其他台最多收兩次', needs: '兩台裝置，照 #4927 量法' },
  { row: 5114, title: '沒有未讀時開著 10 分鐘 read_sync 0 次、A 台讀信後 B 台紅點消失', needs: '兩台裝置，照 #4927 量法' },
  { row: 5115, title: '入口每日請求量預警觸發一次、量法前後對照貼 #4927', needs: '能查後台的人（雯）' },
])

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const brief = r => (r.ok ? '成功' : `HTTP ${r.status ?? '?'}${r.code ? ` ${r.code}` : ''}`)
const pass = basis => ({ pass: true, basis })
const fail = basis => ({ pass: false, basis })
const sameCodeLink = (link, code) => typeof link === 'string' && typeof code === 'string' && code.length > 0 && link.endsWith(code)

export function makeChecks(stamp) {
  return [
    {
      row: 4392, title: 'whoami 帶 line_invite；perm_max 有沒有看是哪一版',
      plan: 'whoami：line_invite 要是真假值；perm_max 是字串算 #4392 版過，沒有這一欄算 #6914 版過',
      async run(ctx) {
        const r = await ctx.call('whoami')
        if (!r.ok || !isObj(r.body)) return fail(`whoami ${brief(r)}`)
        ctx.lineInvite = r.body.line_invite === true
        const perm = r.body.perm_max, gone = perm === undefined
        const okPerm = gone || typeof perm === 'string', okLine = typeof r.body.line_invite === 'boolean'
        const basis = `perm_max ${gone ? '沒有：線上是 #6914 版' : okPerm ? `＝${perm}：線上是 #4392 版` : '不是字串'}；line_invite ${okLine ? `＝${r.body.line_invite}` : '缺'}`
        return okPerm && okLine ? pass(basis) : fail(basis)
      },
    },
    {
      row: 4390, title: '網頁路線建群組、改名',
      plan: `group_create（名字 ${SMOKE_GROUP_PREFIX}${stamp}）→ group_rename；建出來的群組跑完一定 group_leave`,
      async run(ctx) {
        const c = await ctx.call('group_create', { name: `${SMOKE_GROUP_PREFIX}${stamp}` })
        const room = isObj(c.body) && typeof c.body.room_id === 'string' ? c.body.room_id : ''
        if (!c.ok || !room) return fail(`group_create ${brief(c)}${c.ok ? '，回應沒有 room_id' : ''}`)
        ctx.rooms.push(room)
        const n = await ctx.call('group_rename', { room, name: `${SMOKE_GROUP_PREFIX}${stamp}-改名` })
        return n.ok ? pass('group_create 成功、group_rename 成功') : fail(`group_create 成功；group_rename ${brief(n)}`)
      },
    },
    {
      row: 4390, title: '網頁路線不能做的群組動作被擋',
      plan: `${WEB_ONLY_FORBIDDEN.join('、')} 各打一次，都要回 403 web_forbidden`,
      async run(ctx) {
        const out = []
        for (const action of WEB_ONLY_FORBIDDEN) {
          const r = await ctx.call(action, {})
          out.push({ action, blocked: !r.ok && r.status === 403 && r.code === 'web_forbidden', text: brief(r) })
        }
        const basis = out.map(o => `${o.action} ${o.text}`).join('；')
        return out.every(o => o.blocked) ? pass(basis) : fail(basis)
      },
    },
    {
      row: 5911, title: '建立邀請同時回 ASN 與 LINE 兩條連結，帶同一個碼',
      plan: 'group_invite_create（kind room）：看 link；line_invite 開著時也要有 line_link，兩條結尾是同一個碼；建出來的邀請跑完一定撤銷',
      async run(ctx) {
        const room = ctx.rooms[0]
        if (!room) return fail('前面沒建出群組，沒辦法建邀請')
        const r = await ctx.call('group_invite_create', { kind: 'room', room })
        if (!r.ok || !isObj(r.body)) return fail(`group_invite_create ${brief(r)}`)
        if (typeof r.body.id === 'string') ctx.invites.push(r.body.id)
        ctx.inviteCode = typeof r.body.code === 'string' ? r.body.code : ''
        const asnOk = sameCodeLink(r.body.link, ctx.inviteCode)
        const hasLine = 'line_link' in r.body
        const lineOk = ctx.lineInvite ? sameCodeLink(r.body.line_link, ctx.inviteCode) : !hasLine
        const basis = `ASN 連結${asnOk ? '帶這次的碼' : '沒帶這次的碼'}；line_invite＝${ctx.lineInvite}，LINE 連結${hasLine ? (lineOk ? '帶同一個碼' : '碼不一樣') : '沒有'}`
        return asnOk && lineOk ? pass(basis) : fail(basis)
      },
    },
    {
      row: 4390, title: '網頁路線預覽剛建的邀請',
      plan: 'group_invite_preview：用上一步的碼預覽，要成功',
      async run(ctx) {
        if (!ctx.inviteCode) return fail('上一步沒拿到邀請碼')
        const r = await ctx.call('group_invite_preview', { code: ctx.inviteCode })
        return r.ok ? pass('group_invite_preview 成功') : fail(`group_invite_preview ${brief(r)}`)
      },
    },
    {
      row: 4392, title: '高於只看的權限：#4392 版被拒，#6006 版照收不存',
      plan: 'group_invite_create 帶 perm do、不勾同意：被拒（perm_over_max、perm_web_denied、consent_required）算 #4392 版過；成功算 #6006 版過，並撤銷',
      async run(ctx) {
        const room = ctx.rooms[0]
        if (!room) return fail('前面沒建出群組')
        const r = await ctx.call('group_invite_create', { kind: 'room', room, perm: 'do', consent: false })
        if (r.ok) {
          if (isObj(r.body) && typeof r.body.id === 'string') ctx.invites.push(r.body.id)
          return pass('建立成功：線上是 #6006 版（權限照收不存）')
        }
        return PERM_REJECT_CODES.includes(r.code) ? pass(`被拒 ${r.code}：線上是 #4392 版`) : fail(`group_invite_create ${brief(r)}，不是兩版預期的結果`)
      },
    },
    {
      row: 5896, title: '卡片預設張數與上限',
      plan: `group_card_empty_list 看 defaults 的 ask、exec 是 0～99 的整數；group_invite_create 帶 ask_cards ${CARDS_OVER} 與 -1 都要被拒`,
      async run(ctx) {
        const room = ctx.rooms[0]
        const d = await ctx.call('group_card_empty_list', {})
        const defs = isObj(d.body) && isObj(d.body.defaults) ? d.body.defaults : null
        const inRange = v => Number.isInteger(v) && v >= 0 && v < CARDS_OVER
        const defOk = d.ok && defs && inRange(defs.ask) && inRange(defs.exec)
        const rejects = []
        for (const ask of [CARDS_OVER, -1]) {
          if (!room) { rejects.push({ ask, blocked: false, text: '沒有群組' }); continue }
          const r = await ctx.call('group_invite_create', { kind: 'room', room, ask_cards: ask, exec_cards: 1 })
          if (r.ok && isObj(r.body) && typeof r.body.id === 'string') ctx.invites.push(r.body.id)
          rejects.push({ ask, blocked: !r.ok && (r.code === 'cards_over_max' || r.code === 'bad_request'), text: brief(r) })
        }
        const basis = `defaults ${defOk ? `ask＝${defs.ask}、exec＝${defs.exec}` : `讀不到（${brief(d)}）`}；${rejects.map(x => `ask_cards ${x.ask} → ${x.text}`).join('；')}`
        return defOk && rejects.every(x => x.blocked) ? pass(basis) : fail(basis)
      },
    },
  ]
}

export const LOGOUT_CHECK = Object.freeze({
  row: 4376, title: '網頁登入清單看得到這一筆，登出後這個登入打動作被拒',
  plan: 'web_sessions_list 要有 current 的那一筆 → web_logout → 再打 whoami 要回 401（最後才做，做完這個登入就失效）',
  async run(ctx) {
    const l = await ctx.call('web_sessions_list')
    const list = isObj(l.body) && Array.isArray(l.body.sessions) ? l.body.sessions : null
    const seen = Boolean(list?.some(s => isObj(s) && s.current === true))
    const o = await ctx.call('web_logout', {})
    const w = await ctx.call('whoami')
    const basis = `清單${list ? `${list.length} 筆，${seen ? '有' : '沒有'}這一筆` : `讀不到（${brief(l)}）`}；web_logout ${brief(o)}；登出後 whoami ${brief(w)}`
    return seen && o.ok && !w.ok && w.status === 401 ? pass(basis) : fail(basis)
  },
})

async function sweepOne(ctx, what, action, body) {
  try {
    const r = await ctx.call(action, body)
    return { what, ok: r.ok, text: brief(r) }
  } catch (e) {
    return { what, ok: false, text: `執行時出錯：${e?.name ?? 'Error'}` }
  }
}

async function cleanup(ctx) {
  const lines = []
  for (const id of ctx.invites) lines.push(await sweepOne(ctx, '撤銷邀請', 'group_invite_revoke', { id }))
  for (const room of ctx.rooms) lines.push(await sweepOne(ctx, '離開測試群組', 'group_leave', { room }))
  return lines
}

export function planText(stamp, { logout = true } = {}) {
  const auto = [...makeChecks(stamp), ...(logout ? [LOGOUT_CHECK] : [])]
  return [
    '會自動查的（只用你自己這個網頁登入）：',
    ...auto.map(c => `- #${c.row} ${c.title}：${c.plan}`),
    '- 收尾：撤銷這次建的邀請、離開這次建的群組',
    '要手動查的（步驟在 docs/release/部署後煙測-6880.md）：',
    ...MANUAL_ROWS.map(m => `- #${m.row} ${m.title}（要：${m.needs}）`),
  ]
}

export async function runSmoke({ call, log, stamp, dryRun = false, logout = true }) {
  if (dryRun) {
    for (const line of planText(stamp, { logout })) log(line)
    return { results: [], cleanup: [], dryRun: true }
  }
  const ctx = { call, rooms: [], invites: [], lineInvite: false, inviteCode: '' }
  const results = []
  let swept = []
  try {
    for (const c of makeChecks(stamp)) {
      let r
      try { r = await c.run(ctx) } catch (e) { r = fail(`執行時出錯：${e?.name ?? 'Error'}`) }
      results.push({ row: c.row, title: c.title, ...r })
      log(`#${c.row} ${r.pass ? '過' : '沒過'}：${c.title}｜依據：${r.basis}`)
    }
  } finally {
    swept = await cleanup(ctx)
    for (const s of swept) log(`收尾 ${s.what}：${s.text}`)
  }
  if (logout) {
    let r
    try { r = await LOGOUT_CHECK.run(ctx) } catch (e) { r = fail(`執行時出錯：${e?.name ?? 'Error'}`) }
    results.push({ row: LOGOUT_CHECK.row, title: LOGOUT_CHECK.title, ...r })
    log(`#${LOGOUT_CHECK.row} ${r.pass ? '過' : '沒過'}：${LOGOUT_CHECK.title}｜依據：${r.basis}`)
  }
  for (const m of MANUAL_ROWS) log(`#${m.row} 手動：${m.title}（要：${m.needs}）`)
  return { results, cleanup: swept, dryRun: false }
}
