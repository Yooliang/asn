// 節點信箱（沒帶 agent、partner_id 的 inbox）的排除清單：這一頁不要回的信。三個查詢參數都是逗號分隔、都選填：
//   exclude=名字1,名字2           寄給這些視窗名的信
//   exclude_partners=p_…,p_…      算這些夥伴的信（#2479 B8；只認呼叫節點、同租戶的夥伴，由資料庫核對與判斷）
//   exclude_ids=信件編號,信件編號  這幾封信（#2479 B8；用戶端認不出收件夥伴、先留著的信）
// 內建收發室對寄給 ASN 自己視窗的信不 ack，一多就占滿「最舊 50 封」那一頁、擋住別人的新信（行頭堵塞）。
// 只多傳有帶且合格的那幾個參數；都沒帶＝舊呼叫完全不變。
import { parseAgentName } from "./agent_inbox.ts";
import { PARTNER_ID_RE } from "./partners.ts";
import { UUID_RE } from "./relay_ops.ts";

// 回傳型別用 PromiseLike：呼叫端傳的是 db.rpc()，它只有 then、不是 Promise（#2197）
export type InboxRpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;

/** 三種清單各自的上限 */
export const MAX_EXCLUDE = 50;

// 逗號分隔的清單：不合格的那一個略過、重複只留一個、超過上限只取前面的；一個都沒有回 null
function parseList(raw: string | null | undefined, accept: (part: string) => string | null): string[] | null {
  if (typeof raw !== "string" || raw === "") return null;
  const found = raw.split(",").map(accept).filter((v): v is string => v !== null);
  const list = [...new Set(found)].slice(0, MAX_EXCLUDE);
  return list.length ? list : null;
}

// 視窗名：空、控制字元、過長、頭尾有空白的不合格
export function parseExclude(raw: string | null | undefined): string[] | null {
  return parseList(raw, parseAgentName);
}

export function parseExcludePartners(raw: string | null | undefined): string[] | null {
  return parseList(raw, (v) => PARTNER_ID_RE.test(v) ? v : null);
}

export function parseExcludeIds(raw: string | null | undefined): string[] | null {
  return parseList(raw, (v) => UUID_RE.test(v) ? v : null);
}

export async function readNodeInbox(
  rpc: InboxRpc,
  nodeId: string,
  rawExclude: string | null | undefined,
  more: { partners?: string | null; ids?: string | null } = {},
): Promise<{ data: unknown; error: unknown }> {
  const lists = {
    p_exclude_agents: parseExclude(rawExclude),
    p_exclude_partners: parseExcludePartners(more.partners),
    p_exclude_ids: parseExcludeIds(more.ids),
  };
  const given = Object.fromEntries(Object.entries(lists).filter(([, v]) => v !== null));
  if (Object.keys(given).length === 0) return await rpc("asn_relay_inbox", { p_node: nodeId });
  const r = await rpc("asn_relay_inbox", { p_node: nodeId, ...given });
  // migration 還沒套（函式沒有帶到的參數）時退回不排除的讀法，不讓收信整個壞掉
  if (r.error) return await rpc("asn_relay_inbox", { p_node: nodeId });
  return r;
}
