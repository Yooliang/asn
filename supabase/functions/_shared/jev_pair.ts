// 後台動作 jev_pair（#2780 A）：把兩段函式原始碼丟給 Jev（選擇題判官），問「是不是在做同一件事」。開發用的小工具呼叫，不隨版發出。
// 五道防線：①預設關（JEV_PAIR_ENABLED）②只有白名單節點能呼叫（JEV_PAIR_NODES，空＝沒有人）③題目與選項寫死在這裡，呼叫端帶什麼都忽略
// ④次數上限（每節點每小時、全域每日；先計數再打 Jev）⑤記錄只有次數與 verdict／p，不含任何程式碼、名稱、檔名。
// Jev 沒設金鑰、逾時、出錯、格式不對一律回「判不出」（unsure、p 為 null），不吐原始錯誤。
// 金鑰與網址走環境變數（JEV_URL、JEV_KEY、JEV_MODEL，與 wake_rank.ts 同一組），絕不寫進程式、不進 log。
import { DEFAULT_JEV_URL, DEFAULT_MODEL } from "./wake_rank.ts";

type Getenv = (k: string) => string | undefined;
const realEnv: Getenv = (k) => {
  try { return Deno.env.get(k); } catch { return undefined; }
};
const numIn = (v: string | undefined, lo: number, hi: number, dflt: number): number => {
  const n = v === undefined || v.trim() === "" ? NaN : Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : dflt;
};

export const SOURCE_MAX = 4000;
export const LABEL_MAX = 200;
export const THRESHOLD = 0.95;
export const DEFAULT_HOURLY = 200;
export const DEFAULT_DAILY = 2000;
export const DEFAULT_PAIR_TIMEOUT_MS = 20000;

export const INSTRUCTIONS =
  "a 與 b 是同一個程式碼庫裡的兩段函式（source 是原始碼）。判斷它們是不是在做同一件事：同一條規則或同一種轉換寫了兩份，即使名字、排版、少量邊界值或門檻不同，也算 same。只是語法或結構類似、但處理的資料或規則不同，算 diff。只看這兩段程式碼就判斷不出來，選 unsure。";
export const CRITERIA = {
  same: "在做同一件事（同一條規則或轉換的兩份實作）",
  diff: "在做不同的事",
  unsure: "只看這兩段程式碼判斷不出來",
} as const;

export type PairConfig = {
  enabled: boolean;
  nodes: string[];
  hourly: number;
  daily: number;
  url: string;
  key: string;
  model: string;
  timeoutMs: number;
};

/** 設定：JEV_PAIR_ENABLED（1／true／on 才開，預設關）、JEV_PAIR_NODES（逗號分隔的節點代號；空＝沒有人能呼叫）、JEV_PAIR_HOURLY、JEV_PAIR_DAILY、JEV_PAIR_TIMEOUT_MS、JEV_URL、JEV_KEY、JEV_MODEL */
export function pairConfig(get: Getenv = realEnv): PairConfig {
  const on = (get("JEV_PAIR_ENABLED") ?? "").trim().toLowerCase();
  return {
    enabled: on === "1" || on === "true" || on === "on",
    nodes: (get("JEV_PAIR_NODES") ?? "").split(",").map((s) => s.trim()).filter((s) => s.length > 0),
    hourly: numIn(get("JEV_PAIR_HOURLY"), 1, 1_000_000, DEFAULT_HOURLY),
    daily: numIn(get("JEV_PAIR_DAILY"), 1, 10_000_000, DEFAULT_DAILY),
    url: (get("JEV_URL") ?? "").trim() || DEFAULT_JEV_URL,
    key: (get("JEV_KEY") ?? "").trim(),
    model: (get("JEV_MODEL") ?? "").trim() || DEFAULT_MODEL,
    timeoutMs: numIn(get("JEV_PAIR_TIMEOUT_MS"), 100, 120000, DEFAULT_PAIR_TIMEOUT_MS),
  };
}

type Side = { name: string; file: string; source: string };
const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function parseSide(v: unknown): Side | null {
  if (!isRec(v)) return null;
  const { name, file, source } = v;
  if (typeof name !== "string" || typeof file !== "string" || typeof source !== "string") return null;
  if (name.length > LABEL_MAX || file.length > LABEL_MAX || source.length > SOURCE_MAX) return null;
  if (source.trim() === "") return null;
  return { name, file, source }; // 只取這三個欄位；呼叫端多帶的任何東西都不會往下傳
}

export type Verdict = "same" | "diff" | "unsure";
export type PairDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  fetch?: typeof fetch;
  get?: Getenv;
};
export type PairResult = { status: number; body: Record<string, unknown> };

/** 伺服器寫死的題目：只吃兩段程式碼，其餘一律是常數 */
export function jevPairRequestBody(a: Side, b: Side, model: string) {
  return {
    model,
    state: { a, b },
    questions: { same_job: { type: "choice", instructions: INSTRUCTIONS, criteria: { ...CRITERIA } } },
  };
}

/** 回應轉結論：choice 為 same／diff 且該 choice 的機率 >= 0.95 才算，否則 unsure；格式不對回 null */
export function judge(body: unknown): { verdict: Verdict; p: number | null } | null {
  const a = isRec(body) && isRec(body.answers) ? body.answers.same_job : null;
  if (!isRec(a) || typeof a.choice !== "string" || !isRec(a.probabilities)) return null;
  if (a.choice !== "same" && a.choice !== "diff" && a.choice !== "unsure") return null;
  const raw = a.probabilities[a.choice];
  const p = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  if ((a.choice === "same" || a.choice === "diff") && p >= THRESHOLD) return { verdict: a.choice, p };
  return { verdict: "unsure", p };
}

async function askJev(cfg: PairConfig, a: Side, b: Side, f: typeof fetch): Promise<{ verdict: Verdict; p: number | null } | null> {
  const r = await f(cfg.url, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.key}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(jevPairRequestBody(a, b, cfg.model)),
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });
  if (!r.ok) { await r.body?.cancel().catch(() => {}); throw new Error(`http ${r.status}`); }
  return judge(await r.json());
}

const NOT_FOUND: PairResult = { status: 404, body: { error: "not_found" } };

/** 這個節點能不能用這個動作（開了、且在白名單）；沒開與不在白名單是同一個結果 */
export function pairAllowed(me: { id: string }, get?: Getenv): boolean {
  const cfg = pairConfig(get);
  return cfg.enabled && cfg.nodes.includes(me.id);
}

export async function handleJevPair(deps: PairDeps, me: { id: string }, body: unknown): Promise<PairResult> {
  const cfg = pairConfig(deps.get);
  // 沒開與不在白名單：同一個回應，外面分不出來
  if (!pairAllowed(me, deps.get)) return { status: NOT_FOUND.status, body: { ...NOT_FOUND.body } };

  const a = isRec(body) ? parseSide(body.a) : null;
  const b = isRec(body) ? parseSide(body.b) : null;
  if (!a || !b) return { status: 400, body: { error: "bad_request" } };

  const hit = await deps.rpc("asn_relay_jev_pair_hit", { p_node: me.id, p_hourly: cfg.hourly, p_daily: cfg.daily });
  if (hit.error) { console.error("jev_pair: hit failed"); return { status: 500, body: { error: "internal" } }; }
  if (hit.data === "node_hourly" || hit.data === "daily") {
    console.warn("jev_pair: rate_limited", String(hit.data));
    return { status: 429, body: { error: "rate_limited" } };
  }
  if (hit.data !== "ok") { console.error("jev_pair: bad hit result"); return { status: 500, body: { error: "internal" } }; }

  let out: { verdict: Verdict; p: number | null } = { verdict: "unsure", p: null };
  let why = "ok";
  if (!cfg.key) why = "no_key";
  else {
    try {
      const r = await askJev(cfg, a, b, deps.fetch ?? ((i, init) => fetch(i, init)));
      if (r) out = r; else why = "bad_format";
    } catch (e) {
      why = "error";
      console.warn("jev_pair: error", String((e as Error)?.name ?? "error")); // 只記錯誤種類，不印訊息（可能含網址或內容）
    }
  }
  console.log("jev_pair", JSON.stringify({ verdict: out.verdict, p: out.p === null ? null : Math.round(out.p * 100) / 100, why }));
  try {
    await deps.rpc("asn_relay_jev_pair_note", { p_node: me.id, p_verdict: out.verdict });
  } catch { console.warn("jev_pair: note failed"); }
  return { status: 200, body: { verdict: out.verdict, p: out.p, model: cfg.model } };
}
