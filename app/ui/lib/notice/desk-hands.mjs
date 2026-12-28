// 電腦版名單的大手要分得出紅黃（#3101）。詢問清單只有正在看的那一位，其他停著等人選的在這裡另外拿一次內容，
// 只算顏色、不留本文；也不併進詢問清單（清單裡多出別位，上面那一條的 5 秒輪詢會被帶起來）。
// 自己這台的問這台的程式（不打後台）。別台的向後台拿（一次全部）：名單上多了在等的人問一次；之後只有沒帶種類的
// 門鈴才再問，同一批最多 BELL_ASKS 次；兩次至少隔 POLL_MS；沒人在等、視窗看不到都不問。
import { askFor, waitTone, waitsChoice } from './ask-box.mjs'
import { isOwnPartner, localRow } from './desk-ask-api.mjs'
import { POLL_MS, normalizeList } from './perm-ask.mjs'
import { sinceMs } from '../core/paced-query.mjs'

export const BELL_ASKS = 3
const LOCAL_ROW_MS = 60_000

/**
 * friends：名單；viewing：正在看的那一位（它的內容詢問狀態自己在拿，沒有回 null）
 * local：{ offer(partnerId) }；remote：{ permReqList() }；mark(對話鍵, 'danger'|'normal')：記下顏色
 * 呼叫端定時叫 tick()、收到沒帶種類的門鈴叫 bell()
 */
export function createDeskHands({ friends, viewing, selfNode, signedIn, screen, local, remote, mark, now = Date.now }) {
  let batch = new Set()   // 名單上停著等人選的別台夥伴
  let owed = false        // 多了人、還沒問
  let rung = false        // 有門鈴還沒處理
  let bellAsks = 0
  let askedAt = -Infinity
  let busy = false
  const warned = new Set()
  // 拿不到只影響手的顏色（點進去框照樣讀）：記一筆就好。同一句只記一次，換了別種錯誤照樣記得到
  const warn = (who, e) => {
    const line = `[ASN] 名單大手拿不到${who}的詢問內容：${e?.message ?? e}`
    if (!warned.has(line)) console.warn(line)
    warned.add(line)
  }

  const waiting = () => (friends() ?? []).filter(f => !f.room && f.partnerId && waitsChoice(f))

  function learn(f, raw) {
    const req = askFor(normalizeList(raw, () => '', now()), f)
    // 問的期間那位可能已經選完：不在等的不記，免得下一個框一開始就沿用
    if (req && waiting().some(x => x.id === f.id)) mark(f.id, waitTone(f, [req]))
  }

  async function readOwn(rows) {
    for (const f of rows) {
      // 每位各自接錯：一位讀不到，不能連累後面的人和別台那一段
      try {
        const offer = await local.offer(f.partnerId)
        if (offer) learn(f, { requests: [localRow(offer, f, now() + LOCAL_ROW_MS)] })
      } catch (e) { warn('本機夥伴', e) }
    }
  }

  async function askOthers(rows) {
    if (!(owed || rung) || !rows.length || !signedIn() || sinceMs(askedAt, now()) < POLL_MS) return
    if (!owed) bellAsks += 1
    askedAt = now(); owed = false; rung = false
    const raw = await remote.permReqList()
    rows.forEach(f => learn(f, raw))
  }

  async function tick() {
    const rows = waiting()
    const others = rows.filter(f => !isOwnPartner(f, selfNode()))
    const ids = new Set(others.map(f => f.id))
    const added = others.some(f => !batch.has(f.id))
    if (added || ids.size !== batch.size) { batch = ids; bellAsks = 0; owed = owed || added }
    if (busy || !screen.visible()) return
    busy = true
    try {
      const here = viewing()?.id
      await readOwn(rows.filter(f => isOwnPartner(f, selfNode()) && f.id !== here))
      await askOthers(others.filter(f => f.id !== here))
    } catch (e) { warn('別台夥伴', e) } finally { busy = false }
  }

  return { tick, bell: () => { if (bellAsks < BELL_ASKS) rung = true } }
}
