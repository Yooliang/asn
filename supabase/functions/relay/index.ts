import { createClient } from "jsr:@supabase/supabase-js@2";
import { handlePairAction, isPairCall, SYNC_BELL } from "../_shared/pairs.ts";
import { handleNodeRead, isNodeRead } from "../_shared/node_read.ts";
import { withDeadlockRetry } from "../_shared/deadlock_retry.ts";
import { withStorableArgs } from "../_shared/storable_args.ts";
import { findRoomPost, handleNodeRoomAction, type RoomDeps, syncNodeAuto } from "../_shared/rooms.ts";
import { linePushAfterPost, linePushDeps, lineQuotaWake } from "../_shared/line_push.ts";
import { rankFromEnv } from "../_shared/wake_rank.ts";
import { GROUP_ACTIONS, handleGroupAction, inviteCaps, liffInviteBase, myCardDefaults, signedRpc } from "../_shared/groups.ts";
import { handleAgentInbox } from "../_shared/agent_inbox.ts";
import { readNodeInbox } from "../_shared/inbox_exclude.ts";
import { RESUME_ACTION } from "../_shared/resume.ts";
import { handleResumeMarks } from "../_shared/resume_marks.ts";
import { readMembers } from "../_shared/member_list.ts";
import { handleLiffLogin, type LiffDeps, liffOrigins } from "../_shared/liff_login.ts";
import { handleLiffInvitePreview, LIFF_PREVIEW_ACTION } from "../_shared/liff_invite_preview.ts";
import { ACCOUNT_ACTIONS, type AccountDeps, cleanDisplayName, type DropLink, handleAccountAction } from "../_shared/account.ts";
import { expectsReplyArgs } from "../_shared/expects_reply.ts";
import { parseSelfName } from "../_shared/node_name.ts";
import { dmRoomsFlag, handleWebPresence, liveSecondsOf, parseAsnPresence, pollUpdate, writePresence } from "../_shared/asn_presence.ts";
import { handleJevPair, pairAllowed } from "../_shared/jev_pair.ts";
import { handlePartnerClaim, handlePartnerList, handlePartnerSucceed, handlePartnerSync } from "../_shared/partners.ts";
import { handleDeviceRename } from "../_shared/device_rename.ts";
import { withListQuota } from "../_shared/list_quota.ts";
import { clientIp } from "../_shared/client_ip.ts";
import { handleDeviceReplace, handleDeviceReplaceCandidates, handleDeviceReplaceDismiss } from "../_shared/device_replace.ts";
import { findSentByClientId, parseClientId, placeOf, sendWithClientId } from "../_shared/send_client_id.ts";
import { withMailTips, withRoomTips } from "../_shared/mail_tips.ts";
import { recipientQuota, withRecipientQuota } from "../_shared/recipient_quota.ts";
import { countOldSend } from "../_shared/old_send_count.ts";
import { bellTopicsOf, handleChatHistory, personArgs, voiceArgs } from "../_shared/account_me.ts";
import { normalizeRosterAgents, planRosterGroupSync, rosterDropped } from "../_shared/roster.ts";
import { askRosterRing, reportPresenceReady, ringRosterOf } from "../_shared/roster_bell.ts";
import { parseWindowRename } from "../_shared/window_rename.ts";
import { sanitizeClaudeMod } from "../_shared/claude_mod.ts";
import { withoutHeldText } from "../_shared/held_rows.ts";
import { sanitizeInboxHold, sanitizeInboxHoldExtra, sanitizeInboxHoldKind } from "../_shared/inbox_hold.ts";
import { refusedKey } from "../_shared/key_state.ts";
import { parseMailUndoneNotice } from "../_shared/mail_undone_notice.ts";
import { parseMisrouteNotice } from "../_shared/misroute_notice.ts";
import { handleBridgeNotice } from "../_shared/bridge_notice.ts";
import { handleChatNote } from "../_shared/chat_note.ts";
import { handleSystemAlert } from "../_shared/system_alert.ts";
import { parseWaitingNotice } from "../_shared/waiting_notice.ts";
import { handleAccountFlags } from "../_shared/account_flags.ts";
import { handleMuxResumeNotice, parseCompactNotice, parseMuxDownNotice } from "../_shared/mux_down_notice.ts";
import { parseNodeMismatchNotice } from "../_shared/node_mismatch_notice.ts";
import { sanitizeNodePlatform } from "../_shared/node_platform.ts";
import { sanitizeRemoteFlags } from "../_shared/remote_flags.ts";
import { applyLegacyEnv } from "../_shared/legacy_env.ts";
import { checkAvatar } from "../_shared/avatar.ts";
import { PARTNER_ID_RE, parseSetPartnerAvatar, setReply } from "../_shared/partner_avatar.ts";
import * as signal from "../_shared/signal.ts";
import { b64uBytes, sha256Hex } from "../_shared/signal.ts";
import { json } from "../_shared/http_json.ts";
import { whoamiBody } from "../_shared/whoami.ts";
import { webLinkCaps } from "../_shared/link_token.ts";
import { NODE_ID_RE as ID_RE, UUID_RE as UUID } from "../_shared/id_format.ts";
import { roomPostAgent, touchActive } from "../_shared/last_active.ts";
import { noteReply, parsePartnerNote } from "../_shared/partner_note.ts";
import { parsePartnerStatus, parseStatusNudge } from "../_shared/partner_status.ts";
import { applyLauncher, handleNodeLaunchAction, LAUNCH_ACTIONS } from "../_shared/launch.ts";
import { DOING_ACTIONS, handleDoingAction } from "../_shared/partner_doing.ts";
import { handleNodePartnerOpAction, PARTNER_OP_ACTIONS } from "../_shared/partner_ops.ts";
import { ACCT_ACTIONS, handleAcctAction, requireSignedFlag } from "../_shared/account_switch.ts";
import { handleQuotaRead, handleQuotaShare, QUOTA_READ_ACTION, QUOTA_SHARE_ACTIONS } from "../_shared/quota_read.ts";
import { handleTermReqAction, TERM_REQ_ACTIONS, TERM_REQ_SIGNED_ACTIONS } from "../_shared/term_request.ts";
import { handlePermReqAction, PERM_REQ_ACTIONS, PERM_REQ_SIGNED_ACTIONS } from "../_shared/perm_request.ts";
import { handleScreenReadAction, SCREEN_READ_ACTIONS } from "../_shared/screen_read.ts";
import { FP_SHOW_ACTIONS, FP_SHOW_SIGNED_ACTIONS, handleFpShowAction } from "../_shared/fp_show.ts";
import { handleReport, handleReportGet } from "../_shared/report.ts";
import { DEVICE_PAIR_ACTIONS, DEVICE_PAIR_SIGNABLE_ACTIONS, handleDevicePairAction } from "../_shared/device_pair.ts";
import { deviceKeyTrusted } from "../_shared/device_trust.ts";
import { handleTermViewAction, knockViewTargets, TERM_VIEW_ACTIONS, TERM_VIEW_SIGNED_ACTIONS } from "../_shared/term_view_ctl.ts";
import { handlePushAction, notifyPairPush, notifyPush, PUSH_ACTIONS } from "../_shared/push_ctl.ts";
import { pushNoticeIfDue } from "../_shared/notice_push.ts";
import { handleNodeRotate, NODE_ROTATE_ACTION } from "../_shared/node_rotate.ts";
import { storableText } from "../_shared/storable_text.ts";
import { hasControl } from "../_shared/control_chars.ts";
import { badSenderName } from "../_shared/reserved_sender.ts";
import { createFcm } from "../_shared/push_fcm.ts";
import { handleSecretAction, SECRET_ACTIONS } from "../_shared/secret_remote.ts";
import { handleUsageAction, USAGE_ACTIONS } from "../_shared/usage.ts";
import { handleSiteAction, handleSiteRecordWrite, SITE_ACTIONS } from "../_shared/site_write.ts";
import {
  ACTIONS as ATTACH_ACTIONS, bindRoomAttachments, handleAttachAction, parseAttachmentIds, prepareAttachments, reconcileAttachments, sendReply, type StorageDeps, withAttachments,
  withRoomAttachments,
} from "../_shared/attachments.ts";
import { createSweepTick } from "../_shared/attachments_sweep_tick.ts";
import { SIGN_HEADER, signedArgs, sigStateOf, signedUserId, signedUserState } from "../_shared/owner_sign.ts";
import { ENTRY_HOST_HEADER, signedUrlForEntry } from "../_shared/attachment_url.ts";
import { recordRoleOnly } from "../_shared/auth_observe.ts";
import { requestReadSync } from "../_shared/read_sync.ts";
import { DEVICE_CODE_ACTIONS, handleDeviceCodeAction, randomUserCode } from "../_shared/device_code.ts";
import { CLOUD_CHANNEL_ACCOUNT_ACTIONS, handleCloudChannelAccountAction, handleCloudChannelsReport } from "../_shared/cloud_channels.ts";
import { handleTts, TtsLimiter, ttsVoicesResponse } from "../_shared/tts.ts";
import { type LinkInternalDeps, linkInternalEnabled, revokeLink, revokeLinks } from "../_shared/link_internal.ts";
import { type LinkCaller, linkCallerRejected, serveRelay } from "../_shared/link_uplink.ts";
import { handleLinkGone, LINK_GONE_ACTION } from "../_shared/link_gone.ts";
import { askNode, linkBellOnly, linkCommandOf, linkPushWanted, type LinkNews, type LinkRef, newsReaches, type NewsTo, pushCommand, pushDownlink, pushMailBell, pushNews, pushPrefsAgain, ROSTER_NEWS } from "../_shared/link_push.ts";
import { handleLinkToken, LINK_PER_HOUR, LINK_PER_MINUTE, linkDisabledResponse, linkEnabled } from "../_shared/link_token.ts";
import { handlePresenceToken, PRESENCE_PER_HOUR, PRESENCE_PER_MINUTE, presenceDisabledResponse, presenceEnabled } from "../_shared/presence_token.ts";
import { webPinOn } from "../_shared/web_pin.ts";
import { announceWebLogin, DEVICE_WEB_ACTIONS, gateWebRequest, handleDeviceWebAction, handleWebAction, memoVerify, registerWebLogin, sessionIdOfToken, WEB_FORBIDDEN, WEB_HEADER, webCredentialCheck, webCredentialTokens, webOrigins, webPreflight, webRequestInfo, webWriteBlocked, type WebDeps, withWebCors } from "../_shared/web_session.ts";

const ttsLimiter = new TtsLimiter();
const presenceLimiter = new TtsLimiter(PRESENCE_PER_MINUTE, PRESENCE_PER_HOUR);
const linkLimiter = new TtsLimiter(LINK_PER_MINUTE, LINK_PER_HOUR);

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = withStorableArgs(withDeadlockRetry(createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })));

const fcm = createFcm({ get: (k) => Deno.env.get(k) });

const MAIL_BELL = { kind: "mail" };
const ROSTER_BELL = { kind: "roster" };
const rosterBellDeps = () => ({ rpc: async (fn: string, args: Record<string, unknown>) => await db.rpc(fn, args), ring: (t: string) => ring(t, ROSTER_BELL), sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), background: signal.background });
const tellOthers = (to: NewsTo, news: LinkNews) => {
  if (linkInternalEnabled(linkDeps.env)) signal.background(pushNews({ rpc, link: linkDeps }, to, news));
};
const tellPrefsAgain = (user: string) => {
  if (linkInternalEnabled(linkDeps.env)) signal.background(pushPrefsAgain({ rpc, link: linkDeps }, user));
};
async function ring(topic: string, payload: Record<string, unknown> = {}, ref?: LinkRef) {
  try {
    const r = await fetch(`${SUPABASE_URL}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ topic, event: "bell", payload, private: false }] }),
    });
    if (!r.ok) console.error("bell failed", r.status, await r.text());
  } catch (e) {
    console.error("bell error", String(e));
  }
  signal.background(signal.putBell(topic));
  if (linkInternalEnabled(linkDeps.env) && linkPushWanted(payload, ref)) signal.background(pushDownlink({ room: roomDeps(), link: linkDeps }, topic, ref));
  const cmd = linkCommandOf(payload, ref);
  if (cmd && linkInternalEnabled(linkDeps.env)) signal.background(pushCommand({ rpc, link: linkDeps }, topic, cmd));
  if (linkInternalEnabled(linkDeps.env) && linkBellOnly(payload, ref)) signal.background(pushMailBell({ rpc, link: linkDeps }, topic));
  if (payload.kind === ROSTER_BELL.kind) tellOthers({ topics: [topic] }, ROSTER_NEWS);
}

// deno-lint-ignore no-explicit-any
async function applyWindowRename(node: string, from: string, to: string): Promise<any | null> {
  try {
    const { data, error } = await db.rpc("asn_relay_window_rename", { p_node: node, p_from: from, p_to: to });
    if (error) { console.error("window_rename failed", node, error.message ?? error); return null; }
    if (data?.conflicts > 0) console.warn("window_rename conflict", node, from, "->", to, "conflicts", data.conflicts);
    return data ?? {};
  } catch (e) {
    console.error("window_rename error", node, String(e));
    return null;
  }
}

const wakeRank = rankFromEnv();
const LINE_PUSH = linePushDeps((k) => Deno.env.get(k), async (fn, args) => await db.rpc(fn, args), undefined, lineQuotaWake((t) => ring(t), (node) => {
  pushNotice(node);
}));
const afterPost = LINE_PUSH ? (room: string, seq: number | null) => signal.background(linePushAfterPost(LINE_PUSH, room, seq)) : undefined;
const roomDeps = (): RoomDeps => ({
  afterPost,
  rank: wakeRank,
  rpc: async (fn, args) => await db.rpc(fn, args),
  ring,
  rosterHas: async (node, agent) => {
    const { data, error } = await db.rpc("asn_relay_roster_has", { p_node: node, p_name: agent });
    if (error) { console.error("asn_relay_roster_has failed"); return null; }
    return data === true;
  },
});

const ATTACH_BUCKET = "attachments";
const storageFor = (entryHost: string | null): StorageDeps => ({
  signUpload: async (path) => {
    const { data, error } = await db.storage.from(ATTACH_BUCKET).createSignedUploadUrl(path);
    if (error || !data?.signedUrl) { console.error("signUpload", error); return null; }
    return signedUrlForEntry(data.signedUrl, entryHost, SUPABASE_URL);
  },
  info: async (path) => {
    const { data, error } = await db.storage.from(ATTACH_BUCKET).info(path);
    if (error || !data) return null;
    return { size: Number(data.size), mime: String(data.contentType ?? "") };
  },
  signDownload: async (path, seconds, filename) => {
    const { data, error } = await db.storage.from(ATTACH_BUCKET).createSignedUrl(path, seconds, { download: filename });
    if (error || !data?.signedUrl) { console.error("signDownload", error); return null; }
    return signedUrlForEntry(data.signedUrl, entryHost, SUPABASE_URL);
  },
  remove: async (paths) => {
    const { error } = await db.storage.from(ATTACH_BUCKET).remove(paths);
    if (error) console.error("storage remove", error);
    return !error;
  },
  read: async (path) => {
    const { data, error } = await db.storage.from(ATTACH_BUCKET).download(path);
    if (error || !data) { console.error("storage read", error); return null; }
    return new Uint8Array(await data.arrayBuffer());
  },
  write: async (path, bytes) => {
    const { error } = await db.storage.from(ATTACH_BUCKET).upload(path, bytes, { upsert: true, contentType: "image/webp" });
    if (error) console.error("storage write", error);
    return !error;
  },
});
const rpc = async (fn: string, args: Record<string, unknown>) => await db.rpc(fn, args);
const sweepTick = createSweepTick({ rpc, storage: storageFor(null) }, { now: Date.now, background: signal.background });
const pushNotice = (nodeId: string, kind: "waiting" | "owner_mail" = "waiting", messageId: string | null = null) =>
  signal.background(pushNoticeIfDue({ rpc, fcm }, nodeId, kind, messageId));

const b64u = (n: number) => b64uBytes(crypto.getRandomValues(new Uint8Array(n)));
const optStr = (v: unknown, n: number) => (typeof v === "string" && v ? v.slice(0, n) : null);

const WEB_ORIGINS = webOrigins((k) => Deno.env.get(k));
const LIFF_ORIGINS = liffOrigins((k) => Deno.env.get(k));
const LIFF_INVITE_BASE = liffInviteBase((k) => Deno.env.get(k));
const WEB_PIN = webPinOn((k) => Deno.env.get(k));
const GATE_ORIGINS = [...WEB_ORIGINS, ...LIFF_ORIGINS];

const linkDeps: LinkInternalDeps = { env: (k) => Deno.env.get(k), fetch: (url, init) => fetch(url, init), now: Date.now };
const dropWebLink = (tenant: string | null, d: DropLink) => d.nodes ? revokeLinks(linkDeps, tenant, d.nodes) : revokeLink(linkDeps, tenant, d.node);
async function dropNodeLink(node: string): Promise<void> {
  if (!linkInternalEnabled(linkDeps.env)) return;
  const { data, error } = await db.rpc("asn_relay_node_tenant", { p_node: node });
  if (error) return console.warn("link_internal revoke no_tenant");
  await revokeLink(linkDeps, typeof data === "string" ? data : null, node);
}

const accountDeps: AccountDeps = {
  verifyJwt: memoVerify(async (token) => {
    const { data, error } = await db.auth.getUser(token);
    const u = data?.user;
    if (error || !u || u.is_anonymous) return null;
    const meta = (u.user_metadata ?? {}) as Record<string, unknown>;
    return { id: u.id, email: u.email ?? null, name: cleanDisplayName(meta.full_name ?? meta.name ?? meta.user_name), sessionId: sessionIdOfToken(token, u.id) };
  }),
  rpc: async (fn, args) => await db.rpc(fn, args),
  sha256Hex,
  newSecrets: () => ({ key: b64u(32), bellTopic: "relay-bell-" + b64u(18) }),
  tells: (user) => newsReaches({ rpc: accountDeps.rpc, link: linkDeps }, user),
};

const webDeps: WebDeps = {
  verifyJwt: accountDeps.verifyJwt,
  rpc: accountDeps.rpc,
  sha256Hex,
  origins: GATE_ORIGINS,
  dropLinks: (tenant, nodes) => revokeLinks(linkDeps, tenant, nodes),
  knockViews: (topics) => knockViewTargets(ring, topics),
};

const liffDeps: LiffDeps = {
  env: (k) => Deno.env.get(k),
  rpc: async (fn, args) => await db.rpc(fn, args),
  fetch: async (url, init) => await fetch(url, init),
  sha256Hex,
  randomHex: (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join(""),
  now: Date.now,
  auth: {
    createUser: async ({ email, name }) => {
      const { data, error } = await db.auth.admin.createUser({ email, email_confirm: true, user_metadata: name ? { full_name: name } : {} });
      if (error) console.error("liff_login createUser", authErrorCode(error));
      return error || !data?.user ? null : data.user.id;
    },
    deleteUser: async (id) => {
      const { error } = await db.auth.admin.deleteUser(id);
      if (error) {
        console.error("liff_login deleteUser", authErrorCode(error));
        throw new Error("deleteUser");
      }
    },
    generateTokenHash: async (email) => {
      const { data, error } = await db.auth.admin.generateLink({ type: "magiclink", email });
      if (error) console.error("liff_login generateLink", authErrorCode(error));
      return error || !data?.properties?.hashed_token ? null : data.properties.hashed_token;
    },
    exchange: async (tokenHash) => {
      const serviceClient = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
      const { data, error } = await serviceClient.auth.verifyOtp({ type: "magiclink", token_hash: tokenHash });
      if (error) console.error("liff_login verifyOtp", authErrorCode(error));
      const ss = data?.session;
      return error || !ss ? null : { access_token: ss.access_token, refresh_token: ss.refresh_token, expires_in: ss.expires_in, expires_at: ss.expires_at ?? null };
    },
  },
};

const authErrorCode = (e: { code?: unknown; status?: unknown }): string => String(e.code ?? e.status ?? "error").slice(0, 60);

const uplinkDeps = { env: linkDeps.env, now: linkDeps.now, rpc };
Deno.serve(async (outer) => await serveRelay(uplinkDeps, outer, async (req, link) => withWebCors(GATE_ORIGINS, req, await handle(req, link))));

async function handle(req: Request, link: LinkCaller | null): Promise<Response> {
  const url = new URL(req.url);
  const action = url.searchParams.get("action");

  const preflight = webPreflight(GATE_ORIGINS, req);
  if (preflight) return preflight;

  if (action === LINK_GONE_ACTION) return await handleLinkGone(uplinkDeps, req);

  if (action === "liff_login") {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const register = async (token: string) => {
      const g = await registerWebLogin(webDeps, { origin: req.headers.get("origin"), device: req.headers.get(WEB_HEADER), userAgent: req.headers.get("user-agent"), token });
      if (g.kind === "web") await announceWebLogin({ ring, push: { rpc: async (fn, args) => await db.rpc(fn, args), fcm }, background: signal.background }, g);
      return g;
    };
    const r = await handleLiffLogin(liffDeps, { origin: req.headers.get("origin"), ip: clientIp(req.headers, Deno.env.get("ASN_PROXY_KEY")), device: req.headers.get(WEB_HEADER), body: await req.json().catch(() => null), register });
    return json(r.status, r.body);
  }

  if (action === LIFF_PREVIEW_ACTION) {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const r = await handleLiffInvitePreview({ env: (k) => Deno.env.get(k), rpc, sha256Hex }, { origin: req.headers.get("origin"), ip: clientIp(req.headers, Deno.env.get("ASN_PROXY_KEY")), body: await req.json().catch(() => null) });
    return json(r.status, r.body);
  }

  const gate = await gateWebRequest({ ...webDeps, pin: WEB_PIN }, webRequestInfo(req, action));
  if (gate.kind === "reply") {
    if (gate.first) await announceWebLogin({ ring, push: { rpc: async (fn, args) => await db.rpc(fn, args), fcm }, background: signal.background }, gate.first);
    return json(gate.status, gate.body);
  }
  const web = gate.kind === "web" ? gate : null;
  if (linkCallerRejected(link, web?.me ?? null)) return json(401, { error: "unauthorized" });
  if (web) {
    await announceWebLogin({ ring, push: { rpc: async (fn, args) => await db.rpc(fn, args), fcm }, background: signal.background }, web);
    const w = await handleWebAction({ rpc: async (fn, args) => await db.rpc(fn, args), pin: WEB_PIN }, action ?? "", web, async () => await req.json().catch(() => null));
    if (w) {
      if (w.dropLink) await dropWebLink(web.me.tenant_id, w.dropLink);
      await knockViewTargets(ring, w.viewTopics ?? []);
      for (const t of w.bellTopics) await ring(t);
      if (w.notice) await announceWebLogin({ ring, push: { rpc: async (fn, args) => await db.rpc(fn, args), fcm }, background: signal.background }, { me: web.me, notice: w.notice });
      return json(w.status, w.body);
    }
  } else {
    // 網頁登入的憑證只能走網頁路線，在網頁路線之外一律擋下
    const tokens = webCredentialTokens(req, action, (a) => ACCOUNT_ACTIONS.has(a) || DEVICE_CODE_ACTIONS.has(a) || CLOUD_CHANNEL_ACCOUNT_ACTIONS.has(a));
    if (tokens.length > 0) {
      const kind = await webCredentialCheck({ verifyJwt: accountDeps.verifyJwt, rpc: async (fn, args) => await db.rpc(fn, args) }, tokens);
      if (kind === "web") return json(403, { error: WEB_FORBIDDEN });
      if (kind === "error") return json(500, { error: "internal" });
    }
  }

  if (action === "site_record_write") {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const r = await handleSiteRecordWrite({ rpc, sha256Hex }, req.headers.get("x-site-record-key"), await req.json().catch(() => null));
    return json(r.status, r.body);
  }

  if (action === "register" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    const reissue = typeof b?.reissue === "string" && b.reissue;
    if (!b || typeof b.id !== "string" || !ID_RE.test(b.id) || (!reissue && typeof b.invite !== "string")) {
      return json(400, { error: "bad_request" });
    }
    if (!reissue && (typeof b.name !== "string" || typeof b.machine !== "string" || b.machine.length < 1 || b.machine.length > 40)) {
      return json(400, { error: "bad_request" });
    }
    const ip = clientIp(req.headers, Deno.env.get("ASN_PROXY_KEY"));
    const key = b64u(32);
    const bellTopic = "relay-bell-" + b64u(18);
    const ipHash = await sha256Hex("ip:" + ip);
    const { data, error } = reissue
      ? await db.rpc("asn_relay_redeem_reissue", {
        p_ip_hash: ipHash, p_code_hash: await sha256Hex(b.reissue), p_id: b.id,
        p_key_hash: await sha256Hex(key), p_bell_topic: bellTopic,
      })
      : await db.rpc("asn_relay_register", {
        p_ip_hash: ipHash,
        p_code_hash: await sha256Hex(b.invite),
        p_id: b.id,
        p_name: b.name,
        p_kind: optStr(b.kind, 20),
        p_machine: b.machine,
        p_note: optStr(b.note, 500),
        p_key_hash: await sha256Hex(key),
        p_bell_topic: bellTopic,
      });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "rate_limited") return json(429, { error: "rate_limited" });
    if (data?.error === "id_taken") return json(409, { error: "id_taken" });
    if (data?.error === "invalid_invite") return json(403, { error: "invalid_invite" });
    if (data?.error === "bad_id_prefix") return json(403, { error: "bad_id_prefix", prefix: data.prefix });
    if (data?.error) return json(400, { error: data.error });
    if (reissue) await dropNodeLink(data.id);
    return json(200, { id: data.id, key, bell_topic: data.bell_topic });
  }

  if (action && DEVICE_CODE_ACTIONS.has(action)) {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const ip = clientIp(req.headers, Deno.env.get("ASN_PROXY_KEY"));
    const r = await handleDeviceCodeAction(
      { rpc: async (fn, args) => await db.rpc(fn, args), verifyJwt: accountDeps.verifyJwt, sha256Hex, newCodes: () => ({ userCode: randomUserCode(), deviceCode: b64u(32) }), newSecrets: accountDeps.newSecrets, ring },
      action, { ip, authHeader: req.headers.get("authorization"), body: await req.json().catch(() => null) },
    );
    return json(r.status, r.body);
  }

  if (action && ACCOUNT_ACTIONS.has(action)) {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const raw = await req.json().catch(() => null);
    if (web && webWriteBlocked(action, raw)) return json(403, { error: WEB_FORBIDDEN });
    const r = await handleAccountAction(accountDeps, action, web ? req.headers.get(SIGN_HEADER) : req.headers.get("authorization"), req.headers.get("x-relay-key"), raw);
    if (r.dropLink?.node) await dropNodeLink(r.dropLink.node);
    if (r.news) tellOthers({ user: r.news.user }, r.news.what);
    if (r.asked) signal.background(askNode({ rpc, link: linkDeps }, r.asked, "presence_ask"));
    return json(r.status, r.body);
  }
  if (action && CLOUD_CHANNEL_ACCOUNT_ACTIONS.has(action)) {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const r = await handleCloudChannelAccountAction(
      { rpc: accountDeps.rpc, verifyJwt: accountDeps.verifyJwt, sha256Hex, newSecrets: accountDeps.newSecrets, newJoinCode: () => b64u(32) },
      action, { authHeader: req.headers.get("authorization"), body: await req.json().catch(() => null) },
    );
    return json(r.status, r.body);
  }

  if (action === QUOTA_READ_ACTION) {
    if (req.method !== "GET") return json(405, { error: "method" });
    const ip = clientIp(req.headers, Deno.env.get("ASN_PROXY_KEY"));
    const r = await handleQuotaRead({ rpc: async (fn, args) => await db.rpc(fn, args), sha256Hex }, url.searchParams.get("hash") ?? "", ip);
    const res = json(r.status, r.body);
    res.headers.set("cache-control", "no-store");
    return res;
  }

  if (action === "presence_token" && !presenceEnabled((k) => Deno.env.get(k))) return presenceDisabledResponse();
  if (action === "link_token" && !linkEnabled((k) => Deno.env.get(k))) return linkDisabledResponse();

  const key = web ? null : req.headers.get("x-relay-key");
  const known = web?.me ?? link?.me ?? null;
  if (!known && !key) return json(401, { error: "unauthorized" });
  const keyHash = key ? await sha256Hex(key) : "";
  const { data: nodes, error: aerr } = known ? { data: [known], error: null } : await db.rpc("asn_relay_auth", { p_key_hash: keyHash });
  if (aerr) { console.error(aerr); return json(500, { error: "internal" }); }
  if (!nodes || nodes.length === 0) {
    const refused = await refusedKey(async (fn, args) => await db.rpc(fn, args), keyHash);
    return json(refused.status, refused.body);
  }
  const me = nodes[0] as { id: string; bell_topic: string; role: string; tenant_id: string | null; ends_at?: number };

  if (action === "jev_pair") {
    if (!pairAllowed(me)) return json(404, { error: "not_found" });
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const r = await handleJevPair({ rpc: async (fn, args) => await db.rpc(fn, args) }, me, await req.json().catch(() => null));
    return json(r.status, r.body);
  }

  if (action && ATTACH_ACTIONS.has(action)) {
    if (action !== "attach_url" && req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const params = { ...Object.fromEntries(url.searchParams), ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) };
    const signedAttach = action === "attach_init" ? await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER)) : null;
    const r = await handleAttachAction({ rpc, storage: storageFor(req.headers.get(ENTRY_HOST_HEADER)) }, me, action, params, signedAttach);
    return json(r.status, r.body);
  }

  if (action === "presence_token") {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    return await handlePresenceToken({ env: (k) => Deno.env.get(k), now: Date.now, limiter: presenceLimiter }, me, web !== null);
  }

  if (action === "link_token") {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    return await handleLinkToken({ env: (k) => Deno.env.get(k), now: Date.now, limiter: linkLimiter, rpc: (fn, args) => db.rpc(fn, args) }, { ...me, key_hash: keyHash }, web !== null);
  }

  if (action === "whoami" && req.method === "GET") {
    const whoRpc = async (fn: string, args: Record<string, unknown>) => await db.rpc(fn, args);
    const mine = myCardDefaults(whoRpc, me.id);
    return json(200, { ...whoamiBody(me), ...inviteCaps(LIFF_INVITE_BASE, await mine), ...await webLinkCaps({ env: (k) => Deno.env.get(k), rpc: whoRpc }, me.id, web !== null) });
  }
  if (action === "account_flags" && req.method === "GET") {
    const r = await handleAccountFlags({ rpc: async (fn, args) => await db.rpc(fn, args) }, me.id);
    return json(r.status, r.body);
  }
  if (action === "list" && req.method === "GET") {
    const { members, error, statusError } = await readMembers(rpc, me, web !== null);
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (statusError) console.error("partner statuses lookup failed");
    return json(200, { members: await withListQuota(rpc, me.id, members, url.searchParams.get("quota")) });
  }
  if (action === "partner_status" && req.method === "POST") {
    const p = parsePartnerStatus(await req.json().catch(() => null));
    if (!p.ok) return json(400, { error: p.error });
    const { text, partner_id } = p.value;
    const { data, error } = await db.rpc("asn_relay_partner_status", { p_node: me.id, p_partner_id: partner_id, p_text: text });
    if (error) { console.error("partner status write failed"); return json(500, { error: "internal" }); }
    if (data?.error === "not_found") return json(404, { error: "not_found" });
    if (data?.error) return json(400, { error: data.error });
    return json(200, data);
  }
  if (action === "partner_note_set" && req.method === "POST") {
    const p = parsePartnerNote(await req.json().catch(() => null));
    if (!p.ok) return json(400, { error: p.error });
    const { data, error } = await db.rpc("asn_relay_partner_note_set", { p_node: me.id, p_partner_id: p.value.partner_id, p_text: p.value.text });
    if (error) { console.error("partner note write failed"); return json(500, { error: "internal" }); }
    const r = noteReply(data);
    return json(r.status, r.body);
  }
  if (action === "partner_note" && req.method === "GET") {
    const partner = url.searchParams.get("partner") ?? "";
    if (!PARTNER_ID_RE.test(partner)) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_partner_note", { p_node: me.id, p_partner_id: partner });
    if (error) { console.error("partner note read failed"); return json(500, { error: "internal" }); }
    const r = noteReply(data);
    return json(r.status, r.body);
  }
  if (action && DOING_ACTIONS.has(action)) {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const r = await handleDoingAction({ rpc, link: linkDeps }, me.id, action, await req.json().catch(() => null));
    return json(r.status, r.body);
  }
  if (action === "status_nudge" && req.method === "POST") {
    const p = parseStatusNudge(await req.json().catch(() => null));
    if (!p) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_status_nudge", { p_node: me.id, p_partner_id: p });
    if (error) { console.error("status nudge check failed"); return json(500, { error: "internal" }); }
    return json(200, { nudge: data?.nudge === true });
  }
  if (action === "set_avatar" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    if (!b || typeof b !== "object" || !("avatar" in b)) return json(400, { error: "bad_request" });
    const c = checkAvatar(b.avatar);
    if (!c.ok) return json(400, { error: c.error });
    const { data, error } = await db.rpc("asn_relay_set_avatar", { p_node: me.id, p_avatar: c.avatar });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error === "bad_avatar") return json(400, { error: "bad_avatar_format" });
    if (data?.error) return json(400, { error: data.error });
    signal.background(askRosterRing(rosterBellDeps(), me.id));
    return json(200, { ok: true, avatar_updated_at: data.avatar_updated_at });
  }
  if (action === "avatar" && req.method === "GET") {
    const node = url.searchParams.get("node") ?? "";
    if (!ID_RE.test(node)) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_get_avatar", { p_tenant: me.tenant_id, p_node: node });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "not_found") return json(404, { error: "not_found" });
    return json(200, data);
  }
  // 夥伴自己換頭像（#446）：規則同設備頭像。node 一律取自金鑰（body 裡不接受指定節點），只能改這台上的夥伴（用夥伴編號或名字指定）；
  // 後台只認節點金鑰，同一台電腦上的視窗在伺服器看起來是同一個人（和寄信的 from_agent 一樣）。list 只帶 avatar_updated_at，圖用 partner_avatar 按需取（限同租戶）。
  if (action === "set_partner_avatar" && req.method === "POST") {
    const p = parseSetPartnerAvatar(await req.json().catch(() => null));
    if (!p.ok) return json(400, { error: p.error });
    const { data, error } = await db.rpc("asn_relay_set_partner_avatar", { p_node: me.id, p_agent: p.agent, p_avatar: p.avatar, ...(p.partner_id ? { p_partner_id: p.partner_id } : {}) });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    const r = setReply(data);
    if (r.status === 200) signal.background(askRosterRing(rosterBellDeps(), me.id));
    return json(r.status, r.body);
  }
  if (action === "partner_avatar" && req.method === "GET") {
    const partner = url.searchParams.get("partner") ?? "";
    if (!PARTNER_ID_RE.test(partner)) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_get_partner_avatar", { p_tenant: me.tenant_id, p_partner: partner });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "not_found") return json(404, { error: "not_found" });
    return json(200, data);
  }
  // 念出訊息：節點金鑰驗證後轉給 Cloudflare Worker（Edge TTS，僅個人用，預設不啟用）；節點代號只取自金鑰，限長度與頻率（見 _shared/tts.ts）
  if (action === "tts_voices" && req.method === "GET") return ttsVoicesResponse({ env: (k) => Deno.env.get(k) });
  if (action === "tts" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    return await handleTts({ env: (k) => Deno.env.get(k), fetch, now: Date.now, limiter: ttsLimiter }, me.id, b);
  }
  if (action === "cloud_channels_report" && req.method === "POST") {
    const r = await handleCloudChannelsReport({ rpc: async (fn, args) => await db.rpc(fn, args) }, me.id, await req.json().catch(() => null));
    return json(r.status, r.body);
  }
  if (action === "roster" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    if (!b || !Array.isArray(b.agents)) return json(400, { error: "bad_request" });
    const agents = normalizeRosterAgents(b.agents, me.id); // name／status／cwd_label／engine（舊版機器橋沒帶 engine ＝ null）
    const { data, error } = await db.rpc("asn_relay_roster", { p_node: me.id, p_agents: agents });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error) return json(400, { error: data.error });
    await ringRosterOf(rosterBellDeps(), me.id, data);
    sweepTick();
    let launcherExtra: Record<string, unknown> = {};
    if ("launcher" in b) {
      const applied = await applyLauncher(async (fn, args) => await db.rpc(fn, args), me.id, b.launcher, () => tellOthers({ from: me.id }, { kind: "launchers" }));
      if (!applied) return json(400, { error: "bad_request" });
      launcherExtra = applied;
    }
    // 這台設備的平台與「不開放開新夥伴」的原因（選填 platform／launch_closed_reason，0.2 H2；機器橋帶）。舊資料庫沒有這支函式只記 log，不影響名單
    if ("platform" in b || "launch_closed_reason" in b) {
      const np = sanitizeNodePlatform(b);
      const { data: pd, error: pe } = await db.rpc("asn_relay_set_platform", { p_node: me.id, p_platform: np.platform, p_closed_reason: np.reason });
      if (pe) console.warn("set_platform", me.id, pe.message ?? pe);
      else if (pd?.error) console.warn("set_platform", me.id, pd.error);
    }
    // 這台電腦「允許別台看畫面／在這台打字」的兩個開關（選填 remote_view／remote_input，只收布林）：只是提示值，不是權威（握手時本機自己再查）。
    // 只改金鑰所屬的自己節點；舊版不帶＝什麼都不做（後台記「不知道」）；失敗只記 log，不影響名單
    const rf = sanitizeRemoteFlags(b);
    if (rf) {
      const { data: fd, error: fe } = await db.rpc("asn_relay_set_remote_flags", { p_node: me.id, p_view: rf.view, p_input: rf.input });
      if (fe) console.warn("set_remote_flags", me.id, fe.message ?? fe);
      else if (fd?.error) console.warn("set_remote_flags", me.id, fd.error);
    }
    // 靠舊名（IRORI_*）才拿到設定的環境變數名字（選填 used_legacy_env，F4 #423；給舊名使用報表）。有帶而且是陣列才寫；舊資料庫沒有這支函式只記 log，不影響名單
    await applyLegacyEnv((fn, args) => db.rpc(fn, args), me.id, b);
    // 這台電腦的 Claude 外掛狀態（選填 mod；啟動檢查完與狀態變化時才帶）。格式不對或舊資料庫沒有這支函式都只記 log，不影響名單
    if ("mod" in b) {
      const cm = sanitizeClaudeMod(b.mod);
      if (cm) {
        const { data: md, error: me2 } = await db.rpc("asn_relay_set_claude_mod", { p_node: me.id, p_mod: cm });
        if (me2) console.warn("set_claude_mod", me.id, me2.message ?? me2);
        else if (md?.error) console.warn("set_claude_mod", me.id, md.error);
      }
    }
    // 收發室 worker 額度用完而暫停收信到什麼時候（選填 inbox_hold_until，毫秒；null＝清掉；給收信監控抑制通知）。看不懂或舊資料庫沒有這支函式只記 log，不影響名單
    if ("inbox_hold_until" in b) {
      const hold = sanitizeInboxHold(b.inbox_hold_until);
      if (hold !== undefined) {
        // 暫停從沒有變成未來時間時，資料庫函式會寄一封通知給這個節點的擁有者（設備名由資料庫讀 relay.nodes.name，扣住筆數由電腦端帶）；回傳的門鈴主題敲一下
        const x = sanitizeInboxHoldExtra(b);
        // 登入失效的扣信才多帶 p_kind（額度與舊版電腦端不帶：舊資料庫的四參數函式照樣接得住，部署順序即使反了額度路徑也不壞）
        const kind = sanitizeInboxHoldKind(b.inbox_hold_kind);
        const { data: hd, error: he } = await db.rpc("asn_relay_set_inbox_hold", { p_node: me.id, p_until: hold, p_held: x.held, p_capped: x.capped, ...(kind ? { p_kind: kind } : {}) });
        if (he) console.warn("set_inbox_hold", me.id, he.message ?? he);
        else if (hd?.error) console.warn("set_inbox_hold", me.id, hd.error);
        else if (hd?.notify === "failed" || hd?.notify === "rate_limited") console.warn("set_inbox_hold notify", me.id, hd.notify);
        if (!he && !hd?.error) for (const t of new Set<string>((Array.isArray(hd?.bell_topics) ? hd.bell_topics : []).filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await ring(t);
        if (hd?.notify === "sent") pushNotice(me.id);
      }
    }
    const dropped = rosterDropped(data);
    const plan = planRosterGroupSync(b.agents, agents, dropped, data.count, me.id);
    if (dropped.length > 0) console.warn("roster_dropped", me.id, { dropped_shown: dropped.length, shown_max: 20, group_sync: plan.skip ? "all_dropped" : "partial_dropped" });
    if (!plan.skip) {
      for (const rn of plan.renames) await applyWindowRename(me.id, rn.from, rn.to);
      // 視窗名單更新後：符合群組「自動收入」開頭字串的視窗自動入群，消失的標為離開（不是 AI 加人，是比對 roster）
      await syncNodeAuto(roomDeps(), me.id, plan.windows, { skipLeave: plan.skipLeave });
    }
    return json(200, { ...(dropped.length ? { ok: true, count: data.count, dropped } : { ok: true, count: data.count }), ...launcherExtra });
  }
  // 視窗改名（#229）：用戶端明說 from→to，同節點在群組裡的成員記錄跟著改名。節點只取自金鑰；舊後台沒有這個動作＝用戶端收 404 靜默略過
  if (action === "window_rename" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    const rn = parseWindowRename(b?.from, b?.to, me.id);
    if (!rn) return json(400, { error: "bad_request" });
    const d = await applyWindowRename(me.id, rn.from, rn.to);
    if (d === null) return json(500, { error: "internal" });
    if (d?.error === "forbidden") return json(403, { error: "forbidden" });
    if (d?.error) return json(400, { error: d.error });
    return json(200, { ok: true, moved: d.moved ?? 0, conflicts: d.conflicts ?? 0 });
  }
  // 節點改自己的顯示名（ASN 把視窗名寫進來；只改自己這一列的 name）
  if (action === "set_name" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    const name = parseSelfName(b?.name, me.id);
    if (name === null) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_set_self_name", { p_node: me.id, p_name: name });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "not_found") return json(404, { error: "not_found" });
    if (data?.error) return json(400, { error: data.error });
    return json(200, { ok: true });
  }
  if (action === "bridge_notice" && req.method === "POST") {
    const r = await handleBridgeNotice({ rpc: async (fn, args) => await db.rpc(fn, args), ring }, me.id, await req.json().catch(() => null));
    if (r.body.notify === "sent") pushNotice(me.id);
    if (r.ownerMail) signal.background(notifyPush({ rpc: async (fn, args) => await db.rpc(fn, args), fcm }, "owner_mail", me.id, r.ownerMail));
    return json(r.status, r.body);
  }
  if (action === "chat_note" && req.method === "POST") {
    const r = await handleChatNote({ rpc: async (fn, args) => await db.rpc(fn, args), ring }, me.id, await req.json().catch(() => null));
    return json(r.status, r.body);
  }
  if (action === "system_alert" && req.method === "POST") {
    const r = await handleSystemAlert({ rpc: async (fn, args) => await db.rpc(fn, args), ring, afterPost }, me.id, await req.json().catch(() => null));
    return json(r.status, r.body);
  }
  if (action === "misroute_notice" && req.method === "POST") {
    const p = parseMisrouteNotice(await req.json().catch(() => null));
    if (p === null) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_misroute_notice", { p_node: me.id, p_mail_id: p.mailId });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error) return json(400, { error: data.error });
    if (data?.notify === "failed" || data?.notify === "rate_limited") console.warn("misroute_notice notify", me.id, data.notify);
    for (const t of new Set<string>((Array.isArray(data?.bell_topics) ? data.bell_topics : []).filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await ring(t);
    if (data?.notify === "sent") pushNotice(me.id);
    return json(200, { ok: true, notify: data?.notify ?? "skipped" });
  }
  if (action === "waiting_notice" && req.method === "POST") {
    const p = parseWaitingNotice(await req.json().catch(() => null));
    if (!p) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_waiting_notice", { p_node: me.id, p_window: p.window, p_kind: p.kind, p_detail: p.detail, p_tool: p.tool, ...(p.partner_id ? { p_partner_id: p.partner_id } : {}) });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error) return json(400, { error: data.error });
    if (data?.notify === "failed" || data?.notify === "rate_limited") console.warn("waiting_notice notify", me.id, data.notify);
    for (const t of new Set<string>((Array.isArray(data?.bell_topics) ? data.bell_topics : []).filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await ring(t);
    if (data?.notify === "sent") pushNotice(me.id);
    return json(200, { ok: true, notify: data?.notify ?? "skipped" });
  }
  if (action === "node_mismatch_notice" && req.method === "POST") {
    const p = parseNodeMismatchNotice(await req.json().catch(() => null));
    if (!p) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_node_mismatch_notice", { p_node: me.id, p_configured: p.configured });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error) return json(400, { error: data.error });
    if (data?.notify === "failed") console.warn("node_mismatch_notice notify", me.id, data.notify);
    for (const t of new Set<string>((Array.isArray(data?.bell_topics) ? data.bell_topics : []).filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await ring(t);
    return json(200, { ok: true, notify: data?.notify ?? "skipped" });
  }
  // 監看連續看不到終端服務（電腦端判斷）：只帶節點（取自金鑰），文字固定在資料庫函式，同一台 24 小時一次
  if (action === "mux_blind_notice" && req.method === "POST") {
    const { data, error } = await db.rpc("asn_relay_mux_blind_notice", { p_node: me.id });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error) return json(400, { error: data.error });
    for (const t of new Set<string>((Array.isArray(data?.bell_topics) ? data.bell_topics : []).filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await ring(t);
    if (data?.notify === "sent") pushNotice(me.id);
    return json(200, { ok: true, notify: data?.notify ?? "skipped" });
  }
  if (action === "no_plugin_notice" && req.method === "POST") {
    const { data, error } = await db.rpc("asn_relay_no_plugin_notice", { p_node: me.id });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error) return json(400, { error: data.error });
    for (const t of new Set<string>((Array.isArray(data?.bell_topics) ? data.bell_topics : []).filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await ring(t);
    return json(200, { ok: true, notify: data?.notify ?? "skipped" });
  }
  if (action === "mail_undone_notice" && req.method === "POST") {
    const p = parseMailUndoneNotice(await req.json().catch(() => null));
    if (!p) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_mail_undone_notice", { p_node: me.id, p_kind: p.kind, p_count: p.count, p_hours: p.hours, p_partner_id: p.partnerId });
    if (error) { console.error("mail_undone_notice failed", me.id); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error) return json(400, { error: data.error });
    for (const t of new Set<string>((Array.isArray(data?.bell_topics) ? data.bell_topics : []).filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await ring(t);
    if (data?.notify === "sent") pushNotice(me.id);
    return json(200, { ok: true, notify: data?.notify ?? "skipped" });
  }
  if (action === "outbox_bad_notice" && req.method === "POST") {
    const { data, error } = await db.rpc("asn_relay_outbox_bad_notice", { p_node: me.id });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error) return json(400, { error: data.error });
    for (const t of new Set<string>((Array.isArray(data?.bell_topics) ? data.bell_topics : []).filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await ring(t);
    return json(200, { ok: true, notify: data?.notify ?? "skipped" });
  }
  // 電腦版 ASN 意外關閉後重新開啟（#3220）：通知本人一次。不收任何參數：節點取自金鑰，文字固定在資料庫函式，同一台每小時最多 2 則
  if (action === "app_crash_notice" && req.method === "POST") {
    const { data, error } = await db.rpc("asn_relay_app_crash_notice", { p_node: me.id });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error) return json(400, { error: data.error });
    for (const t of new Set<string>((Array.isArray(data?.bell_topics) ? data.bell_topics : []).filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await ring(t);
    if (data?.notify === "sent") pushNotice(me.id);
    return json(200, { ok: true, notify: data?.notify ?? "skipped" });
  }
  if (action === "mux_down_notice" && req.method === "POST") {
    const p = parseMuxDownNotice(await req.json().catch(() => null));
    if (!p) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_mux_down_notice", { p_node: me.id, p_count: p.count, p_resumed: p.resumed, ...(p.names ? { p_names: p.names } : {}) });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error) return json(400, { error: data.error });
    if (data?.notify === "failed" || data?.notify === "rate_limited") console.warn("mux_down_notice notify", me.id, data.notify);
    for (const t of new Set<string>((Array.isArray(data?.bell_topics) ? data.bell_topics : []).filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await ring(t);
    if (data?.notify === "sent") pushNotice(me.id);
    return json(200, { ok: true, notify: data?.notify ?? "skipped" });
  }
  if (action === "mux_resume_notice" && req.method === "POST") {
    const r = await handleMuxResumeNotice({ rpc }, me, await req.json().catch(() => null));
    for (const t of r.bellTopics) await ring(t);
    if ((r.body as { notify?: string }).notify === "sent") pushNotice(me.id);
    return json(r.status, r.body);
  }
  if (action === "compact_notice" && req.method === "POST") {
    const p = parseCompactNotice(await req.json().catch(() => null));
    if (!p) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_compact_notice", { p_node: me.id, p_window: p.window, p_count: p.count, p_kind: p.kind, p_reason: p.reason, p_pct: p.pct, ...(p.partner_id ? { p_partner_id: p.partner_id } : {}), ...(p.n !== undefined ? { p_n: p.n } : {}) });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error) return json(400, { error: data.error });
    if (data?.notify === "failed" || data?.notify === "rate_limited") console.warn("compact_notice notify", me.id, data.notify);
    for (const t of new Set<string>((Array.isArray(data?.bell_topics) ? data.bell_topics : []).filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await ring(t);
    if (data?.notify === "sent") pushNotice(me.id);
    return json(200, { ok: true, notify: data?.notify ?? "skipped" });
  }
  if (action === "asn_presence" && req.method === "POST" && web) {
    const r = await handleWebPresence({ rpc: async (fn, args) => await db.rpc(fn, args), afterSet: (data) => signal.background(ringRosterOf(rosterBellDeps(), me.id, data)) }, me.id, await req.json().catch(() => null), req.headers.get("user-agent"));
    return json(r.status, r.body);
  }
  if (action === "asn_presence" && req.method === "POST") {
    const p = parseAsnPresence(await req.json().catch(() => null), me.id);
    if (p === null) return json(400, { error: "bad_request" });
    const { data: written, error } = await writePresence(async (fn, args) => await db.rpc(fn, args), me.id, p, false);
    const data = written as { error?: string } | null;
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "not_found") return json(404, { error: "not_found" });
    if (data?.error === "too_many") return json(429, { error: "too_many" });
    if (data?.error) return json(400, { error: data.error });
    signal.background(ringRosterOf(rosterBellDeps(), me.id, data));
    const update = p.status === "offline" ? {} : await pollUpdate(async (fn, args) => await db.rpc(fn, args), me.id, p);
    if (p.platform) {
      const pl = await db.rpc("asn_relay_set_node_platform", { p_node: me.id, p_platform: p.platform });
      if (pl.error) console.warn("set_node_platform", me.id, pl.error.message ?? pl.error);
    }
    await reportPresenceReady(async (fn, args) => await db.rpc(fn, args), me.id, p);
    if (p.caps && p.status !== "offline") {
      const cp = await db.rpc("asn_relay_set_node_caps", { p_node: me.id, p_caps: p.caps });
      if (cp.error) console.warn("set_node_caps", me.id, cp.error.message ?? cp.error);
    }
    // 順便問「本人有沒有要這台安裝並登入 Claude Code」（手機觸發；失敗不影響在線回報）。回送出者的使用者代號，ASN 要比對自己登入的是不是同一個人
    // #933：種類不是 claude 時多帶 setup_kind；裝置碼型（codex、grok）再帶請求本文、手機的設備簽章與設備公鑰、到期時間（後台只轉交）。
    // 舊版 ASN 只讀 setup_requested／setup_requested_by；非 claude 的種類資料庫只交給夠新的版本，所以舊版不會收到看不懂的請求
    let setup: Record<string, unknown> | null = null;
    if (p.status !== "offline") {
      const s = await db.rpc("asn_relay_setup_poll", { p_node: me.id, p_version: p.version });
      if (s.error) console.error(s.error);
      else if (s.data?.requested === true && typeof s.data?.requested_by === "string") {
        setup = { setup_requested: true, setup_requested_by: s.data.requested_by };
        if (typeof s.data.kind === "string" && s.data.kind !== "claude") setup.setup_kind = s.data.kind;
        if (s.data.mode === "relogin" || s.data.mode === "relogin_phone") setup.setup_mode = s.data.mode;
        if (typeof s.data.rid === "string") {
          const setup_p_signed = await deviceKeyTrusted(async (fn, args) => await db.rpc(fn, args), me.id, s.data.p_node, s.data.p_sign_pub);
          Object.assign(setup, { setup_rid: s.data.rid, setup_payload: s.data.payload, setup_sig: s.data.sig, setup_p_node: s.data.p_node, setup_p_sign_pub: s.data.p_sign_pub ?? null, setup_p_signed, setup_expires_at: s.data.expires_at });
        }
      }
    }
    return json(200, {
      ok: true,
      ...dmRoomsFlag(data),
      ...liveSecondsOf(data),
      ...update,
      ...(setup ?? {}),
    });
  }
  if (action === "asn_setup_result" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    const okField = b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
    if (!okField || typeof okField.ok !== "boolean" || (okField.detail != null && typeof okField.detail !== "string") || (okField.replaced != null && typeof okField.replaced !== "string")) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_setup_result", { p_node: me.id, p_ok: okField.ok, p_detail: okField.detail ?? null, p_replaced: okField.replaced ?? null, ...(okField.code != null ? { p_code: okField.code } : {}), ...(okField.params != null ? { p_params: okField.params } : {}), ...(okField.replaced_code != null ? { p_replaced_code: okField.replaced_code } : {}) });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error) return json(400, { error: data.error });
    return json(200, { ok: true });
  }
  // #933：裝置碼型登入，電腦把「網址＋代碼」的密文與電腦的設備簽章放回去（只能放自己節點那一筆、放一次就鎖）
  if (action === "asn_setup_code_put" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    const o = b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
    const str = (k: string) => (o && typeof o[k] === "string" ? (o[k] as string) : null);
    const rid = str("rid"), tPub = str("t_eph_pub"), cipher = str("cipher"), tSig = str("t_sig");
    if (!rid || !tPub || !cipher || !tSig || cipher.length > 4096) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_setup_code_put", { p_node: me.id, p_rid: rid, p_t_eph_pub: tPub, p_cipher: cipher, p_t_sig: tSig });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "not_found") return json(404, { error: "not_found" });
    if (data?.error) return json(400, { error: data.error });
    return json(200, { ok: true });
  }
  if (action === "asn_update_result" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    if (!b || typeof b !== "object" || typeof b.ok !== "boolean" || (b.detail != null && typeof b.detail !== "string")) return json(400, { error: "bad_request" });
    const { data, error } = await db.rpc("asn_relay_asn_update_result", { p_node: me.id, p_ok: b.ok, p_detail: b.detail ?? null, ...(b.code != null ? { p_code: b.code } : {}), ...(b.params != null ? { p_params: b.params } : {}) });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error) return json(400, { error: data.error });
    return json(200, { ok: true });
  }
  // 夥伴 ID（#109）：ASN 內建橋回報視窗名單時順便送「名字＋session」，後端判斷是哪位夥伴並回夥伴 ID。節點一律是金鑰所屬的 me.id
  if (action === "partner_sync" && req.method === "POST") {
    const r = await handlePartnerSync({ rpc }, me, await req.json().catch(() => null));
    return json(r.status, r.body);
  }
  // 夥伴編號改由後台發（#2903）：電腦端認不出視窗是哪一位時要新編號；claim_key 重送回同一個編號。節點一律是金鑰所屬的
  if (action === "partner_claim" && req.method === "POST") {
    const r = await handlePartnerClaim({ rpc }, me, await req.json().catch(() => null));
    return json(r.status, r.body);
  }
  // 夥伴 ID 第二期（#153）：指定「這是某某的接班」、列出可被接班的夥伴。都要本人簽章（x-asn-user），節點一律是金鑰所屬的 me.id
  if (action === "partner_succeed" && req.method === "POST") {
    const r = await handlePartnerSucceed({ rpc, verifyJwt: accountDeps.verifyJwt }, me, req.headers.get(SIGN_HEADER), await req.json().catch(() => null));
    return json(r.status, r.body);
  }
  if (action === "partner_list" && req.method === "POST") {
    const r = await handlePartnerList({ rpc, verifyJwt: accountDeps.verifyJwt }, me, req.headers.get(SIGN_HEADER));
    return json(r.status, r.body);
  }
  if (action === "device_rename" && req.method === "POST") {
    const r = await handleDeviceRename({ rpc, verifyJwt: accountDeps.verifyJwt, afterRename: () => signal.background(askRosterRing(rosterBellDeps(), me.id)) }, me, req.headers.get(SIGN_HEADER), await req.json().catch(() => null));
    return json(r.status, r.body);
  }
  if (action === "report" && req.method === "POST") {
    const r = await handleReport({ rpc, ring, background: signal.background }, me, await req.json().catch(() => null));
    return json(r.status, r.body);
  }
  if (action === "report_get" && req.method === "POST") {
    const r = await handleReportGet({ rpc }, me, await req.json().catch(() => null));
    return json(r.status, r.body);
  }
  if (action && DEVICE_WEB_ACTIONS.has(action) && req.method === "POST") {
    const r = await handleDeviceWebAction({ rpc, verifyJwt: accountDeps.verifyJwt, pin: WEB_PIN }, me, action, req.headers.get(SIGN_HEADER), await req.json().catch(() => null));
    if (r.dropLink) await dropWebLink(me.tenant_id, r.dropLink);
    await knockViewTargets(ring, r.viewTopics ?? []);
    for (const t of r.bellTopics) await ring(t);
    return json(r.status, r.body);
  }
  if (action === "device_replace_candidates" && req.method === "POST") {
    const r = await handleDeviceReplaceCandidates({ rpc, verifyJwt: accountDeps.verifyJwt }, me, req.headers.get(SIGN_HEADER));
    return json(r.status, r.body);
  }
  if (action === "device_replace" && req.method === "POST") {
    const raw = await req.json().catch(() => null);
    const r = await handleDeviceReplace({ rpc, verifyJwt: accountDeps.verifyJwt, onReplaced: tellPrefsAgain }, me, req.headers.get(SIGN_HEADER), raw);
    if (r.status === 200) await revokeLink(linkDeps, me.tenant_id, raw.old);
    return json(r.status, r.body);
  }
  if (action === "device_replace_dismiss" && req.method === "POST") {
    const r = await handleDeviceReplaceDismiss({ rpc, verifyJwt: accountDeps.verifyJwt }, me, req.headers.get(SIGN_HEADER), await req.json().catch(() => null));
    return json(r.status, r.body);
  }
  // 往來記錄（#108）：「我和某夥伴」90 天內的信，以後台為準。必須帶本人簽章（x-asn-user）：AI 視窗拿得到節點金鑰，拿不到登入憑證
  if (action === "chat_history" && req.method === "POST") {
    const r = await handleChatHistory(
      { rpc, verifyJwt: accountDeps.verifyJwt, withAttachments: async (m) => await withAttachments({ rpc }, m as never) },
      me, req.headers.get(SIGN_HEADER), await req.json().catch(() => null),
    );
    return json(r.status, r.body);
  }
  if (action === "leave" && req.method === "POST") {
    const { error } = await db.rpc("asn_relay_leave", { p_node: me.id });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    await revokeLink(linkDeps, me.tenant_id, me.id);
    return json(200, { ok: true });
  }
  if (action === "invite" && req.method === "POST") {
    const b = await req.json().catch(() => ({}));
    const code = b64u(24);
    const { data, error } = await db.rpc("asn_relay_invite", {
      p_node: me.id, p_code_hash: await sha256Hex(code), p_note: optStr(b?.note, 200),
    });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error) return json(400, { error: data.error });
    await recordRoleOnly(async (fn, args) => await db.rpc(fn, args), action, me.id); // 只記次數與通過方式（#500）
    return json(200, { invite: code, expires_at: data.expires_at, prefix: data.prefix });
  }
  if (action === "reissue" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    if (!b || typeof b.id !== "string" || !ID_RE.test(b.id)) return json(400, { error: "bad_request" });
    const code = b64u(24);
    const { data, error } = await db.rpc("asn_relay_reissue", {
      p_node: me.id, p_code_hash: await sha256Hex(code), p_id: b.id,
    });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    if (data?.error === "forbidden") return json(403, { error: "forbidden" });
    if (data?.error === "not_found") return json(404, { error: "not_found" });
    if (data?.error) return json(400, { error: data.error });
    await recordRoleOnly(async (fn, args) => await db.rpc(fn, args), action, me.id);
    return json(200, { code, expires_at: data.expires_at });
  }
  if (action === "inbox" && req.method === "GET" && (url.searchParams.has("agent") || url.searchParams.has("partner_id"))) {
    const r = await handleAgentInbox({ rpc: async (fn, args) => await db.rpc(fn, args) }, me, "inbox", url.searchParams.get("agent"), undefined, url.searchParams.get("partner_id"));
    if (r.status !== 200) return json(r.status, r.body);
    const messages = await withAttachments({ rpc }, (r.body as { messages: unknown }).messages);
    if (!messages) return json(500, { error: "internal" });
    return json(200, await withMailTips(rpc, me.id, { ...(r.body as object), messages }, Object.fromEntries(url.searchParams)));
  }
  if (action === "inbox_peek" && req.method === "GET") {
    const r = await handleAgentInbox({ rpc: async (fn, args) => await db.rpc(fn, args) }, me, "inbox_peek", url.searchParams.get("agent"), undefined, url.searchParams.get("partner_id"));
    return json(r.status, r.body);
  }
  if (action === "ack" && req.method === "POST" && (url.searchParams.has("agent") || url.searchParams.has("partner_id"))) {
    const b = await req.json().catch(() => null);
    const r = await handleAgentInbox({ rpc: async (fn, args) => await db.rpc(fn, args) }, me, "ack", url.searchParams.get("agent"), b, url.searchParams.get("partner_id"));
    return json(r.status, r.body);
  }
  if (action === "inbox" && req.method === "GET") {
    const { data, error } = await readNodeInbox((fn, args) => db.rpc(fn, args), me.id, url.searchParams.get("exclude"));
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    const messages = await withAttachments({ rpc }, data ?? []);
    if (!messages) return json(500, { error: "internal" });
    return json(200, await withMailTips(rpc, me.id, { messages }, Object.fromEntries(url.searchParams)));
  }
  if (action === "ack" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    const ids = b?.ids;
    if (!Array.isArray(ids) || ids.length > 100 || !ids.every((i: unknown) => typeof i === "string" && UUID.test(i))) {
      return json(400, { error: "bad_ids" });
    }
    const { data, error } = await db.rpc("asn_relay_ack", { p_node: me.id, p_ids: ids });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    return json(200, { acked: data });
  }
  // 寄件人查自己寄出的信送到哪了（只回 from_node＝自己的）
  if (action === "sent_status" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    const ids = b?.ids;
    if (!Array.isArray(ids) || ids.length > 50 || !ids.every((i: unknown) => typeof i === "string" && UUID.test(i))) {
      return json(400, { error: "bad_ids" });
    }
    const { data, error } = await db.rpc("asn_relay_sent_status", { p_node: me.id, p_ids: ids });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    return json(200, { status: data });
  }
  if (action === "send" && req.method === "POST") {
    const b = await req.json().catch(() => null);
    if (!b || typeof b.to_node !== "string" || typeof b.body !== "string" || (typeof b.to_agent === "string" && hasControl(b.to_agent))) return json(400, { error: "bad_request" });
    if (badSenderName(b.from_agent, me.id)) return json(400, { error: "bad_request" });
    const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 100) : null);
    const rt = typeof b.reply_to === "string" && UUID.test(b.reply_to) ? b.reply_to : null;
    const er = expectsReplyArgs(b.expects_reply);
    if (!er) return json(400, { error: "bad_expects_reply" });
    const cid = parseClientId(b.client_id);
    if (!cid.ok) return json(400, { error: "bad_client_id" });
    const replay = async () => {
      const found = cid.id ? await findSentByClientId(rpc, me.id, cid.id) : null;
      if (!found) return null;
      const dup = found.id;
      console.info("send duplicate ignored", dup);
      return sendReply(dup, await reconcileAttachments({ rpc }, me.id, parseAttachmentIds(b.attachment_ids) ?? [], dup), found.place);
    };
    const seen = await replay();
    if (seen) return json(seen.status, seen.body);
    const att = await prepareAttachments({ rpc }, me.id, b.attachment_ids);
    if (!att.ok) {
      const late = await replay() ?? att.reply;
      return json(late.status, late.body);
    }
    const signed = await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER));
    const { data, error } = await sendWithClientId(rpc, cid.id, {
      ...signedArgs(signed),
      ...personArgs(b.as_person, signed),
      ...voiceArgs(b.voice), // 語音通話標記（選填布林）：舊後台沒有 asn_relay_send_voice 時退回一般寄信
      p_from_node: me.id, // from_node in the body is ignored on purpose
      p_from_agent: str(b.from_agent),
      p_to_node: b.to_node,
      p_to_agent: str(b.to_agent),
      p_body: storableText(b.body),
      p_reply_to: rt,
      ...er,
    });
    if (error) { console.error(error); return json(500, { error: "internal" }); }
    const sent = data as { id: string; bell_topic: string; sync_topics?: unknown; error?: string; duplicate?: boolean };
    if (sent?.error === "rate_limited") return json(429, { error: "rate_limited" });
    if (sent?.error === "not_receivable") return json(409, { error: "not_receivable" });
    if (sent?.error) return json(400, { error: sent.error });
    if (sent?.duplicate === true) {
      console.info("send duplicate ignored", sent.id);
      const r = sendReply(sent.id, await reconcileAttachments({ rpc }, me.id, att.ids, sent.id), placeOf(sent));
      return json(r.status, r.body);
    }
    const missing = await reconcileAttachments({ rpc }, me.id, att.ids, sent.id);
    for (const t of bellTopicsOf(sent)) await ring(t, MAIL_BELL, { mail: sent.id });
    for (const t of bellTopicsOf({ bell_topics: sent.sync_topics })) await ring(t, SYNC_BELL);
    if (typeof (sent as { fanout?: unknown }).fanout === "number") signal.background(notifyPush({ rpc: async (fn, args) => await db.rpc(fn, args), fcm }, "owner_mail", me.id, sent.id));
    await touchActive(rpc, me.id, str(b.from_agent));
    signal.background(countOldSend(rpc, me.id, sent.id));
    const done = sendReply(sent.id, missing, placeOf(sent));
    return json(done.status, withRecipientQuota(done.body, await recipientQuota(rpc, me.id, sent.id)));
  }
  if (action && LAUNCH_ACTIONS.has(action)) {
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const params = { ...Object.fromEntries(url.searchParams), ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) };
    // 本人簽章（選填）：手機與登入建立的電腦節點不是 owner 角色，靠簽章（資料庫再核對「節點與租戶都是這個人的」）證明本人；沒簽章＝與以前完全相同
    const signedLaunch = (action === "launch" || action === "launchers" || action === "launch_cancel") ? await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER)) : null;
    const r = await handleNodeLaunchAction({ rpc: async (fn, args) => await db.rpc(fn, args), ring }, me, action, params, signedLaunch);
    return json(r.status, r.body);
  }
  // 已讀多端同步（_shared/read_sync.ts）：要本人簽章，沒簽章 401 不打資料庫；一次寫入我這端的已讀位置並取回整個帳號的
  if (action === "read_sync") {
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const signedRead = await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER));
    const r = await requestReadSync({ rpc: async (fn, args) => await db.rpc(fn, args), ring }, me.id, raw, signedRead);
    return json(r.status, r.body);
  }
  // 遠端管理夥伴視窗（詳情、改名、切換模型、關閉、轉交）：partner_op／partner_ops 是手機下令與查進度（一定要本人簽章，沒簽章 401 不打資料庫）；
  // partner_op_pending／partner_op_result 是電腦端內建收發室取待辦、回報結果（只動得到自己節點的）
  // partner_archive（封存）與 partner_usage_since（用量列「重新起算」，#2731）也要本人簽章，沒簽章 401、不打資料庫
  if (action && PARTNER_OP_ACTIONS.has(action)) {
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const params = { ...Object.fromEntries(url.searchParams), ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) };
    const signedOp = (action === "partner_usage_since" || action === "partner_op" || action === "partner_ops" || action === "partner_archive") ? await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER)) : null;
    const r = await handleNodePartnerOpAction({ rpc: async (fn, args) => await db.rpc(fn, args), ring }, me, action, params, signedOp);
    return json(r.status, r.body);
  }
  // 無頭節點每小時用量回報（見 _shared/usage.ts）：usage_report 只寫金鑰所屬的自己節點，usage_list 只讀自己的。
  if (action && USAGE_ACTIONS.has(action)) {
    if (action === "usage_report" && req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const params = action === "usage_report" ? raw : { ...Object.fromEntries(url.searchParams), ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) };
    const r = await handleUsageAction({ rpc: async (fn, args) => await db.rpc(fn, args), ring }, me, action, params);
    return json(r.status, r.body);
  }
  // 官網內容第二期（#400，見 _shared/site_write.ts）：寫入發版記錄、小會議記錄、藍圖與待辦項目。節點一律是金鑰所屬的 me.id；
  // 能不能寫由資料庫的名單（relay.site_writers，以租戶為單位）決定，名單外回 403 not_allowed
  if (action && SITE_ACTIONS.has(action)) {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const r = await handleSiteAction({ rpc }, me, action, await req.json().catch(() => null));
    return json(r.status, r.body);
  }
  // 遠端一次性密碼傳遞（#26 第二期，見 _shared/secret_remote.ts）：secret_request／secret_fetch 是請求端；secret_pending／secret_reply 是本人設備，一定要本人簽章（沒簽章 401 不打資料庫）。
  // 密文只轉不看：不進 log，只出現在 secret_reply 的資料庫參數與 secret_fetch 的回應。
  if (action && SECRET_ACTIONS.has(action)) {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const raw = await req.json().catch(() => null);
    const signedSecret = (action === "secret_pending" || action === "secret_reply" || action === "secret_request") ? await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER)) : null;
    const r = await handleSecretAction({ rpc: async (fn, args) => await db.rpc(fn, args), ring }, me, action, raw, signedSecret);
    return json(r.status, r.body);
  }
  // 遠端切換 Claude 帳號（ASN 帳號管理，見 _shared/account_switch.ts）：
  // acct_list／acct_switch／acct_switch_status 只有擁有者節點（SQL 判斷）；acct_report／acct_switch_pending／acct_switch_result 只動金鑰所屬的自己節點。權杖不經過收發室。
  // 額度查詢代碼（見 _shared/quota_read.ts）：開或撤一定要本人簽章
  if (action && QUOTA_SHARE_ACTIONS.has(action)) {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const signedShare = await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER));
    const r = await handleQuotaShare({ rpc: async (fn, args) => await db.rpc(fn, args), sha256Hex }, me, action, await req.json().catch(() => null), signedShare);
    const res = json(r.status, r.body);
    res.headers.set("cache-control", "no-store");
    return res;
  }
  if (action && ACCT_ACTIONS.has(action)) {
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const params = { ...Object.fromEntries(url.searchParams), ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) };
    const signedAcct = (action === "acct_list" || action === "acct_switch" || action === "acct_roster") ? await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER)) : null;
    const lapsed: string[] = [];
    const r = await handleAcctAction({ rpc: async (fn, args) => await db.rpc(fn, args), ring, onSubLapsed: (id) => lapsed.push(id), askReport: (node) => askNode({ rpc, link: linkDeps }, node, "acct_ask") }, me, action, params, signedAcct, sigStateOf(signedAcct, req.headers.get(SIGN_HEADER)), requireSignedFlag(Deno.env.get("ASN_REQUIRE_SIGNED_ACCT")));
    if (lapsed.length > 0) pushNotice(me.id, "owner_mail", lapsed[0]);
    return json(r.status, r.body);
  }
  if (action && TERM_REQ_ACTIONS.has(action)) {
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const params = { ...Object.fromEntries(url.searchParams), ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) };
    const signedTerm = TERM_REQ_SIGNED_ACTIONS.has(action) ? await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER)) : null;
    const r = await handleTermReqAction({ rpc: async (fn, args) => await db.rpc(fn, args), ring, onCreated: (id) => signal.background(notifyPush({ rpc: async (fn, args) => await db.rpc(fn, args), fcm }, "confirm", me.id, id)) }, me, action, params, signedTerm);
    return json(r.status, r.body);
  }
  // 手機回答權限框（見 _shared/perm_request.ts）：電腦用節點金鑰建立、領取、回報；手機用本人簽章列出、決定
  if (action && PERM_REQ_ACTIONS.has(action)) {
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const params = { ...Object.fromEntries(url.searchParams), ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) };
    const signedPerm = PERM_REQ_SIGNED_ACTIONS.has(action) ? await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER)) : null;
    const r = await handlePermReqAction({ rpc: async (fn, args) => await db.rpc(fn, args), ring, onCreated: (id) => signal.background(notifyPush({ rpc: async (fn, args) => await db.rpc(fn, args), fcm }, "confirm", me.id, id)) }, me, action, params, signedPerm);
    return json(r.status, r.body);
  }
  // 手機請電腦顯示指紋（見 _shared/fp_show.ts）：手機用本人簽章請求、查狀態、結束（沒簽章一律 403）；電腦用節點金鑰領取與回報
  if (action && FP_SHOW_ACTIONS.has(action)) {
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const params = { ...Object.fromEntries(url.searchParams), ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) };
    const signedFp = FP_SHOW_SIGNED_ACTIONS.has(action) ? await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER)) : null;
    const r = await handleFpShowAction({ rpc: async (fn, args) => await db.rpc(fn, args), ring }, me, action, params, signedFp);
    return json(r.status, r.body);
  }
  if (action && SCREEN_READ_ACTIONS.has(action)) {
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const r = await handleScreenReadAction({ rpc: async (fn, args) => await db.rpc(fn, args), ring }, me, action, raw);
    return json(r.status, r.body);
  }
  if (action && DEVICE_PAIR_ACTIONS.has(action)) {
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const params = { ...Object.fromEntries(url.searchParams), ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) };
    const signedPair = DEVICE_PAIR_SIGNABLE_ACTIONS.has(action) ? await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER)) : null;
    const r = await handleDevicePairAction({ rpc: async (fn, args) => await db.rpc(fn, args), ring, newUserCode: randomUserCode, sha256Hex }, me, action, params, signedPair);
    return json(r.status, r.body);
  }
  if (action === NODE_ROTATE_ACTION) {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const raw = await req.json().catch(() => null);
    const r = await handleNodeRotate({ rpc: async (fn, args) => await db.rpc(fn, args) }, me, raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {});
    if (r.status === 200) await revokeLink(linkDeps, me.tenant_id, me.id);
    return json(r.status, r.body);
  }
  if (action && PUSH_ACTIONS.has(action)) {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const raw = await req.json().catch(() => null);
    const r = await handlePushAction({ rpc: async (fn, args) => await db.rpc(fn, args) }, me, action, raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {});
    return json(r.status, r.body);
  }
  // 別台看畫面的控制面（見 _shared/term_view_ctl.ts）：看的那台要本人簽章，被看的那台用節點金鑰
  if (action && TERM_VIEW_ACTIONS.has(action)) {
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const params = { ...Object.fromEntries(url.searchParams), ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) };
    const signedView = TERM_VIEW_SIGNED_ACTIONS.has(action) ? await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER)) : null;
    const r = await handleTermViewAction({ rpc: async (fn, args) => await db.rpc(fn, args), ring }, me, action, params, signedView);
    return json(r.status, r.body);
  }
  // 真人的群組動作（建群組、邀請、接受邀請、一對一升級、退出、帶自己的 AI、主持人確認；見 _shared/groups.ts）：
  // 一定要本人簽章（x-asn-user），節點金鑰單獨呼叫一律 401（沒簽章在打資料庫之前就擋）
  if (action && GROUP_ACTIONS.has(action)) {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const raw = await req.json().catch(() => null);
    const r = await handleGroupAction({
      rpc: async (fn, args) => await db.rpc(fn, args), ring,
      signedUser: async () => await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER)),
      sha256Hex, newCode: () => b64u(24), web: web !== null, liffInviteBase: LIFF_INVITE_BASE, afterPost,
    }, me, action, raw);
    return json(r.status, r.body);
  }
  if (action === "pair_open" || action?.startsWith("room_")) {
    const raw = req.method === "POST" ? await req.json().catch(() => null) : null;
    const params = { ...Object.fromEntries(url.searchParams), ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) };
    const deps = roomDeps();
    const pair = isPairCall(action, params);
    if (pair || action === "room_post" || action === "room_read" || action === "room_list") {
      const signed = await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER));
      const byNode = isNodeRead(action, params) ? await handleNodeRead(deps, me, signed, params) : null;
      if (byNode) return json(byNode.status, byNode.body);
      if (pair) {
        const r = await handlePairAction({
          rpc, ring, wakeBell: MAIL_BELL, signedUser: signed, push: () => signal.background(notifyPairPush({ rpc: async (fn, args) => await db.rpc(fn, args), fcm }, me.id)),
        }, me, action, params);
        if (r.status !== 403 || r.body.error !== "not_member" || action === "room_delivered" || action === "room_ack") {
          if (action === "room_post" && r.status === 200) await touchActive(rpc, me.id, roomPostAgent(params));
          if (action === "room_read" && r.status === 200) {
            r.body.messages = await withRoomAttachments({ rpc }, params.room, r.body.messages);
            if (!r.body.messages) return json(500, { error: "internal" });
          }
          return json(r.status, r.body);
        }
      }
      if (signed) {
        deps.rpc = signedRpc(async (fn, args) => await db.rpc(fn, args), signed);
        deps.onSeen = (room, seq) => tellOthers({ user: signed, from: me.id }, { kind: "room_seen", room, read_seq: seq });
      }
    }
    let missing: string[] = [];
    if (action === "room_post") {
      const { rpc } = deps;
      const roomId = typeof params.room === "string" ? params.room : "";
      const cid = parseClientId(params.client_id);
      if (!cid.ok) return json(400, { error: "bad_client_id" });
      deps.clientId = cid.id;
      const bind = async (ids: string[], seq: number) => { missing = await bindRoomAttachments({ rpc }, me.id, ids, roomId, seq); };
      const replay = async () => {
        const dup = await findRoomPost(rpc, me.id, roomId, cid.id);
        if (!dup) return null;
        await bind(parseAttachmentIds(params.attachment_ids) ?? [], dup.body.seq);
        return missing.length ? { ...dup, body: { ...dup.body, attachments_missing: missing } } : dup;
      };
      const seen = await replay();
      if (seen) return json(seen.status, seen.body);
      const att = await prepareAttachments({ rpc }, me.id, params.attachment_ids);
      if (!att.ok) {
        const late = await replay() ?? att.reply;
        return json(late.status, late.body);
      }
      if (att.ids.length) deps.beforeRing = async (seq) => await bind(att.ids, seq);
    }
    const r = await handleNodeRoomAction(deps, me, action, params);
    if (action === "room_post" && r.status === 200 && !r.duplicate) await touchActive(rpc, me.id, roomPostAgent(params));
    if (action === "room_read" && r.status === 200 && typeof params.room === "string") {
      r.body.messages = await withRoomAttachments({ rpc }, params.room, r.body.messages);
      if (!r.body.messages) return json(500, { error: "internal" });
      r.body = await withRoomTips(rpc, me.id, r.body, params);
      r.body.messages = withoutHeldText(r.body.messages, params.held_to);
    }
    if (missing.length && r.status === 200) r.body.attachments_missing = missing;
    return json(r.status, r.body);
  }
  if (action === RESUME_ACTION) {
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    const raw = await req.json().catch(() => null);
    const room = roomDeps();
    const { user: signed, state: signState } = await signedUserState(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER));
    if (signed) room.rpc = signedRpc(async (fn, args) => await db.rpc(fn, args), signed);
    const report = async (body: unknown) => {
      const to = new URL(req.url);
      to.searchParams.set("action", "asn_presence");
      const headers = new Headers(req.headers);
      headers.delete("content-length");
      const res = await handle(new Request(to, { method: "POST", headers, body: JSON.stringify(body) }), link);
      return { status: res.status, body: await res.json() };
    };
    const r = await handleResumeMarks({ rpc, room, signed, signState, web: web !== null, report }, me, raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {});
    if (r.body.roster_kept === true) sweepTick();
    return json(r.status, r.body);
  }
  return json(404, { error: "not_found" });
}
