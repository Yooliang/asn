// 夥伴卡在要人處理的框上太久（todo-next-162）：驗證收發室送來的內容。
// 節點一律取自金鑰；這裡只收視窗名（或夥伴編號）、種類、選擇框的問題和選項。
import { optionalPartnerId } from "./partners.ts";
import { CONTROL_CHARS_ALL as CONTROL } from "./control_chars.ts";

const KINDS = new Set(["permission", "input", "other", "login", "forward_stuck", "forward_stuck_manual", "stuck_prompt", "handoff_wait", "account_continued", "account_stuck"]);
const STUCK_REASONS = new Set(["frame", "no_id", "missing_fields", "recipient_conflict", "wrong_to", "head_mismatch", "not_in_flight", "record_unreadable"]);
const STUCK_SCREENS = new Set(["trust", "external_imports", "question", "question_view", "plan_approval", "attention"]);
const SHARED_LOGINS = new Set(["codex", "gemini", "grok"]);
const PI_PROVIDER = /^[a-z0-9][a-z0-9-]{0,39}$/;
const WINDOW_MAX = 60;
const DETAIL_MAX = 600;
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
  if (kind === "login" && b.tool === "pi") {
    return { detail: typeof b.detail === "string" && PI_PROVIDER.test(b.detail) ? b.detail : null, tool: "pi" };
  }
  if (kind === "login" && typeof b.tool === "string" && SHARED_LOGINS.has(b.tool)) {
    return { detail: typeof b.detail === "string" && /^[1-9][0-9]{0,2}$/.test(b.detail) ? b.detail : null, tool: b.tool };
  }
  if (kind === "account_continued" || kind === "account_stuck") return { detail: null, tool: null };
  if (kind === "stuck_prompt") {
    const shot = typeof b.detail === "string" ? b.detail.replace(KEEP_NEWLINE_CONTROL, " ").trim() : "";
    const screen = typeof b.tool === "string" && STUCK_SCREENS.has(b.tool) ? b.tool : null;
    return { detail: shot ? [...shot].slice(0, DETAIL_MAX).join("") : null, tool: screen };
  }
  const raw = kind === "input" && typeof b.detail === "string" ? b.detail.replace(CONTROL, " ").trim() : "";
  const detail = raw ? [...raw].slice(0, DETAIL_MAX).join("") : null;
  const tool = kind === "permission" && typeof b.tool === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(b.tool) ? b.tool : null;
  return { detail, tool };
}
