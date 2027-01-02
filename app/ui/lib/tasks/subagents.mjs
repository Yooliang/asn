import { partnerEngine } from '../partner/partner-ops.mjs'
import { codexManageOn } from '../core/flags.mjs'

export const hasSubagents = engine => engine === 'claude' || engine === 'pi' || (engine === 'codex' && codexManageOn())

const SUBAGENTS_IN_TASKS = ['gemini', 'grok', 'minimax']
export const subagentsInTasks = vendor => SUBAGENTS_IN_TASKS.includes(vendor)

export const SUBAGENT_POLL_MS = 5000

export function canOfferSubagents(friend, { selfNode, engine }) {
  if (!friend || friend.pending) return false
  if (!hasSubagents(engine)) return false
  if (partnerEngine(friend) === 'acp') return false
  return friend.node === selfNode
}

export function subagentView(q) {
  const items = Array.isArray(q?.items) ? q.items.map(it => ({
    id: String(it?.id ?? ''),
    text: String(it?.description || '').trim() || '（沒有描述）',
    kind: String(it?.kind || '').trim(),
  })) : []
  const count = Math.max(items.length, Number(q?.count) || 0)
  return {
    count,
    items,
    more: Math.max(0, count - items.length),
    label: count > 0 ? `子代理 ${count}` : '子代理',
    tip: count > 0 ? `這個代理正在跑 ${count} 個子代理，按一下看各自在做什麼` : '看這個代理有沒有子代理正在跑',
    empty: !q ? '檢查中…' : q.known === false ? '現在看不到子代理' : '目前沒有子代理在執行',
  }
}
