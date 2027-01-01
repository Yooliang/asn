import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handlePermReqAction, parseCreate, parseRisk, PERM_REQ_ACTIONS, PERM_REQ_SIGNED_ACTIONS, type PermReqDeps, RISK_CODES, TEXT_MAX } from "./perm_request.ts";

const H = "a".repeat(64);
const ID = "11111111-2222-3333-4444-555555555555";
const USER = "99999999-2222-3333-4444-555555555555";
const mk = (reply: Record<string, unknown> = {}, error: unknown = null) => {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rung: string[] = [];
  const deps: PermReqDeps = {
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error }); },
    ring: (t) => { rung.push(t); return Promise.resolve(); },
  };
  return { deps, calls, rung };
};
const ok = { window_name: "小乙", prompt_text: "Do you want to proceed?\nrm x", complete: true, options: [{ n: 1, label: "Yes" }, { n: 3, label: "No" }], hash: H };
const me = { id: "wrk9b2" };

Deno.test("資料庫回空值：領取照樣回空清單，不當掉", async () => {
  const m = mk(null as never);
  assertEquals(await handlePermReqAction(m.deps, me, "perm_req_take", {}, null), { status: 200, body: { requests: [], closed: [] } });
});

Deno.test("建立：只留認得的欄位，多餘的丟掉", () => {
  assertEquals(parseCreate({ ...ok, command: "calc.exe", token: "SECRET" }), { ...ok, options_full: null, risk: null, full_len: null });
});

Deno.test("建立：壞參數一律拒絕", () => {
  for (const bad of [
    null, [], { ...ok, window_name: "" }, { ...ok, window_name: "x".repeat(65) }, { ...ok, prompt_text: " " }, { ...ok, prompt_text: "x".repeat(TEXT_MAX + 1) },
    { ...ok, complete: "yes" }, { ...ok, hash: "abc" }, { ...ok, options: "1" }, { ...ok, options: [{ n: 0, label: "x" }] },
    { ...ok, options: [{ n: 10, label: "x" }] }, { ...ok, options: [{ n: 1.5, label: "x" }] }, { ...ok, options: [{ n: 1, label: " " }] },
    { ...ok, options: Array.from({ length: 10 }, (_, i) => ({ n: 1 + i % 9, label: "x" })) },
  ]) {
    assertEquals(parseCreate(bad as never), null, JSON.stringify(bad)?.slice(0, 80));
  }
});

Deno.test("建立：選項可以是空的（多選看得到不能按）", () => {
  assertEquals(parseCreate({ ...ok, options: [] })?.options, []);
});

Deno.test("建立：敲本人其他設備的門鈴，回應不帶內容", async () => {
  const m = mk({ id: ID, expires_at: "t", bell_topics: ["p1", "p2", 5] });
  const r = await handlePermReqAction(m.deps, me, "perm_req_create", ok, null);
  assertEquals(r.status, 200);
  assertEquals(r.body, { id: ID, expires_at: "t" });
  assertEquals(m.rung, ["p1", "p2"]);
  assertEquals(m.calls[0].fn, "asn_relay_perm_req_create");
  assertEquals(m.calls[0].args.p_node, me.id);
});

Deno.test("手機的動作沒簽章一律 403，也不碰資料庫", async () => {
  for (const a of PERM_REQ_SIGNED_ACTIONS) {
    const m = mk();
    const r = await handlePermReqAction(m.deps, me, a, { id: ID, choice_n: 1, hash: H }, null);
    assertEquals(r.status, 403, a);
    assertEquals(m.calls.length, 0, a);
  }
});

Deno.test("決定：只有編號、數字、雜湊；文字欄位不會傳下去", async () => {
  const m = mk({ ok: true, status: "decided" });
  const r = await handlePermReqAction(m.deps, me, "perm_req_decide", { id: ID, choice_n: 1, hash: H, text: "rm -rf /", keys: "y\n" }, USER);
  assertEquals(r.body, { ok: true, status: "decided" });
  assertEquals(m.calls[0].args, { p_actor: me.id, p_signed_user: USER, p_id: ID, p_choice_n: 1, p_hash: H });
});

Deno.test("決定：壞參數不碰資料庫", async () => {
  for (const b of [{ id: "x", choice_n: 1, hash: H }, { id: ID, choice_n: 0, hash: H }, { id: ID, choice_n: 10, hash: H }, { id: ID, choice_n: "1", hash: H }, { id: ID, hash: H }, { id: ID, choice_n: 1, hash: "x" }]) {
    const m = mk();
    assertEquals((await handlePermReqAction(m.deps, me, "perm_req_decide", b, USER)).status, 400, JSON.stringify(b));
    assertEquals(m.calls.length, 0);
  }
});

Deno.test("結果：只收三種狀態", async () => {
  for (const s of ["done", "failed", "cancelled"]) {
    assertEquals((await handlePermReqAction(mk({ ok: true }).deps, me, "perm_req_result", { id: ID, status: s }, null)).status, 200, s);
  }
  assertEquals((await handlePermReqAction(mk().deps, me, "perm_req_result", { id: ID, status: "decided" }, null)).status, 400);
});

Deno.test("領取、列出轉送欄位；資料庫回錯誤碼照實回", async () => {
  const t = await handlePermReqAction(mk({ requests: [1], closed: [2] }).deps, me, "perm_req_take", {}, null);
  assertEquals(t.body, { requests: [1], closed: [2] });
  const l = await handlePermReqAction(mk({ requests: [1], recent: [2] }).deps, me, "perm_req_list", {}, USER);
  assertEquals(l.body, { requests: [1], recent: [2] });
  assertEquals((await handlePermReqAction(mk({ error: "hash_mismatch" }).deps, me, "perm_req_decide", { id: ID, choice_n: 1, hash: H }, USER)).status, 409);
  assertEquals((await handlePermReqAction(mk({}, new Error("x")).deps, me, "perm_req_take", {}, null)).body.error, "internal");
});

Deno.test("動作清單：不認得的回 404；不和 term_req 重疊", async () => {
  assertEquals((await handlePermReqAction(mk().deps, me, "perm_req_send_text", {}, USER)).status, 404);
  for (const a of PERM_REQ_ACTIONS) assertEquals(a.startsWith("perm_req_"), true);
  for (const a of PERM_REQ_SIGNED_ACTIONS) assertEquals(PERM_REQ_ACTIONS.has(a), true);
});

Deno.test("靜靜重發：照樣建立與敲門鈴，不推播，並回說照做了；別的值不算", async () => {
  const m = mk({ id: ID, expires_at: "t", bell_topics: [] });
  const ids: string[] = [];
  const deps = { ...m.deps, onCreated: (id: string) => ids.push(id) };
  const r = await handlePermReqAction(deps, { id: "W" }, "perm_req_create", { ...ok, quiet: true } as never, null);
  assertEquals([r.status, r.body], [200, { id: ID, expires_at: "t", quiet: true }]);
  assertEquals(ids, []);
  for (const quiet of ["true", 1, null, false]) {
    const other = await handlePermReqAction(deps, { id: "W" }, "perm_req_create", { ...ok, quiet } as never, null);
    assertEquals(Object.hasOwn(other.body as object, "quiet"), false);
  }
  assertEquals(ids.length, 4);
});

Deno.test("建立成功（新增一筆）才通知推播一次；busy／錯誤不推", async () => {
  const m = mk({ id: ID, expires_at: "t", bell_topics: [] });
  const ids: string[] = [];
  const deps = { ...m.deps, onCreated: (id: string) => ids.push(id) };
  assertEquals((await handlePermReqAction(deps, { id: "W" }, "perm_req_create", ok as never, null)).status, 200);
  assertEquals(ids, [ID]);
  const busy = mk({ error: "busy" });
  assertEquals((await handlePermReqAction({ ...busy.deps, onCreated: (id: string) => ids.push(id) }, { id: "W" }, "perm_req_create", ok as never, null)).status, 409);
  assertEquals((await handlePermReqAction({ ...m.deps, onCreated: (id: string) => ids.push(id) }, { id: "W" }, "perm_req_create", {} as never, null)).status, 400);
  assertEquals(ids, [ID]);
});

// ---------- #1445：完整選項、危險代碼、截斷前字數 ----------
const full = [{ n: 1, label: "Yes", kind: "allow_once" }, { n: 2, label: "Yes, and don't ask again", kind: "allow_always" }, { n: 3, label: "No", kind: "deny" }];

Deno.test("#1445 建立：完整選項、危險代碼照收；種類不認得當 allow_always（要按住）；字數只收整數", () => {
  const c = parseCreate({ ...ok, options_full: full, risk: { codes: ["delete_recursive"], uncertain: false }, full_len: 120 })!;
  assertEquals(c.options_full, full);
  assertEquals(c.risk, { codes: ["delete_recursive"], uncertain: false });
  assertEquals(c.full_len, 120);
  assertEquals(parseCreate({ ...ok, options_full: [{ ...full[0], kind: "trust_me" }, full[2]] })!.options_full![0].kind, "allow_always", "不認得的種類往安全那邊倒：要按住");
  for (const bad of [
    { ...ok, options_full: [] }, { ...ok, options_full: "x" }, { ...ok, options_full: [full[0], full[0]] }, { ...ok, options_full: [{ n: 0, label: "x", kind: "deny" }] },
    { ...ok, options_full: [full[0]] }, // 舊選項的 3 不在完整選項裡
    { ...ok, options_full: full, full_len: -1 }, { ...ok, options_full: full, full_len: 1.5 },
  ]) assertEquals(parseCreate(bad as never), null, JSON.stringify(bad).slice(0, 80));
});

Deno.test("#1445 危險代碼：白名單以外的丟掉並標 uncertain，不整筆拒收；最多 8 個、不重複；壞格式當看不出全貌", () => {
  assertEquals(RISK_CODES.length, 8);
  assertEquals(parseRisk({ codes: ["git_destructive", "new_code_2027"], uncertain: false }), { codes: ["git_destructive"], uncertain: true });
  assertEquals(parseRisk({ codes: ["privilege", "privilege"], uncertain: true }), { codes: ["privilege"], uncertain: true });
  assertEquals(parseRisk({ codes: "rm" }), { codes: [], uncertain: true });
  assertEquals(parseRisk(null), { codes: [], uncertain: true });
  assertEquals(parseRisk({ codes: [], uncertain: false }), { codes: [], uncertain: false });
  assertEquals(parseCreate({ ...ok, options_full: full, risk: { codes: ["SAFE"] } })!.risk, { codes: [], uncertain: true }, "夥伴想塞「安全」也只會變成更小心");
});

Deno.test("#1445 建立：新欄位帶給資料庫的九個參數版本（舊格式就是 null）", async () => {
  const m = mk({ id: ID, expires_at: "t", bell_topics: [] });
  await handlePermReqAction(m.deps, me, "perm_req_create", { ...ok, options_full: full, risk: { codes: [], uncertain: true }, full_len: 9 }, null);
  assertEquals([m.calls[0].args.p_options_full, m.calls[0].args.p_risk, m.calls[0].args.p_full_len], [full, { codes: [], uncertain: true }, 9]);
  const o = mk({ id: ID, expires_at: "t", bell_topics: [] });
  await handlePermReqAction(o.deps, me, "perm_req_create", ok, null);
  assertEquals([o.calls[0].args.p_options_full, o.calls[0].args.p_risk, o.calls[0].args.p_full_len], [null, null, null]);
});

Deno.test("#3867 建立：開窗編號格式不合只丟那一欄、種類不認得整則拒絕", () => {
  const lid = "00000000-0000-4000-8000-000000000001";
  assertEquals(parseCreate({ ...ok, launch_id: lid, ask_kind: "window" })?.launch_id, lid);
  assertEquals(parseCreate({ ...ok, launch_id: lid, ask_kind: "login" })?.ask_kind, "login");
  for (const bad of ["", "abc", 7, null]) assertEquals("launch_id" in (parseCreate({ ...ok, launch_id: bad }) ?? { launch_id: 1 }), false);
  for (const bad of ["Window", "bogus", "", 1]) assertEquals(parseCreate({ ...ok, ask_kind: bad }), null);
  assertEquals("ask_kind" in (parseCreate(ok) ?? { ask_kind: 1 }), false);
});

Deno.test("#3867 建立：新欄位有才傳給資料庫；閘門住的請求（gated）不發推播", async () => {
  const lid = "00000000-0000-4000-8000-000000000001";
  const pushed: string[] = [];
  const m = mk({ id: ID, expires_at: "t", bell_topics: [], gated: true });
  m.deps.onCreated = (id) => pushed.push(id);
  assertEquals((await handlePermReqAction(m.deps, me, "perm_req_create", { ...ok, launch_id: lid, ask_kind: "window" }, null)).status, 200);
  assertEquals([m.calls[0].args.p_launch_id, m.calls[0].args.p_ask_kind, pushed], [lid, "window", []]);
  const plain = mk({ id: ID, expires_at: "t", bell_topics: [] });
  plain.deps.onCreated = (id) => pushed.push(id);
  await handlePermReqAction(plain.deps, me, "perm_req_create", ok, null);
  assertEquals(["p_launch_id" in plain.calls[0].args, "p_ask_kind" in plain.calls[0].args, pushed], [false, false, [ID]]);
});

Deno.test("#8930 解讀：電腦補在自己建的那一筆，只留認得的欄位；不用使用者簽章", async () => {
  const reading = { plain: "它要刪檔", options: [{ n: 1, plain: "刪" }, { n: 3, plain: "不刪" }] };
  const m = mk({ ok: true });
  const extra = { ...reading, press: 1, options: reading.options.map((o) => ({ ...o, key: "Enter" })) };
  assertEquals(await handlePermReqAction(m.deps, me, "perm_req_reading", { id: ID, hash: H, reading: extra }, null), { status: 200, body: { ok: true } });
  assertEquals(m.calls, [{ fn: "asn_relay_perm_req_reading", args: { p_node: me.id, p_id: ID, p_hash: H, p_reading: reading } }]);
  assertEquals([PERM_REQ_ACTIONS.has("perm_req_reading"), PERM_REQ_SIGNED_ACTIONS.has("perm_req_reading")], [true, false]);
});

Deno.test("#8930 解讀：格式不對一律不收，不碰資料庫", async () => {
  const m = mk({ ok: true });
  const good = { plain: "它要刪檔", options: [{ n: 1, plain: "刪" }] };
  for (const reading of [null, "x", [], { options: [] }, { ...good, plain: " " }, { ...good, plain: "長".repeat(201) }, { ...good, plain: "a\u001b[31m" }, { ...good, options: null }, { ...good, options: [{ n: 0, plain: "刪" }] }, { ...good, options: [{ n: 1 }] }, { ...good, options: [good.options[0], good.options[0]] }]) {
    assertEquals((await handlePermReqAction(m.deps, me, "perm_req_reading", { id: ID, hash: H, reading }, null)).status, 400, JSON.stringify(reading)?.slice(0, 60));
  }
  for (const bad of [{ id: "x", hash: H }, { id: ID, hash: "x" }]) assertEquals((await handlePermReqAction(m.deps, me, "perm_req_reading", { ...bad, reading: good }, null)).status, 400);
  assertEquals(m.calls, []);
});

Deno.test("#6449 建立：要打字的、按完要接著說的另外標在同一筆；格式不對的那幾項略過，框照樣建", async () => {
  const typed = [{ n: 3, label: "Type your answer here" }];
  const m = mk({ id: ID, expires_at: "t", bell_topics: ["bell"] });
  const extra = { options_typed: [...typed, { n: 0, label: "a" }, { n: 4 }, { n: 5, label: " " }, null], tells_after: [2, "x", 99] };
  assertEquals((await handlePermReqAction(m.deps, me, "perm_req_create", { ...ok, ...extra }, null)).status, 200);
  assertEquals(m.calls.map((c) => c.fn), ["asn_relay_perm_req_create", "asn_relay_perm_req_marks"]);
  assertEquals(m.calls[1].args, { p_node: me.id, p_id: ID, p_hash: H, p_marks: { typed, tells: [2] } });
  const rough = mk({ id: ID, expires_at: "t", bell_topics: [] });
  await handlePermReqAction(rough.deps, me, "perm_req_create", { ...ok, options_typed: Array.from({ length: 12 }, () => ({ n: 3, label: "Type\u001b here" })) }, null);
  const marks = rough.calls[1].args.p_marks as { typed: { label: string }[] };
  assertEquals([marks.typed.length, marks.typed[0].label], [9, "Type  here"]);
  for (const none of [{}, { options_typed: null, tells_after: 3 }, { options_typed: [], tells_after: [] }]) {
    const plain = mk({ id: ID, expires_at: "t", bell_topics: [] });
    await handlePermReqAction(plain.deps, me, "perm_req_create", { ...ok, ...none }, null);
    assertEquals(plain.calls.length, 1, JSON.stringify(none));
  }
});
