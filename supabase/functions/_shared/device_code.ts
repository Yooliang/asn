import { type AuthUser, bearerToken, cleanDisplayName } from "./account.ts";
import { NODE_ID_RE, SIGN_PUB_RE, UUID_RE as UUID } from "./id_format.ts";
import { cleanEmail } from "./account_switch.ts";

export const DEVICE_CODE_ACTIONS = new Set(["device_code_start", "device_code_approve", "device_code_poll", "device_code_peek"]);
const WEB_PAGE_ACTIONS = new Set(["device_code_approve", "device_code_peek"]);

/** 官網核准頁（site/public/link）所在的來源：新網域 myasn.app（含 www）與舊網域並存，舊的不能刪（舊版印出的核准網址還在用）。只有這些來源、只有 approve／peek 動作可以跨來源呼叫；start、poll（會回金鑰）都不開給網頁 */
export const WEB_APPROVE_ORIGIN = "https://myasn.app";
export const WEB_APPROVE_ORIGINS = new Set([WEB_APPROVE_ORIGIN, "https://www.myasn.app", "https://asnmessenger.web.app"]);

export function approveCorsHeaders(origin: string | null, action: string | null): Record<string, string> | null {
  if (origin === null || !WEB_APPROVE_ORIGINS.has(origin) || action === null || !WEB_PAGE_ACTIONS.has(action)) return null;
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "600",
    "vary": "origin",
  };
}

export const USER_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const USER_CODE_RE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
export const EXPIRES_IN_SECONDS = 900;
export const CLOUD_EXPIRES_IN_SECONDS = 600;
export const BIND_EXPIRES_IN_SECONDS = 600;
export const POLL_INTERVAL_SECONDS = 5;

export const approvePageUrl = (): string => `${WEB_APPROVE_ORIGIN}/link/`;
export const approveUrl = (userCode: string): string => `${approvePageUrl()}?code=${userCode}`;

export interface DeviceCodeDeps {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  verifyJwt: (token: string) => Promise<AuthUser | null>;
  sha256Hex: (s: string) => Promise<string>;
  newCodes: () => { userCode: string; deviceCode: string };
  newSecrets: () => { key: string; bellTopic: string };
  ring?: (topic: string) => Promise<void>;
}

export interface DeviceCodeReply {
  status: number;
  body: Record<string, unknown>;
}

/** 使用者輸入的短碼正規化：不分大小寫，容忍空白與連字號；不合格式回 null */
export function normalizeUserCode(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const raw = v.toUpperCase().replace(/[\s-]+/g, "");
  if (raw.length !== 8) return null;
  const c = raw.slice(0, 4) + "-" + raw.slice(4);
  return USER_CODE_RE.test(c) ? c : null;
}

/** 產生短碼：32 字母表、拒絕取樣避免偏差 */
export function randomUserCode(): string {
  const out: string[] = [];
  while (out.length < 8) {
    const b = crypto.getRandomValues(new Uint8Array(16));
    for (const x of b) {
      if (x < 256 - (256 % USER_CODE_ALPHABET.length) && out.length < 8) out.push(USER_CODE_ALPHABET[x % USER_CODE_ALPHABET.length]);
    }
  }
  return out.slice(0, 4).join("") + "-" + out.slice(4).join("");
}

const ERR_STATUS: Record<string, number> = {
  invalid_code: 404,
  rate_limited: 429,
  id_taken: 409,
  bad_id_prefix: 403,
  too_many: 429,
  tenant_inactive: 403,
  bad_request: 400,
  slow_down: 429,
  invalid_device_code: 404,
  account_mismatch: 409,
};

export const userCodeHash = (sha256Hex: (s: string) => Promise<string>, code: string) => sha256Hex("dc-user:" + code);
const userHash = (deps: DeviceCodeDeps, code: string) => userCodeHash(deps.sha256Hex, code);
export const deviceCodeHash = (sha256Hex: (s: string) => Promise<string>, code: string) => sha256Hex("dc-device:" + code);
const deviceHash = (deps: DeviceCodeDeps, code: string) => deviceCodeHash(deps.sha256Hex, code);
const internal = (): DeviceCodeReply => ({ status: 500, body: { error: "internal" } });
const asObj = (b: unknown): Record<string, unknown> => (b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {});

export const BIND_VENDORS = ["claude", "codex", "grok", "muse"] as const;
export type CloudBind = { vendor: (typeof BIND_VENDORS)[number]; email: string };
export function parseBind(v: unknown): CloudBind | null | "bad" {
  if (v === undefined || v === null) return null;
  const b = asObj(v);
  const email = cleanEmail(b.email);
  if (typeof b.vendor !== "string" || !(BIND_VENDORS as readonly string[]).includes(b.vendor) || !email) return "bad";
  return { vendor: b.vendor as CloudBind["vendor"], email };
}
export function parseStartClient(body: unknown): { kind: "cloud" | null; name: string | null; claimed: CloudBind | null; signPub: string | null } | null {
  const b = asObj(body);
  const claimed = parseBind(b.account);
  if (claimed === "bad") return null;
  if (b.kind === undefined || b.kind === null) {
    if (claimed) return null;
    if (b.sign_pub === undefined || b.sign_pub === null) return { kind: null, name: null, claimed: null, signPub: null };
    return typeof b.sign_pub === "string" && SIGN_PUB_RE.test(b.sign_pub) ? { kind: null, name: null, claimed: null, signPub: b.sign_pub } : null;
  }
  if (b.kind !== "cloud") return null;
  if (b.name === undefined || b.name === null || (typeof b.name === "string" && b.name.trim() === "")) return { kind: "cloud", name: null, claimed, signPub: null };
  const name = cleanDisplayName(b.name);
  return name === null ? null : { kind: "cloud", name, claimed, signPub: null };
}

const bindOf = (d: Record<string, unknown>): CloudBind | null =>
  typeof d.bind_vendor === "string" && typeof d.bind_account === "string" ? { vendor: d.bind_vendor as CloudBind["vendor"], email: d.bind_account } : null;

export async function signedInUser(deps: Pick<DeviceCodeDeps, "verifyJwt">, authHeader: string | null): Promise<{ user: AuthUser } | { reply: DeviceCodeReply }> {
  const token = bearerToken(authHeader);
  if (!token) return { reply: { status: 401, body: { error: "unauthorized" } } };
  let user: AuthUser | null = null;
  try {
    user = await deps.verifyJwt(token);
  } catch (e) {
    console.error("verifyJwt", String(e));
    return { reply: internal() };
  }
  if (!user || !UUID.test(user.id)) return { reply: { status: 401, body: { error: "unauthorized" } } };
  return { user };
}

export async function handleDeviceCodeAction(
  deps: DeviceCodeDeps,
  action: string,
  req: { ip: string; authHeader: string | null; body: unknown },
): Promise<DeviceCodeReply> {
  if (action === "device_code_start") {
    const client = parseStartClient(req.body);
    if (!client) return { status: 400, body: { error: "bad_request" } };
    const ipHash = await deps.sha256Hex("ip:" + req.ip);
    for (let i = 0; i < 5; i++) {
      const { userCode, deviceCode } = deps.newCodes();
      const { data, error } = await deps.rpc("asn_device_code_start", {
        p_ip_hash: ipHash, p_device_hash: await deviceHash(deps, deviceCode), p_user_hash: await userHash(deps, userCode), p_interval: POLL_INTERVAL_SECONDS,
        ...(client.kind ? { p_kind: client.kind, p_label: client.name } : {}),
        ...(client.claimed ? { p_claim_vendor: client.claimed.vendor, p_claim_account: client.claimed.email } : {}),
        ...(client.signPub ? { p_sign_pub: client.signPub } : {}),
      });
      if (error) { console.error("device_code_start", error); return internal(); }
      const d = asObj(data);
      if (d.error === "collision") continue;
      if (typeof d.error === "string") return { status: ERR_STATUS[d.error] ?? 400, body: { error: d.error } };
      return {
        status: 200,
        body: {
          user_code: userCode, device_code: deviceCode, expires_in: client.kind ? CLOUD_EXPIRES_IN_SECONDS : EXPIRES_IN_SECONDS, interval: typeof d.interval === "number" ? d.interval : POLL_INTERVAL_SECONDS,
          ...(client.kind ? { verify_url: approveUrl(userCode) } : {}),
        },
      };
    }
    return internal();
  }

  if (action === "device_code_peek") {
    const who = await signedInUser(deps, req.authHeader);
    if ("reply" in who) return who.reply;
    const code = normalizeUserCode(asObj(req.body).user_code);
    if (!code) return { status: 400, body: { error: "bad_request" } };
    const { data, error } = await deps.rpc("asn_device_code_peek", { p_user: who.user.id, p_user_hash: await userHash(deps, code) });
    if (error) { console.error("device_code_peek", error); return internal(); }
    const d = asObj(data);
    if (typeof d.error === "string") return { status: ERR_STATUS[d.error] ?? 400, body: { error: d.error } };
    const claimed = typeof d.claim_vendor === "string" && typeof d.claim_account === "string"
      ? { vendor: d.claim_vendor as CloudBind["vendor"], email: d.claim_account } : null;
    return {
      status: 200,
      body: {
        kind: d.kind === "cloud" ? "cloud" : d.kind === "bind" ? "bind" : "host",
        name: typeof d.name === "string" ? d.name : null,
        age_s: typeof d.age_s === "number" ? d.age_s : null,
        ...(d.kind === "bind" ? { replaces_key: d.replaces_key === true } : {}),
        ...(claimed ? { claimed, account_state: d.account_state === "existing" ? "existing" : "new" } : {}),
      },
    };
  }

  if (action === "device_code_approve") {
    const who = await signedInUser(deps, req.authHeader);
    if ("reply" in who) return who.reply;
    const user = who.user;
    const b = asObj(req.body);
    const code = normalizeUserCode(b.user_code);
    const nameGiven = !(b.name === undefined || b.name === null || (typeof b.name === "string" && b.name.trim() === ""));
    const name = nameGiven ? cleanDisplayName(b.name) : null;
    const nodeId = b.node_id === undefined || b.node_id === null || b.node_id === "" ? null : b.node_id;
    const bind = parseBind(b.account);
    if (!code || bind === "bad" || (nameGiven && name === null) || (nodeId !== null && (typeof nodeId !== "string" || !NODE_ID_RE.test(nodeId)))) {
      return { status: 400, body: { error: "bad_request" } };
    }
    const { bellTopic } = deps.newSecrets();
    const { data, error } = await deps.rpc("asn_device_code_approve", {
      p_user: user.id, p_user_hash: await userHash(deps, code), p_node_id: nodeId, p_name: name, p_bell_topic: bellTopic,
      ...(bind ? { p_vendor: bind.vendor, p_account: bind.email } : {}),
      ...(b.bind === true ? { p_bind: true } : {}),
    });
    if (error) { console.error("device_code_approve", error); return internal(); }
    const d = asObj(data);
    if (typeof d.error === "string") {
      return { status: ERR_STATUS[d.error] ?? 400, body: d.error === "bad_id_prefix" ? { error: d.error, prefix: d.prefix ?? null } : { error: d.error } };
    }
    if (d.kind === "bind") {
      const topics = Array.isArray(d.bell_topics) ? d.bell_topics.filter((t: unknown): t is string => typeof t === "string") : [];
      if (deps.ring) await Promise.all(topics.map((t) => deps.ring!(t)));
      return { status: 200, body: { ok: true, id: d.id, name: d.name, kind: "bind", signed: true } };
    }
    const bound = bindOf(d);
    return { status: 200, body: { ok: true, id: d.id, name: d.name, kind: d.kind === "cloud" ? "cloud" : "host", ...(bound ? { account: bound } : {}) } };
  }

  if (action === "device_code_poll") {
    const b = asObj(req.body);
    if (typeof b.device_code !== "string" || b.device_code.length < 8 || b.device_code.length > 200) return { status: 400, body: { error: "bad_request" } };
    // 金鑰在這裡當場產生；只有「核准後第一次輪詢」會被資料庫採用，其餘情形直接丟掉
    const { key } = deps.newSecrets();
    const { data, error } = await deps.rpc("asn_device_code_poll", {
      p_device_hash: await deviceHash(deps, b.device_code), p_key_hash: await deps.sha256Hex(key),
    });
    if (error) { console.error("device_code_poll", error); return internal(); }
    const d = asObj(data);
    if (typeof d.error === "string") return { status: ERR_STATUS[d.error] ?? 400, body: { error: d.error } };
    if (d.status === "approved") {
      const bound = bindOf(d);
      return { status: 200, body: { status: "approved", id: d.id, key, bell_topic: d.bell_topic, owner_name: typeof d.owner_name === "string" ? d.owner_name : null, ...(bound ? { account: bound } : {}) } };
    }
    if (d.status === "expired") return { status: 410, body: { error: "expired" } };
    return { status: 200, body: { status: "pending", interval: POLL_INTERVAL_SECONDS } };
  }

  return { status: 404, body: { error: "not_found" } };
}
