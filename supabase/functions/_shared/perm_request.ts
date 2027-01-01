import { NOT_ONE_LINE } from "./groups.ts";
import { optionalPartnerId } from "./partners.ts";
import { fail, HASH_RE, type Json, type Reply, UUID_RE } from "./term_request.ts";
import { rpcCall } from "./rpc_call.ts";
import { withSecondsLeft } from "./seconds_left.ts";
import { CIPHER_MAX, CIPHER_MIN, CIPHER_RE, LINK_MAX, LINK_RE, PUB_RE } from "./secret_remote.ts";

export type PermReqDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json | null; error: unknown }>;
  ring: (topic: string, payload?: Record<string, unknown>) => Promise<void>;
  /** 建立成功（新增了一筆）後呼叫，參數是請求編號；用來推播「需要你確認」。沒給就不推 */
  onCreated?: (id: string) => void;
};

export const TEXT_MAX = 16000;
const WINDOW_MAX = 64;
const LABEL_MAX = 200;
const OPTIONS_MAX = 9;
const DETAIL_MAX = 200;
const NOT_DONE: Reply = { status: 404, body: { error: "not_found" } };

/** 權限框的危險代碼（#1445）：要和電腦端 perm_risk::CODES、migration 20261114100000 的白名單一致 */
export const RISK_CODES = ["delete_recursive", "git_destructive", "disk_system", "remote_exec", "secret_path", "privilege", "db_destructive", "outside_cwd"];
const RISK_MAX = 8;
const KINDS = ["allow_once", "allow_always", "deny", "other"];
const FULL_LEN_MAX = 10_000_000;

export type FullOption = { n: number; label: string; kind: string };
export type Risk = { codes: string[]; uncertain: boolean };
export type PermCreate = {
  /** 有帶 partner_id 時可以是 null：資料庫用那位夥伴目前的名字 */
  window_name: string | null; prompt_text: string; complete: boolean; options: { n: number; label: string }[]; hash: string;
  /** #1445：權限框的完整原始選項；沒有就是舊格式（其他框、舊電腦） */
  options_full: FullOption[] | null; risk: Risk | null; full_len: number | null;
  /** 夥伴編號（選填；沒帶就沒有這個鍵） */
  partner_id?: string;
  launch_id?: string;
  ask_kind?: AskKind;
  login_url?: string;
  req_pub?: string;
};

export const ASK_KINDS = ["window", "login", "login_code"] as const;
export type AskKind = typeof ASK_KINDS[number];
const LOGIN_PATH_RE = /^https:\/\/[^/?#]+(\/oauth\/authorize|\/cai\/oauth\/authorize)([?#]|$)/;
export const loginUrlOk = (u: unknown): u is string => typeof u === "string" && u.length >= 12 && u.length <= LINK_MAX && LINK_RE.test(u) && LOGIN_PATH_RE.test(u);

export function parseRisk(r: Json | null | undefined): Risk {
  if (!r || typeof r !== "object" || Array.isArray(r)) return { codes: [], uncertain: true };
  let uncertain = r.uncertain === true;
  const codes: string[] = [];
  if (Array.isArray(r.codes)) {
    for (const c of r.codes) {
      if (typeof c === "string" && RISK_CODES.includes(c)) { if (!codes.includes(c) && codes.length < RISK_MAX) codes.push(c); }
      else uncertain = true;
    }
  } else if (r.codes !== undefined) uncertain = true;
  return { codes, uncertain };
}

/** 電腦建立請求的參數檢查：只留認得的欄位，多餘的一律丟掉 */
export function parseCreate(b: Json): PermCreate | null {
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const { window_name: name, prompt_text: text, complete, options, hash } = b;
  const partner = optionalPartnerId(b.partner_id);
  if (partner === false) return null;
  const askKind = b.ask_kind === undefined || b.ask_kind === null ? null : ASK_KINDS.find(k => k === b.ask_kind) ?? false;
  if (askKind === false) return null;
  const isCode = askKind === "login_code";
  if (isCode ? !loginUrlOk(b.login_url) || typeof b.req_pub !== "string" || !PUB_RE.test(b.req_pub) : (b.login_url != null || b.req_pub != null)) return null;
  const launchId = typeof b.launch_id === "string" && UUID_RE.test(b.launch_id) ? b.launch_id.toLowerCase() : null;
  const nameOk = typeof name === "string" && name.length >= 1 && name.length <= WINDOW_MAX;
  if (!nameOk && !partner) return null;
  if (typeof text !== "string" || text.trim().length === 0 || text.length > TEXT_MAX) return null;
  if (typeof complete !== "boolean") return null;
  if (typeof hash !== "string" || !HASH_RE.test(hash)) return null;
  if (!Array.isArray(options) || options.length > OPTIONS_MAX) return null;
  const opts: { n: number; label: string }[] = [];
  for (const o of options) {
    if (!o || typeof o !== "object" || !Number.isInteger(o.n) || o.n < 1 || o.n > 9 || typeof o.label !== "string" || o.label.trim().length === 0) return null;
    opts.push({ n: o.n, label: o.label.slice(0, LABEL_MAX) });
  }
  let full: FullOption[] | null = null, risk: Risk | null = null, fullLen: number | null = null;
  if (b.options_full !== undefined && b.options_full !== null) {
    const of = b.options_full;
    if (!Array.isArray(of) || of.length === 0 || of.length > OPTIONS_MAX) return null;
    full = [];
    for (const o of of) {
      if (!o || typeof o !== "object" || !Number.isInteger(o.n) || o.n < 1 || o.n > 9 || typeof o.label !== "string" || o.label.trim().length === 0) return null;
      if (full.some(x => x.n === o.n)) return null;
      // 不認得的種類當「不再詢問」（要按住）：以後電腦端新增放行類的種類，舊後台也不會把它變成點一下就放行（調查員二審）
      full.push({ n: o.n, label: o.label.slice(0, LABEL_MAX), kind: KINDS.includes(o.kind) ? o.kind : "allow_always" });
    }
    // 舊手機用的選項，編號要是完整選項的子集（兩份都是畫面上的數字鍵）
    if (opts.some(o => !full!.some(x => x.n === o.n))) return null;
    risk = parseRisk(b.risk);
    if (b.full_len !== undefined && b.full_len !== null) {
      if (!Number.isInteger(b.full_len) || b.full_len < 0 || b.full_len > FULL_LEN_MAX) return null;
      fullLen = b.full_len;
    }
  }
  return { window_name: nameOk ? name : null, prompt_text: text, complete, options: opts, hash, options_full: full, risk, full_len: fullLen, ...(partner ? { partner_id: partner } : {}), ...(launchId ? { launch_id: launchId } : {}), ...(askKind ? { ask_kind: askKind } : {}), ...(isCode ? { login_url: b.login_url, req_pub: b.req_pub } : {}) };
}

type Marks = { typed: { n: number; label: string }[]; tells: number[] };

export function parseMarks(b: Json): Marks | null {
  const list = <T>(v: unknown): T[] => Array.isArray(v) ? v.slice(0, OPTIONS_MAX) : [];
  const isN = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= OPTIONS_MAX + 1;
  const typed = list<Json>(b?.options_typed).filter((o) => isN(o?.n) && typeof o.label === "string" && o.label.trim().length > 0).map((o) => ({ n: o.n, label: o.label.replace(/\p{Cc}/gu, " ").slice(0, LABEL_MAX) }));
  const tells = list<unknown>(b?.tells_after).filter(isN);
  return typed.length || tells.length ? { typed, tells } : null;
}

const PLAIN_MAX = 200;
const OPTION_PLAIN_MAX = 80;
const plainOf = (v: unknown, max: number): string | null => typeof v === "string" && v.trim().length > 0 && v.length <= max && !NOT_ONE_LINE.test(v) ? v : null;

export function parseReading(v: Json): { plain: string; options: { n: number; plain: string }[] } | null {
  const plain = plainOf(v?.plain, PLAIN_MAX);
  if (plain === null || !Array.isArray(v.options) || v.options.length > OPTIONS_MAX) return null;
  const options: { n: number; plain: string }[] = [];
  for (const o of v.options) {
    const each = plainOf(o?.plain, OPTION_PLAIN_MAX);
    if (each === null || !Number.isInteger(o.n) || o.n < 1 || o.n > 9 || options.some(x => x.n === o.n)) return null;
    options.push({ n: o.n, plain: each });
  }
  return { plain, options };
}

const call = rpcCall(fail, true);
const callQuiet = rpcCall(fail, true, true);
const isReply = (x: { data: Json } | Reply): x is Reply => "status" in x;

export async function handlePermReqAction(deps: PermReqDeps, me: { id: string }, action: string, params: Json, signedUser: string | null): Promise<Reply> {
  if (action === "perm_req_create") {
    const c = parseCreate(params);
    if (!c) return fail("bad_request");
    const r = await (c.login_url ? callQuiet : call)(deps, "asn_relay_perm_req_create", {
      p_node: me.id, p_window_name: c.window_name, p_prompt_text: c.prompt_text, p_complete: c.complete, p_options: c.options, p_hash: c.hash,
      p_options_full: c.options_full, p_risk: c.risk, p_full_len: c.full_len,
      ...(c.partner_id ? { p_partner_id: c.partner_id } : {}),
      ...(c.launch_id ? { p_launch_id: c.launch_id } : {}),
      ...(c.ask_kind ? { p_ask_kind: c.ask_kind } : {}),
      ...(c.login_url ? { p_login_url: c.login_url, p_req_pub: c.req_pub } : {}),
    });
    if (isReply(r)) return r;
    const marks = parseMarks(params);
    if (marks && typeof r.data.id === "string") await callQuiet(deps, "asn_relay_perm_req_marks", { p_node: me.id, p_id: r.data.id, p_hash: c.hash, p_marks: marks });
    const topics = Array.isArray(r.data.bell_topics) ? r.data.bell_topics.filter((t: unknown) => typeof t === "string") : [];
    await Promise.all(topics.map((t: string) => deps.ring(t)));
    const quiet = params?.quiet === true;
    if (typeof r.data.id === "string" && r.data.gated !== true && !quiet) deps.onCreated?.(r.data.id);
    return { status: 200, body: { id: r.data.id, expires_at: r.data.expires_at, ...(quiet ? { quiet: true } : {}) } };
  }
  if (action === "perm_req_take") {
    const r = await callQuiet(deps, "asn_relay_perm_req_take", { p_node: me.id, ...(params?.again === true ? { p_again: true } : {}) }, { p_node: me.id });
    return isReply(r) ? r : { status: 200, body: { requests: r.data.requests ?? [], closed: r.data.closed ?? [] } };
  }
  if (action === "perm_req_result") {
    const { id, status, detail } = params ?? {};
    if (typeof id !== "string" || !UUID_RE.test(id) || !["done", "failed", "cancelled"].includes(status)) return fail("bad_request");
    const r = await call(deps, "asn_relay_perm_req_result", { p_node: me.id, p_id: id, p_status: status, p_detail: typeof detail === "string" ? detail.slice(0, DETAIL_MAX) : null });
    return isReply(r) ? r : { status: 200, body: { ok: true } };
  }
  if (action === "perm_req_reading") {
    const { id, hash } = params ?? {};
    const reading = parseReading(params?.reading);
    if (typeof id !== "string" || !UUID_RE.test(id) || typeof hash !== "string" || !HASH_RE.test(hash) || !reading) return fail("bad_request");
    const r = await callQuiet(deps, "asn_relay_perm_req_reading", { p_node: me.id, p_id: id, p_hash: hash, p_reading: reading });
    return isReply(r) ? r : { status: 200, body: { ok: true } };
  }
  if (action === "perm_req_list") {
    if (!signedUser) return fail("forbidden");
    const r = await call(deps, "asn_relay_perm_req_list", { p_actor: me.id, p_signed_user: signedUser });
    return isReply(r) ? r : { status: 200, body: { requests: withSecondsLeft(r.data.requests), recent: r.data.recent ?? [] } };
  }
  if (action === "perm_req_decide") {
    if (!signedUser) return fail("forbidden");
    const { id, choice_n, hash } = params ?? {};
    if (typeof id !== "string" || !UUID_RE.test(id) || typeof hash !== "string" || !HASH_RE.test(hash) || !Number.isInteger(choice_n) || choice_n < 1 || choice_n > 9) return fail("bad_request");
    const r = await call(deps, "asn_relay_perm_req_decide", { p_actor: me.id, p_signed_user: signedUser, p_id: id, p_choice_n: choice_n, p_hash: hash });
    if (isReply(r)) return r;
    // 敲「擁有這個權限框的那台電腦」的門鈴（payload 只有 kind，絕不帶 node：舊客戶端看到 kind＋node 會當成回報門鈴而不叫醒）。
    // bell_topic 是門鈴頻道秘密：只在這裡用，不放進回給手機的內容。舊資料庫沒回這個鍵就不敲。ring 自己吞錯，不影響決定結果
    if (typeof r.data.bell_topic === "string") await deps.ring(r.data.bell_topic, { kind: "perm_req" });
    return { status: 200, body: { ok: true, status: r.data.status } };
  }
  if (action === "perm_req_reply") {
    if (!signedUser) return fail("forbidden");
    const { id, hash, cipher } = params ?? {};
    if (typeof id !== "string" || !UUID_RE.test(id) || typeof hash !== "string" || !HASH_RE.test(hash)) return fail("bad_request");
    if (typeof cipher !== "string" || cipher.length < CIPHER_MIN || cipher.length > CIPHER_MAX || !CIPHER_RE.test(cipher)) return fail("bad_cipher");
    const r = await callQuiet(deps, "asn_relay_perm_req_reply", { p_actor: me.id, p_signed_user: signedUser, p_id: id, p_hash: hash, p_cipher: cipher });
    if (isReply(r)) return r;
    if (typeof r.data.bell_topic === "string") await deps.ring(r.data.bell_topic, { kind: "perm_req" });
    return { status: 200, body: { ok: true, status: r.data.status } };
  }
  return NOT_DONE;
}

export const PERM_REQ_ACTIONS = new Set(["perm_req_create", "perm_req_take", "perm_req_result", "perm_req_reading", "perm_req_list", "perm_req_decide", "perm_req_reply"]);
export const PERM_REQ_SIGNED_ACTIONS = new Set(["perm_req_list", "perm_req_decide", "perm_req_reply"]);
