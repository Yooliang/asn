export const DEMO_CHATS = Object.freeze({
  'P|demo': [
    { dir: 'me', minutes: 42, body: '首頁的登入按鈕在手機上被切掉了，幫我看一下' },
    { dir: 'them', minutes: 38, body: '找到了，是按鈕的寬度寫死。我改成跟著畫面縮，手機和電腦都試過，現在看得到整顆按鈕。' },
    { dir: 'me', minutes: 36, body: '好，順便看看註冊頁有沒有一樣的問題' },
    { dir: 'them', minutes: 31, body: '註冊頁也有，一起改好了。' },
  ],
  'P|報表': [
    { dir: 'me', minutes: 12, body: '把這個月的銷售整理成一張表，照地區分' },
    { dir: 'them', minutes: 11, body: '收到。資料讀完了，正在依地區加總，做好就傳給你。' },
  ],
  'Q|審稿': [
    { dir: 'them', minutes: 95, body: '第三段的日期和標題對不起來，標題寫週五，內文寫週四，要以哪個為準？' },
    { dir: 'me', minutes: 90, body: '以內文的週四為準' },
    { dir: 'them', minutes: 88, body: '標題改成週四了，其他地方沒有問題，可以寄出。' },
  ],
})

export const DEMO_SELF = 'P'
export const DEMO_NAME_TAKEN = '這個名字已經有一位夥伴在用了'

export const DEMO_CARDS = Object.freeze({
  defaults: { ask: 10, exec: 3 },
  people: [
    { member: 'x:00000000-0000-4000-8000-000000000001', name: '王小姐', ai_name: '報表', partner_id: 'p_00000000000000000001', room: 'demo-room', ask: 2, exec: 0, minutes: 10 },
    { member: 'x:00000000-0000-4000-8000-000000000002', name: '林經理', ai_name: '審稿', partner_id: 'p_00000000000000000002', room: 'demo-room', ask: 0, exec: 1, minutes: 1440 },
  ],
})

export const demoBackend = ({ chats, cards, self, nameTaken }, clock = () => Date.now()) => {
  const startedAt = clock()
  const iso = ms => new Date(ms).toISOString()
  const keyOf = (node, agent) => `${node}|${agent ?? ''}`
  let made = 0
  const newId = () => `00000000-0000-4000-8000-${String(++made).padStart(12, '0')}`
  const seed = ({ dir, minutes, body }) => {
    const at = iso(startedAt - minutes * 60_000)
    return { id: newId(), dir, body, created_at: at, delivered_at: at, acked_at: at }
  }
  const logs = new Map(Object.entries(chats).map(([key, rows]) => [key, rows.map(seed)]))
  const sent = new Map(), names = new Map(), opened = new Map(), launched = new Set()
  const engineOf = profile => /^(codex|gemini|grok)/.exec(String(profile ?? ''))?.[1]
  const withChanges = r => ({ ...r, members: r.members.map(m => ({ ...m, name: names.get(m.id) ?? m.name, agents: [...(m.agents ?? []), ...(opened.get(m.id) ?? [])] })) })
  const openPartner = async (node, { name, cwd, profile, model }, next) => {
    const now = withChanges(await next('relay_list')).members.find(m => m.id === node)
    if (now?.agents.some(a => a.name === name)) throw nameTaken
    const partner = { name, status: 'idle', cwd_label: String(cwd ?? '').split(/[\\/]/).filter(Boolean).at(-1) ?? name, partner_id: `p_${newId().replaceAll('-', '').slice(-20)}` }
    opened.set(node, [...(opened.get(node) ?? []), { ...partner, ...(engineOf(profile) ? { engine: engineOf(profile) } : {}), ...(model ? { model } : {}) }])
  }
  const rename = ({ node, name }) => {
    names.set(node, name)
    return { ok: true, name, changed: true, ...(node === self ? { self_renamed: true, window_name: name } : {}) }
  }
  const rooms = new Map()
  const aiMember = async (key, next) => {
    const [node, ...rest] = key.split('~'), name = rest.join('~')
    const a = withChanges(await next('relay_list')).members.find(m => m.id === node)?.agents.find(x => x.name === name)
    return { key, name, member_kind: 'ai', kind: 'window', mine: true, engine: a?.engine ?? 'claude', online: a?.online !== false, partner_id: a?.partner_id ?? null }
  }
  const cardDefaults = { ...cards.defaults }
  const people = cards.people.map(({ minutes, ...p }) => ({ ...p, empty_at: iso(startedAt - minutes * 60_000) }))
  const cardActs = {
    group_card_empty_list: () => ({ defaults: cardDefaults, rows: people.map(p => ({ ...p, empty: ['ask', 'exec'].filter(k => p[k] === 0) })).filter(p => p.empty.length) }),
    group_card_default_set: ({ ask, exec }) => Object.assign(cardDefaults, { ask, exec }),
    group_card_find: ({ q }) => ({ people: people.filter(p => `${p.name} ${p.ai_name}`.includes(q)).map(({ name, ...card }) => ({ name, cards: [card] })) }),
    group_card_grant: ({ member, ai, kind, count }) => {
      const p = people.find(x => x.member === member && x.partner_id === ai)
      p[kind] += count
      return { remaining: p[kind] }
    },
  }
  const groupActs = {
    group_create: async ({ name, ai }, next) => {
      const id = newId()
      const members = [{ key: '~u:me', name: '我', member_kind: 'human', role: 'owner', mine: true }, ...await Promise.all((ai ?? []).map(key => aiMember(key, next)))]
      rooms.set(id, { id, name, is_host: true, members, mine: [{ member: '~u:me', unread: 0 }], created_at: iso(clock()), messages: [] })
      return { id }
    },
    group_rename: ({ room, name }) => { rooms.get(room).name = name; return { ok: true } },
    group_leave: ({ room }) => { rooms.delete(room); return { ok: true } },
    group_ai_add: async ({ room, keys }, next) => {
      rooms.get(room).members.push(...await Promise.all(keys.map(key => aiMember(key, next))))
      return { ok: true }
    },
    group_ai_remove: ({ room, key }) => { rooms.get(room).members = rooms.get(room).members.filter(m => m.key !== key); return { ok: true } },
    group_allow_others: ({ room, key, allow }) => { for (const m of rooms.get(room).members) if (m.key === key) m.allow_others = allow; return { ok: true } },
    group_confirm_list: () => ({ confirms: [] }),
  }
  const roomRow = ({ messages, ...room }) => {
    const last = messages.at(-1)
    return { ...room, last_seq: messages.length, ...(last ? { last_body: last.body, last_from_name: '我', last_from_kind: 'human', last_at: last.at } : {}) }
  }
  const readRoom = async (cmd, args, next) => {
    const room = rooms.get(args.room)
    if (!room) return next(cmd, args)
    return { messages: room.messages.filter(m => m.seq > (args.since ?? 0)).slice(-(args.limit || 50)), last_seq: room.messages.length, reads: [], wakes: [] }
  }
  const postRoom = async (cmd, args, next) => {
    const { room: id, body, reply_to: replyTo } = args.body, room = rooms.get(id)
    if (!room) return next(cmd, args)
    const seq = room.messages.length + 1, quoted = room.messages.find(m => m.seq === replyTo)
    room.messages.push({ seq, from: '~u:me', from_name: '我', at: iso(clock()), body, relation: 'mine', from_kind: 'human', ...(quoted ? { reply_to: { seq: replyTo, from: '~u:me', from_label: '我', excerpt: quoted.body.slice(0, 80) } } : {}) })
    return { seq }
  }
  const wrapped = {
    relay_group: async (cmd, args, next) => {
      if (Object.hasOwn(cardActs, args.action)) return cardActs[args.action](args.body ?? {})
      const act = Object.hasOwn(groupActs, args.action) && (!args.body?.room || rooms.has(args.body.room)) ? groupActs[args.action] : null
      return act ? act(args.body ?? {}, next) : next(cmd, args)
    },
    relay_room_read: readRoom, android_room_read: readRoom, relay_room_post: postRoom, android_room_post: postRoom,
  }
  const launch = async ({ body }, next) => {
    await openPartner(body.node, body, next)
    const id = newId()
    launched.add(id)
    return { id }
  }
  const withLaunches = (r, { ids }) => ({ ...r, launches: (ids ?? []).filter(id => launched.has(id)).map(id => ({ id, status: 'ok' })) })
  const acts = {
    relay_chat_history: ({ node, agent, before, limit }) => ({
      messages: (logs.get(keyOf(node, agent)) ?? []).filter(m => !before || m.created_at < before).slice(-(limit || 50)),
    }),
    relay_send: ({ payload }) => {
      const id = newId(), at = iso(clock()), key = keyOf(payload.to_node, payload.to_agent)
      sent.set(id, at)
      if (!payload.nudge) logs.set(key, [...(logs.get(key) ?? []), { id, dir: 'me', body: payload.body, created_at: at, delivered_at: at, acked_at: null }])
      return { id }
    },
    relay_sent_status: ({ ids }) => ({ status: ids.filter(id => sent.has(id)).map(id => ({ id, delivered_at: sent.get(id), acked_at: null, replied_at: null })) }),
    device_rename: rename,
    android_known_rename: rename,
    partner_launch_local: async ({ req }, next) => { await openPartner(self, req, next); return { ok: true } },
    relay_launch: launch,
    android_launch: launch,
  }
  const seen = {
    relay_list: withChanges,
    relay_rooms: r => ({ ...r, rooms: [...(r.rooms ?? []), ...[...rooms.values()].map(roomRow)] }),
    relay_launchers: withLaunches,
    android_launchers: withLaunches,
  }
  return async (cmd, args, next) => {
    if (Object.hasOwn(acts, cmd)) return acts[cmd](args ?? {}, next)
    if (Object.hasOwn(wrapped, cmd)) return wrapped[cmd](cmd, args ?? {}, next)
    const r = await next(cmd, args)
    return Object.hasOwn(seen, cmd) && r ? seen[cmd](r, args ?? {}) : r
  }
}

export const DEMO_BACKEND_JS = `window.__smokeAround.push((${demoBackend.toString()})(${JSON.stringify({ chats: DEMO_CHATS, cards: DEMO_CARDS, self: DEMO_SELF, nameTaken: DEMO_NAME_TAKEN })}));`
