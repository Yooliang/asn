import { assertEquals } from "jsr:@std/assert@1";
import { handlePartnerClaim, handlePartnerList, handlePartnerSucceed, handlePartnerSync, parsePartnerSync, parseSucceed, type RpcFn } from "./partners.ts";

const S1 = "sess-0001-aaaa";
const S2 = "sess-0002-bbbb";
Deno.test("parsePartnerSync：整理名單；壞的 session／引擎／模型只當沒帶", () => {
  assertEquals(
    parsePartnerSync({ windows: [{ name: "甲", session_id: S1, engine: "claude", model: " opus " }, { name: "乙", session_id: "!!", engine: "Bad", model: "" }] }),
    { windows: [{ name: "甲", session_id: S1, engine: "claude", model: "opus" }, { name: "乙", session_id: null, engine: null, model: null }], dropped: [], released: [] },
  );
  assertEquals(parsePartnerSync({ windows: [] }), { windows: [], dropped: [], released: [] });
});

Deno.test("parsePartnerSync（#2507）：被丟的條目帶合規對話編號才記 released；不帶／格式不對／收下的條目也用同一個編號都不記", () => {
  const r = parsePartnerSync({ windows: [
    { name: "字".repeat(61), session_id: S1 }, // 被丟、有編號 → 記
    { name: "", session_id: S1 }, // 同編號只記一次
    { name: "a\nb", session_id: "!!" }, // 編號格式不對 → 不記
    { name: "", session_id: 5 }, // 不是字串 → 不記
    { name: "" }, // 沒帶 → 不記
    { name: 7, session_id: S2 }, // 名字不是字串但編號合規 → 記
    { name: "好", session_id: "sess-0003-cccc" },
    { name: "", session_id: "sess-0003-cccc" }, // 同一個編號收下的條目也有 → 以收下的為準，不讓出
  ] })!;
  assertEquals(r.released.sort(), [S1, S2].sort());
  assertEquals(r.windows.map((w) => w.name), ["好"]);
});

Deno.test("parsePartnerSync：不是陣列或超過 100 筆整份拒絕；多餘欄位丟掉（不收節點）", () => {
  for (const b of [null, "x", {}, { windows: "x" }]) assertEquals(parsePartnerSync(b), null, JSON.stringify(b));
  assertEquals(parsePartnerSync({ windows: Array.from({ length: 101 }, (_, i) => ({ name: "n" + i })) }), null);
  assertEquals(Object.keys(parsePartnerSync({ windows: [{ name: "甲", node: "別人" }] })!.windows[0]).sort(), ["engine", "model", "name", "session_id"]);
});

Deno.test("parsePartnerSync（#2505）：名字不合格的那一筆只丟那一筆、其餘照收，dropped 記原始名字", () => {
  const long = "字".repeat(61);
  const r = parsePartnerSync({ windows: [null, { name: "好1" }, {}, { name: "" }, { name: long }, { name: "a\nb" }, { name: 5 }, ["x"], { name: "好2" }] })!;
  assertEquals(r.windows.map((w) => w.name), ["好1", "好2"]);
  assertEquals(r.dropped, ["", "", "", long.slice(0, 61), "a\nb", "", ""]);
  // 邊界：60 字收下、61 字丟；dropped 每筆截 80 字、最多 20 筆
  assertEquals(parsePartnerSync({ windows: [{ name: "字".repeat(60) }] })!.dropped, []);
  const big = parsePartnerSync({ windows: [{ name: "好" }, ...Array.from({ length: 30 }, (_, i) => ({ name: "z".repeat(100) + i }))] })!;
  assertEquals(big.windows.length, 1);
  assertEquals(big.dropped.length, 20);
  assertEquals(big.dropped[0].length, 80);
});

Deno.test("handlePartnerSync：節點取自 me.id；成功回 partners；格式錯 400 且不打資料庫", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc: RpcFn = (fn, args) => {
    calls.push([fn, args]);
    return Promise.resolve({ data: { partners: [{ name: "甲", partner_id: "p_" + "a".repeat(20) }] }, error: null });
  };
  const r = await handlePartnerSync({ rpc }, { id: "T" }, { node: "別人", windows: [{ name: "甲", session_id: S1 }] });
  assertEquals(r.status, 200);
  assertEquals(r.body, { ok: true, partners: [{ name: "甲", partner_id: "p_" + "a".repeat(20) }] });
  assertEquals(calls.length, 1);
  assertEquals(calls[0][0], "asn_relay_partner_sync");
  assertEquals(calls[0][1].p_node, "T");
  assertEquals(calls[0][1].p_windows, [{ name: "甲", session_id: S1, engine: null, model: null }]);
  const bad = await handlePartnerSync({ rpc }, { id: "T" }, { windows: "x" });
  assertEquals(bad.status, 400);
  assertEquals(calls.length, 1);
});

Deno.test("handlePartnerSync（#2505）：一筆名字壞＝只丟那一筆、其餘照送、照回成功並帶 dropped；沒丟就不帶這個鍵", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const rpc: RpcFn = (_fn, args) => {
    calls.push(args);
    return Promise.resolve({ data: { partners: [{ name: "甲", partner_id: "p_" + "a".repeat(20) }] }, error: null });
  };
  const r = await handlePartnerSync({ rpc }, { id: "T" }, { windows: [{ name: "甲", session_id: S1 }, { name: "" }, { name: "字".repeat(61) }] });
  assertEquals(r.status, 200);
  assertEquals(r.body, { ok: true, partners: [{ name: "甲", partner_id: "p_" + "a".repeat(20) }], dropped: ["", "字".repeat(61)] });
  assertEquals(calls[0].p_windows, [{ name: "甲", session_id: S1, engine: null, model: null }]);
  // 沒丟：回應與以前逐字相同
  const ok = await handlePartnerSync({ rpc }, { id: "T" }, { windows: [{ name: "甲" }] });
  assertEquals(JSON.stringify(ok.body), JSON.stringify({ ok: true, partners: [{ name: "甲", partner_id: "p_" + "a".repeat(20) }] }));
  // 資料庫自己也丟了（新資料庫配舊規則的保險）：dropped 一併帶出，截長
  const withDb: RpcFn = () => Promise.resolve({ data: { partners: [], dropped: ["x".repeat(200), 3, "乙"] }, error: null });
  const r2 = await handlePartnerSync({ rpc: withDb }, { id: "T" }, { windows: [{ name: "甲" }] });
  assertEquals(r2.body, { ok: true, partners: [], dropped: ["x".repeat(80), "乙"] });
  // #2507：被丟條目的對話編號帶給資料庫（只帶編號、不帶名字），不影響回應的 dropped 格式
  const rel = await handlePartnerSync({ rpc }, { id: "T" }, { windows: [{ name: "甲", session_id: S1 }, { name: "字".repeat(61), session_id: S2 }] });
  assertEquals(calls[calls.length - 1].p_windows, [{ name: "甲", session_id: S1, engine: null, model: null }, { released: true, session_id: S2 }]);
  assertEquals((rel.body as { dropped: string[] }).dropped, ["字".repeat(61)]);
  // 沒有被丟的條目帶編號：送出的內容與以前一樣（沒有 released 項）
  await handlePartnerSync({ rpc }, { id: "T" }, { windows: [{ name: "甲", session_id: S1 }, { name: "" }] });
  assertEquals(calls[calls.length - 1].p_windows, [{ name: "甲", session_id: S1, engine: null, model: null }]);
  // 全部壞：照樣呼叫（空名單）並回成功
  const all = await handlePartnerSync({ rpc }, { id: "T" }, { windows: [{ name: "" }] });
  assertEquals(all.status, 200);
  assertEquals(calls[calls.length - 1].p_windows, []);
});

Deno.test("handlePartnerSync：資料庫還沒套用 migration＝404（橋靜默停用）；其他錯 500；函式回錯照轉", async () => {
  const mk = (data: unknown, error: unknown): RpcFn => () => Promise.resolve({ data, error });
  const ok = { windows: [{ name: "甲" }] };
  assertEquals((await handlePartnerSync({ rpc: mk(null, { code: "PGRST202", message: "x" }) }, { id: "T" }, ok)).status, 404);
  assertEquals((await handlePartnerSync({ rpc: mk(null, { code: "42883" }) }, { id: "T" }, ok)).status, 404);
  assertEquals((await handlePartnerSync({ rpc: mk(null, { message: "Could not find the function public.x" }) }, { id: "T" }, ok)).status, 404);
  const origErr = console.error;
  console.error = () => {};
  try {
    assertEquals((await handlePartnerSync({ rpc: mk(null, { code: "XX000", message: "boom" }) }, { id: "T" }, ok)).status, 500);
  } finally {
    console.error = origErr;
  }
  assertEquals((await handlePartnerSync({ rpc: mk({ error: "not_found" }, null) }, { id: "T" }, ok)).status, 404);
  assertEquals((await handlePartnerSync({ rpc: mk({ error: "bad_request" }, null) }, { id: "T" }, ok)).status, 400);
  assertEquals((await handlePartnerSync({ rpc: mk(null, null) }, { id: "T" }, ok)).body, { ok: true, partners: [] });
});

Deno.test("#2479 B2 partner_id：格式對的原樣帶給資料庫；沒帶（沒有、null、空字串）就沒有這個鍵，視窗照收、不算 dropped（格式不對的整列丟掉，見 partners_id_drop_test.ts）", async () => {
  const PID = "p_" + "a".repeat(20);
  const windows = [
    { name: "甲", partner_id: PID },
    { name: "戊", partner_id: null },
    { name: "己" },
    { name: "庚", partner_id: "" },
  ];
  const calls: Record<string, unknown>[] = [];
  const rpc: RpcFn = (_fn, args) => { calls.push(args); return Promise.resolve({ data: { partners: [] }, error: null }); };
  const r = await handlePartnerSync({ rpc }, { id: "H" }, { windows });
  assertEquals(r, { status: 200, body: { ok: true, partners: [] } });
  const sent = calls[0].p_windows as Record<string, unknown>[];
  assertEquals(sent.map((w) => w.name), ["甲", "戊", "己", "庚"]);
  assertEquals(sent[0].partner_id, PID);
  for (const w of sent.slice(1)) assertEquals("partner_id" in w, false, String(w.name));
});

Deno.test("#2479 B2 沒帶 partner_id：送給資料庫的內容與以前完全相同", async () => {
  const calls: Record<string, unknown>[] = [];
  const rpc: RpcFn = (_fn, args) => { calls.push(args); return Promise.resolve({ data: { partners: [] }, error: null }); };
  await handlePartnerSync({ rpc }, { id: "H" }, { windows: [{ name: "甲", session_id: "sess-0001-aaaa", engine: "claude" }] });
  assertEquals(JSON.stringify(calls[0]), JSON.stringify({ p_node: "H", p_windows: [{ name: "甲", session_id: "sess-0001-aaaa", engine: "claude", model: null }] }));
});

Deno.test("#2479 舊做法的欄位不再轉給資料庫：seq、new_partner、new_key", () => {
  const r = parsePartnerSync({ windows: [{ seq: 0, name: "甲", new_partner: true, new_key: "t_" + "b".repeat(20) }] })!;
  assertEquals(r.dropped, []);
  assertEquals(Object.keys(r.windows[0]).sort(), ["engine", "model", "name", "session_id"]);
});

Deno.test("#2479 回應：資料庫的 replaced 原樣帶回；refused 只留格式對的、沒有就不帶這個鍵", async () => {
  const A = "p_" + "a".repeat(20), B = "p_" + "b".repeat(20);
  const partners = [{ name: "甲", partner_id: A, replaced: B }];
  const mk = (data: unknown): RpcFn => () => Promise.resolve({ data, error: null });
  const ok = { windows: [{ name: "甲", partner_id: B }] };
  const r = await handlePartnerSync({ rpc: mk({ partners, refused: [B, "亂", 7] }) }, { id: "H" }, ok);
  assertEquals(r.body, { ok: true, partners, refused: [B] });
  assertEquals((await handlePartnerSync({ rpc: mk({ partners, refused: [] }) }, { id: "H" }, ok)).body, { ok: true, partners });
});

Deno.test("relay/index.ts：partner_sync 排在金鑰驗證之後，節點取自金鑰（me），不收 body 的節點", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const auth = src.indexOf("const me = nodes[0]");
  const act = src.indexOf('action === "partner_sync"');
  if (auth < 0 || act < auth) throw new Error("partner_sync 必須在金鑰驗證（const me）之後");
  const block = src.slice(act, src.indexOf('action === "leave"'));
  if (!block.includes("handlePartnerSync") || !block.includes("me,") || /\bb\??\.(node|id)\b/.test(block)) throw new Error("partner_sync 只能以 me 為節點");
});

// ---- 第二期（#153）：指定接班、夥伴清單 ----
const UID = "11111111-1111-1111-1111-111111111111";
const PID1 = "p_" + "ab".repeat(10);
const okUser = () => Promise.resolve({ id: UID, email: "a@b.c", name: "甲" });
const SIGNED = "Bearer tok-1234567890abcdef";
const quiet = async <T>(f: () => Promise<T>): Promise<T> => {
  const o = console.error;
  console.error = () => {};
  try { return await f(); } finally { console.error = o; }
};

Deno.test("parseSucceed：前任夥伴 ID、節點、名字都要合格；多餘欄位丟掉", () => {
  assertEquals(parseSucceed({ predecessor: PID1, node: "H", name: "小文", user: "evil", p_user: "x" }), { predecessor: PID1, node: "H", name: "小文" });
  for (const b of [null, "x", {}, { predecessor: "p_x", node: "H", name: "a" }, { predecessor: PID1, node: "a/b", name: "a" },
    { predecessor: PID1, node: "H", name: "" }, { predecessor: PID1, node: "H", name: "a\nb" }, { predecessor: PID1, node: "H", name: "字".repeat(61) },
    { predecessor: PID1, node: "H" }, { predecessor: 5, node: "H", name: "a" }]) {
    assertEquals(parseSucceed(b), null, JSON.stringify(b));
  }
});

Deno.test("handlePartnerSucceed：沒簽章 401 且不打資料庫；使用者取自簽章、呼叫節點取自金鑰（body 裡的使用者與呼叫節點被忽略）", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc: RpcFn = (fn, args) => { calls.push([fn, args]); return Promise.resolve({ data: { ok: true, partner_id: PID1 }, error: null }); };
  const deps = { rpc, verifyJwt: okUser };
  const body = { predecessor: PID1, node: "H2", name: "小文二號", p_user: "evil", p_caller: "evil", user: "evil" };
  for (const h of [null, "", "Bearer", "Basic abc"]) {
    assertEquals((await handlePartnerSucceed(deps, { id: "H" }, h, body)).status, 401, String(h));
  }
  assertEquals((await handlePartnerSucceed({ rpc, verifyJwt: () => Promise.resolve(null) }, { id: "H" }, SIGNED, body)).status, 401);
  assertEquals((await quiet(() => handlePartnerSucceed({ rpc, verifyJwt: () => Promise.reject(new Error("x")) }, { id: "H" }, SIGNED, body))).status, 401);
  assertEquals(calls.length, 0, "沒簽章不打資料庫");
  const r = await handlePartnerSucceed(deps, { id: "H" }, SIGNED, body);
  assertEquals(r, { status: 200, body: { ok: true } });
  assertEquals(calls, [["asn_relay_partner_succeed", { p_user: UID, p_caller: "H", p_predecessor: PID1, p_node: "H2", p_name: "小文二號" }]]);
  assertEquals((await handlePartnerSucceed(deps, { id: "H" }, SIGNED, { node: "H" })).status, 400);
});

Deno.test("handlePartnerSucceed：錯誤對應（forbidden 403／not_found 404／predecessor_live 409）；函式還沒套用 → 404", async () => {
  const mk = (data: unknown, error: unknown = null): RpcFn => () => Promise.resolve({ data, error });
  const run = (rpc: RpcFn) => handlePartnerSucceed({ rpc, verifyJwt: okUser }, { id: "H" }, SIGNED, { predecessor: PID1, node: "H", name: "a" });
  assertEquals((await run(mk({ error: "forbidden" }))).status, 403);
  assertEquals((await run(mk({ error: "not_found" }))).status, 404);
  assertEquals((await run(mk({ error: "predecessor_live" }))).status, 409);
  assertEquals((await run(mk({ error: "bad_request" }))).status, 400);
  assertEquals((await run(mk(null, { code: "PGRST202" }))).status, 404);
  assertEquals((await quiet(() => run(mk(null, { code: "XX000" })))).status, 500);
});

Deno.test("handlePartnerList：要簽章；呼叫節點取自金鑰；回清單", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc: RpcFn = (fn, args) => { calls.push([fn, args]); return Promise.resolve({ data: { partners: [{ partner_id: PID1, name: "小文" }] }, error: null }); };
  assertEquals((await handlePartnerList({ rpc, verifyJwt: okUser }, { id: "H" }, null)).status, 401);
  assertEquals(calls.length, 0);
  const r = await handlePartnerList({ rpc, verifyJwt: okUser }, { id: "H" }, SIGNED);
  assertEquals(r, { status: 200, body: { partners: [{ partner_id: PID1, name: "小文" }] } });
  assertEquals(calls, [["asn_relay_partner_list", { p_user: UID, p_caller: "H" }]]);
  const mk = (data: unknown, error: unknown = null): RpcFn => () => Promise.resolve({ data, error });
  assertEquals((await handlePartnerList({ rpc: mk({ error: "forbidden" }), verifyJwt: okUser }, { id: "H" }, SIGNED)).status, 403);
  assertEquals((await handlePartnerList({ rpc: mk(null, { code: "42883" }), verifyJwt: okUser }, { id: "H" }, SIGNED)).status, 404);
  assertEquals((await handlePartnerList({ rpc: mk({}), verifyJwt: okUser }, { id: "H" }, SIGNED)).body, { partners: [] });
});

Deno.test("relay/index.ts：partner_succeed／partner_list 排在金鑰驗證之後、走本人簽章標頭、節點取自金鑰（me）", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const auth = src.indexOf("const me = nodes[0]");
  for (const [act, fn] of [["partner_succeed", "handlePartnerSucceed"], ["partner_list", "handlePartnerList"]]) {
    const at = src.indexOf(`action === "${act}"`);
    if (auth < 0 || at < auth) throw new Error(`${act} 必須在金鑰驗證（const me）之後`);
    const block = src.slice(at, src.indexOf("return json(r.status", at));
    if (!block.includes(fn) || !block.includes("me,") || !block.includes("SIGN_HEADER")) throw new Error(`${act} 要用 me 與 SIGN_HEADER`);
  }
});

// #2903 要號：節點取自 me.id、鍵格式先擋掉不打資料庫、資料庫沒這支函式回 404、成功只回 ok／partner_id／existing
const CK = "c".repeat(32);
Deno.test("handlePartnerClaim：節點取自 me.id；成功回 partner_id 與 existing；引擎模型不合只當沒帶", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc: RpcFn = (fn, args) => { calls.push([fn, args]); return Promise.resolve({ data: { ok: true, partner_id: "p_" + "1".repeat(20), existing: false, extra: 1 }, error: null }); };
  const r = await handlePartnerClaim({ rpc }, { id: "T" }, { node: "別人", claim_key: CK, engine: "Bad", model: "opus" });
  assertEquals(r, { status: 200, body: { ok: true, partner_id: "p_" + "1".repeat(20), existing: false } });
  assertEquals(calls, [["asn_relay_partner_claim", { p_node: "T", p_claim_key: CK, p_engine: null, p_model: "opus" }]]);
});

Deno.test("handlePartnerClaim：鍵或 body 格式不對 400 且不打資料庫", async () => {
  let n = 0;
  const rpc: RpcFn = () => { n++; return Promise.resolve({ data: null, error: null }); };
  for (const b of [null, [], "x", {}, { claim_key: 5 }, { claim_key: "C".repeat(32) }, { claim_key: "c".repeat(31) }, { claim_key: "c".repeat(33) }]) {
    assertEquals(await handlePartnerClaim({ rpc }, { id: "T" }, b), { status: 400, body: { error: "bad_request" } });
  }
  assertEquals(n, 0);
});

Deno.test("handlePartnerClaim：資料庫沒有這支函式 404、其他錯 500、回應缺編號 500、資料庫回錯誤碼照對應", async () => {
  const mk = (data: unknown, error: unknown): RpcFn => () => Promise.resolve({ data, error });
  const b = { claim_key: CK };
  assertEquals((await handlePartnerClaim({ rpc: mk(null, { code: "PGRST202" }) }, { id: "T" }, b)).status, 404);
  assertEquals((await handlePartnerClaim({ rpc: mk(null, { code: "XX000", message: "boom" }) }, { id: "T" }, b)).status, 500);
  assertEquals((await handlePartnerClaim({ rpc: mk({ ok: true }, null) }, { id: "T" }, b)).status, 500);
  assertEquals((await handlePartnerClaim({ rpc: mk({ error: "not_found" }, null) }, { id: "T" }, b)).status, 404);
  assertEquals((await handlePartnerClaim({ rpc: mk({ error: "bad_request" }, null) }, { id: "T" }, b)).status, 400);
});

Deno.test("#6721 handlePartnerClaim：夥伴已達上限回 409 partner_cap，帶目前幾位與上限；不是 404，用戶端不會停止要號", async () => {
  const rpc: RpcFn = () => Promise.resolve({ data: { error: "partner_cap", used: 5, cap: 4 }, error: null });
  const r = await handlePartnerClaim({ rpc }, { id: "T" }, { claim_key: CK });
  assertEquals(r, { status: 409, body: { error: "partner_cap", detail: "AI 夥伴已達上限，請先封存用不到的夥伴", used: 5, cap: 4, scope: "5/4" } });
});
