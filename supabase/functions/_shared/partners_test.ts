import { assertEquals } from "jsr:@std/assert@1";
import {
  decidePartner, handlePartnerList, handlePartnerSucceed, handlePartnerSync, parsePartnerSync, parseSucceed, type PartnerRec,
  resolvePartner, type RpcFn,
} from "./partners.ts";

const S1 = "sess-0001-aaaa";
const S2 = "sess-0002-bbbb";
const rec = (id: string, name: string | null, session: string | null, extra: Partial<PartnerRec> = {}): PartnerRec => ({
  id, name, session, sessions: session ? [session] : [], oldNames: [], ...extra,
});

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
  assertEquals(Object.keys(parsePartnerSync({ windows: [{ name: "甲", node: "別人", partner_id: "p_x" }] })!.windows[0]).sort(), ["engine", "model", "name", "session_id"]);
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

Deno.test("規則 1：同 session、名字變了 → 改名（記舊名）", () => {
  assertEquals(decidePartner([rec("p1", "甲", S1)], { name: "乙", session: S1 }), { kind: "rename", id: "p1", from: "甲" });
});

Deno.test("規則 2：名字相同、session 換了 → 同一位換 session（交接）；沒帶 session＝不動", () => {
  assertEquals(decidePartner([rec("p1", "甲", S1)], { name: "甲", session: S2 }), { kind: "handoff", id: "p1", from: S1 });
  assertEquals(decidePartner([rec("p1", "甲", S1)], { name: "甲", session: null }), { kind: "same" });
  assertEquals(decidePartner([rec("p1", "甲", null)], { name: "甲", session: S2 }), { kind: "handoff", id: "p1", from: null });
  assertEquals(decidePartner([rec("p1", "甲", S1)], { name: "甲", session: S1 }), { kind: "same" });
});

Deno.test("規則 3：名字和 session 都換 → 新夥伴", () => {
  assertEquals(decidePartner([rec("p1", "甲", S1)], { name: "乙", session: S2 }), { kind: "new" });
  assertEquals(decidePartner([], { name: "乙", session: null }), { kind: "new" });
});

Deno.test("規則 4：同一台兩個同名 → 擋（不處理）", () => {
  assertEquals(decidePartner([rec("p1", "甲", S1)], { name: "甲", session: S2 }, true), { kind: "blocked" });
});

Deno.test("舊 session 被接回來（名字也變）仍是同一位；session 優先於名字", () => {
  const p1 = rec("p1", "甲", S2, { sessions: [S1, S2] });
  assertEquals(decidePartner([p1], { name: "乙", session: S1 }), { kind: "rename", id: "p1", from: "甲" });
  assertEquals(decidePartner([p1], { name: "甲", session: S1 }), { kind: "handoff", id: "p1", from: S2 });
  // 名字屬於另一位、但 session 屬於 p2 → 以 session 為準（p2 改名成這個名字，p1 讓出）
  const p3 = rec("p3", "丙", S2);
  assertEquals(decidePartner([rec("p1", "甲", S1), p3], { name: "甲", session: S2 }), { kind: "rename", id: "p3", from: "丙" });
});

Deno.test("resolvePartner：目前名字優先；7 天內的舊名也解析得到；過期或別台解析不到", () => {
  const day = 86_400_000;
  const now = 100 * day;
  const p1 = rec("p1", "乙", S1, { oldNames: [{ name: "甲", at: now - 2 * day }, { name: "舊", at: now - 8 * day }] });
  const p2 = rec("p2", "甲", S2); // 後來有別人用了「甲」：目前名字優先
  assertEquals(resolvePartner([p1], "乙", now), "p1");
  assertEquals(resolvePartner([p1], "甲", now), "p1");
  assertEquals(resolvePartner([p1], "舊", now), null);
  assertEquals(resolvePartner([p1, p2], "甲", now), "p2");
  assertEquals(resolvePartner([p1], "沒這人", now), null);
  const p3 = rec("p3", "丙", null, { oldNames: [{ name: "甲", at: now - 1 * day }] });
  assertEquals(resolvePartner([p1, p3], "甲", now), "p3"); // 兩個舊名都在轉寄期：最近改的優先
});

Deno.test("#2479 B2 partner_id：格式對的原樣帶給資料庫；格式錯、型別錯、沒帶就沒有這個鍵，視窗照收、不算 dropped", async () => {
  const PID = "p_" + "a".repeat(20);
  const windows = [
    { name: "甲", partner_id: PID },
    { name: "乙", partner_id: "t_" + "a".repeat(20) },
    { name: "丙", partner_id: "p_" + "A".repeat(20) },
    { name: "丁", partner_id: 7 },
    { name: "戊", partner_id: null },
    { name: "己" },
  ];
  const calls: Record<string, unknown>[] = [];
  const rpc: RpcFn = (_fn, args) => { calls.push(args); return Promise.resolve({ data: { partners: [] }, error: null }); };
  const r = await handlePartnerSync({ rpc }, { id: "H" }, { windows });
  assertEquals(r, { status: 200, body: { ok: true, partners: [] } });
  const sent = calls[0].p_windows as Record<string, unknown>[];
  assertEquals(sent.map((w) => w.name), ["甲", "乙", "丙", "丁", "戊", "己"]);
  assertEquals(sent[0].partner_id, PID);
  for (const w of sent.slice(1)) assertEquals("partner_id" in w, false, String(w.name));
});

Deno.test("#2479 B2 沒帶 partner_id：送給資料庫的內容與以前完全相同", async () => {
  const calls: Record<string, unknown>[] = [];
  const rpc: RpcFn = (_fn, args) => { calls.push(args); return Promise.resolve({ data: { partners: [] }, error: null }); };
  await handlePartnerSync({ rpc }, { id: "H" }, { windows: [{ name: "甲", session_id: "sess-0001-aaaa", engine: "claude" }] });
  assertEquals(JSON.stringify(calls[0]), JSON.stringify({ p_node: "H", p_windows: [{ name: "甲", session_id: "sess-0001-aaaa", engine: "claude", model: null }] }));
});

Deno.test("#2479 B2 decidePartner：宣告的夥伴優先於 session 與名字；不在名單裡的宣告照原規則；別人宣告走的不用 session 拿", () => {
  const rec = (id: string, name: string, session: string | null): PartnerRec => ({ id, name, session, sessions: session ? [session] : [], oldNames: [] });
  const list = [rec("p1", "甲", "S1"), rec("p2", "乙", "S2")];
  assertEquals(decidePartner(list, { name: "乙", session: "S2", partnerId: "p1" }), { kind: "rename", id: "p1", from: "甲" });
  assertEquals(decidePartner(list, { name: "甲", session: "S9", partnerId: "p1" }), { kind: "handoff", id: "p1", from: "S1" });
  assertEquals(decidePartner(list, { name: "甲", session: null, partnerId: "p1" }), { kind: "same" });
  assertEquals(decidePartner(list, { name: "丙", session: "S2", partnerId: "p9" }), { kind: "rename", id: "p2", from: "乙" });
  assertEquals(decidePartner(list, { name: "丙", session: "S1" }, false, ["p1"]), { kind: "new" });
});

const B7_PID = "p_" + "a".repeat(20);

Deno.test("#2479 B7 沒有任何一筆帶 seq：new_partner 不看也不轉（亂填也照收），輸出與以前相同、沒有 seq 鍵", () => {
  const r = parsePartnerSync({ windows: [
    { name: "甲", new_partner: "亂填" },
    { name: "乙", new_partner: true, partner_id: B7_PID },
    { name: "丙", new_partner: true },
  ] })!;
  assertEquals(r.dropped, []);
  assertEquals(r.windows.map((w) => Object.keys(w).sort().join()), [
    "engine,model,name,session_id", "engine,model,name,partner_id,session_id", "engine,model,name,session_id",
  ]);
});

Deno.test("#2479 B7 序號跟著那一筆：前面的筆被丟掉、保留名被跳過，其餘的 seq 不重編；三態原樣轉", () => {
  const r = parsePartnerSync({ windows: [
    { seq: 0, name: "" },
    { seq: 1, name: "甲", partner_id: B7_PID, new_partner: false },
    { seq: 2, name: "ASN 通知" },
    { seq: 3, name: "乙", new_partner: true },
    { seq: 99, name: "丙" },
    { seq: 7, name: "丁", new_partner: true, partner_id: "p_x" },
  ] }, "H")!;
  assertEquals(r.windows.map((w) => [w.seq, w.name, w.partner_id ?? null, w.new_partner ?? null]), [
    [1, "甲", B7_PID, null], [3, "乙", null, true], [99, "丙", null, null], [7, "丁", null, true],
  ]);
  assertEquals("new_partner" in r.windows[0], false);
  assertEquals(r.dropped, [""]);
});

Deno.test("#2479 B7 新做法的序號或三態格式不對：只丟那一筆、不讓出名字；名字壞的照舊讓出", () => {
  const bad: Record<string, unknown>[] = [
    {}, { seq: "1" }, { seq: null }, { seq: -1 }, { seq: 100 }, { seq: 1.5 },
    { seq: 1, new_partner: "true" }, { seq: 1, new_partner: 1 }, { seq: 1, new_partner: null },
    { seq: 1, new_partner: true, partner_id: B7_PID },
  ];
  for (const extra of bad) {
    const r = parsePartnerSync({ windows: [{ seq: 0, name: "好" }, { name: "壞", session_id: S1, ...extra }] })!;
    assertEquals([r.windows.map((w) => w.seq), r.dropped, r.released], [[0], ["壞"], []], JSON.stringify(extra));
  }
  const named = parsePartnerSync({ windows: [{ seq: 0, name: "好" }, { seq: 1, name: "", session_id: S2 }] })!;
  assertEquals(named.released, [S2]);
});

Deno.test("#2479 B7 handlePartnerSync：seq、new_partner 帶給資料庫，回應的 seq 原樣帶回", async () => {
  const partners = [{ name: "甲", partner_id: B7_PID, seq: 1 }];
  const calls: Record<string, unknown>[] = [];
  const rpc: RpcFn = (_fn, args) => { calls.push(args); return Promise.resolve({ data: { partners }, error: null }); };
  const r = await handlePartnerSync({ rpc }, { id: "H" }, { windows: [{ seq: 1, name: "甲", new_partner: true }] });
  assertEquals(r, { status: 200, body: { ok: true, partners } });
  assertEquals(calls[0].p_windows, [{ name: "甲", session_id: null, engine: null, model: null, seq: 1, new_partner: true }]);
});

Deno.test("#2479 B7 新做法回應每列都有 seq：混合批次送給資料庫的列都帶序號，回應不補列、不掉 seq", async () => {
  const windows = [
    { name: "沒帶序號", session_id: S1 }, { seq: "1", name: "序號是字串" }, { seq: 2, name: "" },
    { seq: 3, name: "ASN 通知" }, { name: "H-收發室" }, null, { seq: 4, name: "三態壞", new_partner: 1 },
    { seq: 5, name: "字".repeat(61), session_id: S2 }, { seq: 8, name: "收下甲" }, { seq: 9, name: "收下乙", new_partner: true },
  ];
  const calls: Record<string, unknown>[] = [];
  // 假資料庫：收到的每一列（讓出名字的標記除外）照樣回一列，帶什麼 seq 回什麼
  const rpc: RpcFn = (_fn, args) => {
    calls.push(args);
    const got = (args.p_windows as Record<string, unknown>[]).filter((w) => !w.released);
    return Promise.resolve({ data: { partners: got.map((w) => ({ name: w.name, partner_id: B7_PID, seq: w.seq })) }, error: null });
  };
  const r = await handlePartnerSync({ rpc }, { id: "H" }, { windows });
  const body = r.body as { partners: Record<string, unknown>[]; dropped: string[] };
  const sent = calls[0].p_windows as Record<string, unknown>[];
  assertEquals(sent.filter((w) => !w.released).map((w) => w.seq), [8, 9]);
  assertEquals(body.partners.map((p) => p.seq), [8, 9]);
  assertEquals(body.dropped.length > 0, true);
  // 唯一帶 seq 的那筆被丟掉：其餘沒帶序號的也不送
  await handlePartnerSync({ rpc }, { id: "H" }, { windows: [{ seq: 0, name: "" }, { name: "甲" }] });
  assertEquals(calls[1].p_windows, []);
});

const B7_KEY = "t_" + "b".repeat(20);

Deno.test("#2479 B7 new_key：新做法格式對的原樣轉；不帶 seq 的名單不看也不轉（亂填也照收）", async () => {
  const calls: Record<string, unknown>[] = [];
  const rpc: RpcFn = (_fn, args) => { calls.push(args); return Promise.resolve({ data: { partners: [] }, error: null }); };
  await handlePartnerSync({ rpc }, { id: "H" }, { windows: [{ seq: 0, name: "甲", new_partner: true, new_key: B7_KEY }, { seq: 1, name: "乙", new_key: B7_KEY }] });
  assertEquals((calls[0].p_windows as Record<string, unknown>[]).map((w) => [w.seq, w.new_key]), [[0, B7_KEY], [1, B7_KEY]]);
  const r = await handlePartnerSync({ rpc }, { id: "H" }, { windows: [{ name: "甲", new_partner: true, new_key: B7_KEY }, { name: "乙", new_key: "亂填" }] });
  assertEquals(r.body, { ok: true, partners: [] });
  assertEquals((calls[1].p_windows as Record<string, unknown>[]).map((w) => "new_key" in w), [false, false]);
});

Deno.test("#2479 B7 new_key 格式不對：只丟那一筆、不讓出名字", () => {
  const bad = ["p_" + "a".repeat(20), "t_" + "a".repeat(19), "t_" + "a".repeat(21), "t_" + "A".repeat(20), "t_" + "g".repeat(20), "", 7, null];
  for (const new_key of bad) {
    for (const new_partner of [true, false]) {
      const r = parsePartnerSync({ windows: [{ seq: 0, name: "好" }, { seq: 1, name: "壞", session_id: S1, new_partner, new_key }] })!;
      assertEquals([r.windows.map((w) => w.seq), r.dropped, r.released], [[0], ["壞"], []], JSON.stringify([new_key, new_partner]));
    }
  }
});

Deno.test("#2479 B7 decidePartner：帶 seq 時名字相同不算同一位；宣告與 session 照舊認得", () => {
  const list = [rec("p1", "甲", S1)];
  assertEquals(decidePartner(list, { name: "甲", session: S2, seq: 0 }), { kind: "new" });
  assertEquals(decidePartner(list, { name: "甲", session: null, seq: 0 }), { kind: "new" });
  assertEquals(decidePartner(list, { name: "甲", session: S2, partnerId: "p9", seq: 0 }), { kind: "new" });
  assertEquals(decidePartner(list, { name: "乙", session: S1, seq: 0 }), { kind: "rename", id: "p1", from: "甲" });
  assertEquals(decidePartner(list, { name: "甲", session: S2, partnerId: "p1", seq: 0 }), { kind: "handoff", id: "p1", from: S1 });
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
