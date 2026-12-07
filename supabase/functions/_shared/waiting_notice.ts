// 夥伴卡在要人處理的框上太久（todo-next-162）：驗證收發室送來的內容。
// 節點一律取自金鑰；這裡只收視窗名（或夥伴編號）、種類、選擇框的問題和選項。
import { optionalPartnerId } from "./partners.ts";

const KINDS = new Set(["permission", "input", "other", "login", "forward_stuck", "forward_stuck_manual", "stuck_prompt", "handoff_wait", "partner_down", "account_continued", "account_stuck"]);
// 收發室轉交連續被擋（#2146 ③）：detail 只收固定的原因代號、tool 只收次數（1～2 位數字），不收任何自由文字
const STUCK_REASONS = new Set(["frame", "no_id", "missing_fields", "recipient_conflict", "wrong_to", "head_mismatch", "not_in_flight", "record_unreadable"]);
const WINDOW_MAX = 60;
const DETAIL_MAX = 600;
// deno-lint-ignore no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;

// deno-lint-ignore no-control-regex
const KEEP_NEWLINE_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/g;

/** window：有帶 partner_id 時可以是 null（資料庫用那位夥伴目前的名字）；partner_id：選填，沒帶就沒有這個鍵 */
export type WaitingNotice = { window: string | null; kind: string; detail: string | null; tool: string | null; partner_id?: string };

export function parseWaitingNotice(body: unknown): WaitingNotice | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  const partner = optionalPartnerId(b.partner_id);
  if (partner === false || typeof b.kind !== "string" || !KINDS.has(b.kind)) return null;
  const cleaned = typeof b.window === "string" ? b.window.replace(CONTROL, "").trim() : "";
  const window = cleaned && [...cleaned].length <= WINDOW_MAX ? cleaned : null;
  if (!window && !partner) return null;
  if (b.detail !== undefined && b.detail !== null && typeof b.detail !== "string") return null;
  const content = parseContent(b, b.kind);
  return { window, kind: b.kind, ...content, ...(partner ? { partner_id: partner } : {}) };
}

// 依種類決定收哪些內容
function parseContent(b: Record<string, unknown>, kind: string): { detail: string | null; tool: string | null } {
  // 內容只有選擇框才收：權限框與 hook 框就算送來也丟掉，不讓指令內容進後台
  if (kind === "forward_stuck" || kind === "forward_stuck_manual") {
    const reason = typeof b.detail === "string" && STUCK_REASONS.has(b.detail) ? b.detail : null;
    const count = typeof b.tool === "string" && /^[0-9]{1,2}$/.test(b.tool) ? b.tool : null;
    return { detail: reason, tool: count };
  }
  // 換班接手等前任的子代理太久（#1908）：detail＝已等分鐘（1～4 位數字）、tool＝子代理件數（1～3 位數字），都只收純數字
  if (kind === "handoff_wait") {
    const minutes = typeof b.detail === "string" && /^[0-9]{1,4}$/.test(b.detail) ? b.detail : null;
    const agents = typeof b.tool === "string" && /^[0-9]{1,3}$/.test(b.tool) ? b.tool : null;
    return { detail: minutes, tool: agents };
  }
  // 夥伴不在了、判斷不出是不是它自己結束（#2578）：detail 一律丟掉；tool 只收 1～3 位數字（這次的夥伴人數），原樣保留
  if (kind === "partner_down") {
    const partners = typeof b.tool === "string" && /^[0-9]{1,3}$/.test(b.tool) ? b.tool : null;
    return { detail: null, tool: partners };
  }
  // 換帳號的畫面（#2725）：內文固定在資料庫，什麼內容都不收（畫面上有帳號，不能進後台）
  if (kind === "account_continued" || kind === "account_stuck") return { detail: null, tool: null };
  // 卡在確認框超過 5 分鐘（#2256）：電腦端擷取的那一段畫面，換行留著、其他控制字元換成空白，最多 600 字；工具名不收
  if (kind === "stuck_prompt") {
    const shot = typeof b.detail === "string" ? b.detail.replace(KEEP_NEWLINE_CONTROL, " ").trim() : "";
    return { detail: shot ? [...shot].slice(0, DETAIL_MAX).join("") : null, tool: null };
  }
  const raw = kind === "input" && typeof b.detail === "string" ? b.detail.replace(CONTROL, " ").trim() : "";
  const detail = raw ? [...raw].slice(0, DETAIL_MAX).join("") : null;
  // 工具名只有權限框才收，而且只收一般字元
  const tool = kind === "permission" && typeof b.tool === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(b.tool) ? b.tool : null;
  return { detail, tool };
}
