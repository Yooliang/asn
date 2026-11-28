// 機器橋回報的視窗名單（roster 動作）的整理：只取 name／status／cwd_label／engine，多餘欄位丟掉。
// engine＝這個視窗背後是哪家 AI（claude／codex／gemini／grok…）。格式不對或沒帶（舊版機器橋）就是 null，
// 不因此拒絕整份名單；detail（選填，最多 80 字）同理；資料庫那邊也有同樣的格式檢查（supabase/sql/19_roster_engine.sql）。

import { isReservedSender } from "./reserved_sender.ts";
export type RosterAgent = { name: unknown; status: unknown; cwd_label: unknown; engine: string | null; detail: string | null; context_pct: number | null; mod_loaded: boolean | null; kind: string; receivable: boolean; model: string | null; hidden: boolean | null; active_at: number | null; elevated: true | null };

export const DETAIL_MAX = 80;
export const MODEL_MAX = 60;

/** 名單回報後要敲的門鈴：資料庫回 bell_topics（只有名單有變且過了頻率限制才有）；不是字串陣列或舊資料庫沒有＝空，最多 20 個 */
export function rosterBellTopics(data: unknown): string[] {
  const l = (data as { bell_topics?: unknown } | null)?.bell_topics;
  if (!Array.isArray(l)) return [];
  return [...new Set(l.filter((t): t is string => typeof t === "string" && t.length > 0 && t.length <= 100))].slice(0, 20);
}

/** #2498：資料庫丟掉的不合規名單條目（dropped）：只在有丟時才有；整理成最多 100 筆 { name, name_len, reason }，name 最多 80 字。沒有或格式不對＝空（回應就不帶這個鍵） */
export function rosterDropped(data: unknown): Array<{ name: string | null; name_len: number | null; reason: string }> {
  const l = (data as { dropped?: unknown } | null)?.dropped;
  if (!Array.isArray(l)) return [];
  return l.slice(0, 100).filter((d) => d && typeof d === "object" && typeof (d as { reason?: unknown }).reason === "string").map((d) => {
    const x = d as { name?: unknown; name_len?: unknown; reason: string };
    return {
      name: typeof x.name === "string" ? [...x.name].slice(0, 80).join("") : null,
      name_len: typeof x.name_len === "number" && Number.isFinite(x.name_len) ? x.name_len : null,
      reason: x.reason.slice(0, 40),
    };
  });
}

// 上下文已用百分比：只收 0～100 的有限數字（四捨五入成整數），其餘＝null，不因此拒絕整份名單
export function contextPct(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? Math.round(v) : null;
}

export const ENGINE_RE = /^[a-z][a-z0-9_-]{0,19}$/;

export function normalizeRosterAgents(agents: Array<Record<string, unknown>>, nodeId: string | null = null): RosterAgent[] {
  // 寄件名保留字檢查（見 reserved_sender.ts）：名字是保留的視窗不收進名單（只有這台自己的預設橋名放行）；其他視窗照常
  return agents.filter((a) => !(typeof a?.name === "string" && isReservedSender(a.name, nodeId))).map((a) => ({
    name: a?.name,
    status: a?.status ?? null,
    cwd_label: a?.cwd_label ?? null,
    engine: typeof a?.engine === "string" && ENGINE_RE.test(a.engine) ? a.engine : null,
    // 可選的補充說明（Claude Code 外掛狀態）：不是字串或空白＝null，過長截斷，不因此拒絕整份名單
    detail: typeof a?.detail === "string" && a.detail.trim() ? [...a.detail.trim()].slice(0, DETAIL_MAX).join("") : null,
    context_pct: contextPct(a?.context_pct),
    // 這個視窗有沒有載入 ASN 外掛（選填，只收布林；舊版機器橋沒帶＝null）
    mod_loaded: typeof a?.mod_loaded === "boolean" ? a.mod_loaded : null,
    // 條目種類（window＝AI 視窗；service 等）／能不能收信／背後的模型：舊版沒帶或壞值＝window／true／null
    kind: typeof a?.kind === "string" && ENGINE_RE.test(a.kind) ? a.kind : "window",
    receivable: typeof a?.receivable === "boolean" ? a.receivable : true,
    model: typeof a?.model === "string" && a.model.trim() ? [...a.model.trim()].slice(0, MODEL_MAX).join("") : null,
    // 這個視窗目前是不是隱藏的（選填，只收布林；沒有視窗或舊版橋沒帶＝null）。前景／背景只代表視窗隱藏與否，與 ACP 通道無關
    hidden: typeof a?.hidden === "boolean" ? a.hidden : null,
    // 0.2 E2（#397）：橋回報的最後收信／忙碌時間（毫秒）：只收正整數；舊版橋沒帶或壞值＝null（資料庫只寫進夥伴的最後活動時間，未來的時間當現在）
    active_at: Number.isSafeInteger(a?.active_at) && (a.active_at as number) > 0 ? a.active_at as number : null,
    // 這個視窗是系統管理員身分開的、收發室轉不進去（#1634，電腦端 #1630／#1633 會送）：只收 true，其他一律 null。只是顯示用的資訊，不能拿來當權限判斷
    elevated: a?.elevated === true ? true : null,
  }));
}
