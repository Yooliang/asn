import { assertEquals } from "jsr:@std/assert@1";
import { normalizeRosterAgents } from "./roster.ts";

Deno.test("roster：engine 合法就帶著，沒帶或格式不對＝null；多餘欄位丟掉", () => {
  const out = normalizeRosterAgents([
    { name: "Gemini", status: "idle", cwd_label: "工作者", engine: "gemini", pid: 123, secret: "x" },
    { name: "H-Irori-2", status: "busy" },
    { name: "A", engine: "Gemini" }, // 大寫不合格式
    { name: "B", engine: "x".repeat(21) }, // 太長
    { name: "C", engine: 5 },
    { name: "D", engine: "codex" },
  ]);
  assertEquals(out.map((a) => a.engine), ["gemini", null, null, null, null, "codex"]);
  assertEquals(out[0], { name: "Gemini", status: "idle", cwd_label: "工作者", engine: "gemini", detail: null, context_pct: null, context_used: null, context_limit: null, mod_loaded: null, kind: "window", receivable: true, model: null, hidden: null, active_at: null, elevated: null });
  assertEquals(out[1], { name: "H-Irori-2", status: "busy", cwd_label: null, engine: null, detail: null, context_pct: null, context_used: null, context_limit: null, mod_loaded: null, kind: "window", receivable: true, model: null, hidden: null, active_at: null, elevated: null });
});

Deno.test("roster：detail 選填，字串才收、去頭尾空白、截 80 字；非字串或空白＝null（舊版機器橋沒帶也不壞）", () => {
  const out = normalizeRosterAgents([
    { name: "A", detail: "  背景工作 2 件  " },
    { name: "B", detail: "問".repeat(200) },
    { name: "C", detail: "   " },
    { name: "D", detail: 5 },
    { name: "E" },
  ]);
  assertEquals(out.map((a) => a.detail), ["背景工作 2 件", "問".repeat(80), null, null, null]);
});

Deno.test("roster：context_pct 選填，0～100 的數字才收（四捨五入）；其餘＝null", () => {
  const out = normalizeRosterAgents([
    { name: "A", context_pct: 85 },
    { name: "B", context_pct: 92.6 },
    { name: "C", context_pct: -1 },
    { name: "D", context_pct: 101 },
    { name: "E", context_pct: "80" },
    { name: "F" },
    { name: "G", context_pct: 0 },
  ]);
  assertEquals(out.map((a) => a.context_pct), [85, 93, null, null, null, null, 0]);
});

Deno.test("roster：context_used／context_limit 只收合格整數，其餘＝null", () => {
  const out = normalizeRosterAgents([
    { name: "A", context_used: 112000, context_limit: 400000 },
    { name: "B", context_used: -1, context_limit: 0 },
    { name: "C", context_used: 1.5, context_limit: "400000" },
    { name: "D" },
  ]);
  assertEquals(out.map((a) => [a.context_used, a.context_limit]), [[112000, 400000], [null, null], [null, null], [null, null]]);
});

Deno.test("roster #2760：已用或上限帶了但不收（超過上限、不是整數、負數、上限為 0），百分比也不收，三欄一起空", () => {
  const out = normalizeRosterAgents([
    { name: "A", context_pct: 100, context_used: 100000001, context_limit: 200000 },
    { name: "B", context_pct: 50, context_used: 100000, context_limit: 100000001 },
    { name: "C", context_pct: 50, context_used: 1.5, context_limit: 200000 },
    { name: "D", context_pct: 50, context_used: 100000, context_limit: 0 },
    { name: "E", context_pct: 50, context_used: "100000", context_limit: 200000 },
    { name: "J", context_pct: 50, context_used: -1, context_limit: 200000 },
    { name: "K", context_pct: 50, context_limit: 0 },
    { name: "F", context_pct: 50, context_used: 100000000, context_limit: 100000000 },
    { name: "G", context_pct: 93 },
    { name: "H", context_pct: 93, context_used: null, context_limit: null },
    { name: "I", context_pct: 40, context_used: 80000 },
  ]);
  assertEquals(out.map((a) => [a.context_pct, a.context_used, a.context_limit]), [
    [null, null, null],
    [null, null, null],
    [null, null, null],
    [null, null, null],
    [null, null, null],
    [null, null, null],
    [null, null, null],
    [50, 100000000, 100000000],
    [93, null, null],
    [93, null, null],
    [40, 80000, null],
  ]);
});

Deno.test("roster：kind／receivable／model 選填；舊版不帶＝window／true／null，壞值也當預設", () => {
  const out = normalizeRosterAgents([
    { name: "A", kind: "service", receivable: false, model: " claude-opus-4 " },
    { name: "B" },
    { name: "C", kind: "BAD KIND", receivable: "no", model: 5 },
    { name: "D", kind: 7, receivable: null, model: "   " },
    { name: "E", model: "m".repeat(200) },
  ]);
  assertEquals(out.map((a) => a.kind), ["service", "window", "window", "window", "window"]);
  assertEquals(out.map((a) => a.receivable), [false, true, true, true, true]);
  assertEquals(out.map((a) => a.model), ["claude-opus-4", null, null, null, "m".repeat(60)]);
});

Deno.test("roster：mod_loaded 選填，只收布林；其餘＝null", () => {
  const out = normalizeRosterAgents([{ name: "A", mod_loaded: true }, { name: "B", mod_loaded: false }, { name: "C", mod_loaded: "true" }, { name: "D", mod_loaded: 1 }, { name: "E" }]);
  assertEquals(out.map((a) => a.mod_loaded), [true, false, null, null, null]);
});

Deno.test("roster：hidden 選填，只收布林；舊版不帶或壞值＝null（前景／背景只代表視窗隱藏與否）", () => {
  const out = normalizeRosterAgents([{ name: "A", hidden: true }, { name: "B", hidden: false }, { name: "C" }, { name: "D", hidden: "yes" }, { name: "E", hidden: 1 }]);
  assertEquals(out.map((a) => a.hidden), [true, false, null, null, null]);
});

Deno.test("roster：active_at 選填（E2 #397），只收正整數毫秒；舊版不帶或壞值＝null", () => {
  const out = normalizeRosterAgents([{ name: "A", active_at: 1761631200000 }, { name: "B" }, { name: "C", active_at: "1761631200000" }, { name: "D", active_at: -5 }, { name: "E", active_at: 1.5 }, { name: "F", active_at: 1e300 }]);
  assertEquals(out.map((a) => a.active_at), [1761631200000, null, null, null, null, null]);
});

Deno.test("elevated（#1634）：只收布林 true；false、字串、數字、物件、沒帶一律 null；舊用戶端不帶也不壞", () => {
  const out = normalizeRosterAgents([
    { name: "A", elevated: true }, { name: "B", elevated: false }, { name: "C", elevated: "true" }, { name: "D", elevated: 1 },
    { name: "E", elevated: { x: 1 } }, { name: "F" }, { name: "G", elevated: null }, { name: "H", elevated: [true] },
  ]);
  assertEquals(out.map((a) => a.elevated), [true, null, null, null, null, null, null, null]);
  assertEquals(out.map((a) => a.name), ["A", "B", "C", "D", "E", "F", "G", "H"], "名單本身不受影響");
});

Deno.test("partner_id（#2479 看終端）：電腦宣告的編號（p_ 加 20 個小寫十六進位字元）才轉送；其餘不帶這個鍵，舊版橋的名單逐字不變", () => {
  const id = "p_0123456789abcdef0123";
  const out = normalizeRosterAgents([
    { name: "A", partner_id: id }, { name: "B" }, { name: "C", partner_id: "t_abc123" }, { name: "D", partner_id: id.toUpperCase() },
    { name: "E", partner_id: 5 }, { name: "F", partner_id: id + "0" }, { name: "G", partner_id: null }, { name: "H", partner_id: ` ${id}` },
  ]);
  assertEquals(out.map((a) => a.partner_id), [id, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  assertEquals(out.map((a) => "partner_id" in a), [true, false, false, false, false, false, false, false], "沒宣告就沒有這個鍵");
  assertEquals(out.map((a) => a.name), ["A", "B", "C", "D", "E", "F", "G", "H"], "名單本身不受影響");
});

Deno.test("state_source（#6339）：小寫英數與連字號、20 字以內的字串才轉送，鍵對不對由資料庫照契約判斷；其餘不帶這個鍵，舊版橋的名單逐字不變", () => {
  const out = normalizeRosterAgents([
    { name: "A", state_source: "codex-app-server" }, { name: "B" }, { name: "C", state_source: "Codex-App-Server" }, { name: "D", state_source: 5 },
    { name: "E", state_source: "x".repeat(21) }, { name: "F", state_source: null }, { name: "G", state_source: " codex-app-server" }, { name: "H", state_source: "not-a-source" },
  ]);
  assertEquals(out.map((a) => a.state_source), ["codex-app-server", undefined, undefined, undefined, undefined, undefined, undefined, "not-a-source"]);
  assertEquals(out.map((a) => "state_source" in a), [true, false, false, false, false, false, false, true], "格式不對就沒有這個鍵");
  assertEquals(out.map((a) => a.name), ["A", "B", "C", "D", "E", "F", "G", "H"], "名單本身不受影響");
});

Deno.test("progress_at（#7006）：正整數才轉送，太離譜的時間由資料庫擋；其餘不帶這個鍵，舊版橋的名單逐字不變", () => {
  const at = 1_800_000_000_000;
  const out = normalizeRosterAgents([
    { name: "A", progress_at: at }, { name: "B" }, { name: "C", progress_at: String(at) }, { name: "D", progress_at: 0 },
    { name: "E", progress_at: -1 }, { name: "F", progress_at: at + 0.5 }, { name: "G", progress_at: null }, { name: "H", progress_at: Number.MAX_SAFE_INTEGER + 2 },
  ]);
  assertEquals(out.map((a) => a.progress_at), [at, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  assertEquals(out.map((a) => "progress_at" in a), [true, false, false, false, false, false, false, false], "格式不對就沒有這個鍵");
  assertEquals(out.map((a) => a.name), ["A", "B", "C", "D", "E", "F", "G", "H"], "名單本身不受影響");
});
