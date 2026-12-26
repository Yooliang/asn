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

export const demoBackend = (chats, clock = () => Date.now()) => {
  const opened = clock()
  const iso = ms => new Date(ms).toISOString()
  const keyOf = (node, agent) => `${node}|${agent ?? ''}`
  let made = 0
  const newId = () => `00000000-0000-4000-8000-${String(++made).padStart(12, '0')}`
  const seed = ({ dir, minutes, body }) => {
    const at = iso(opened - minutes * 60_000)
    return { id: newId(), dir, body, created_at: at, delivered_at: at, acked_at: at }
  }
  const logs = new Map(Object.entries(chats).map(([key, rows]) => [key, rows.map(seed)]))
  const sent = new Map()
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
  }
  return async (cmd, args, next) => (Object.hasOwn(acts, cmd) ? acts[cmd](args ?? {}) : next(cmd, args))
}

export const DEMO_BACKEND_JS = `window.__smokeAround.push((${demoBackend.toString()})(${JSON.stringify(DEMO_CHATS)}));`
