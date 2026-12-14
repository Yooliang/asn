// 夥伴同步名單裡，帶了 partner_id 但格式不對的列：整列丟掉、記在 dropped（日誌看得到），不當成沒帶。
// 當成沒帶的話，這一列會退回用對話編號認人，可能把另一位夥伴的對話搬到別的編號上。沒帶（沒有、null、空字串）才是沒帶。
import { assertEquals } from "jsr:@std/assert@1";
import { handlePartnerSync, parsePartnerSync, type RpcFn } from "./partners.ts";

const S1 = "sess-0001-aaaa";
const S2 = "sess-0002-bbbb";
const GOOD = "p_" + "a".repeat(20);
const BAD_IDS: Array<[string, unknown]> = [
  ["大寫", "p_" + "A".repeat(20)],
  ["太短", "p_" + "a".repeat(19)],
  ["太長", "p_" + "a".repeat(21)],
  ["別的前綴", "t_" + "a".repeat(20)],
  ["不是十六進位", "p_" + "g".repeat(20)],
  ["前後有空白", " " + GOOD],
  ["數字", 7],
  ["布林", false],
  ["物件", {}],
  ["陣列", [GOOD]],
];

Deno.test("partner_id 格式不對的列整列丟掉、記在 dropped；其他列照收", () => {
  for (const [why, bad] of BAD_IDS) {
    const r = parsePartnerSync({ windows: [{ name: "好", session_id: S1, partner_id: GOOD }, { name: "壞", session_id: S2, partner_id: bad }, { name: "沒帶" }] })!;
    assertEquals(r.windows.map((w) => w.name), ["好", "沒帶"], why);
    assertEquals(r.dropped, ["壞"], why);
  }
});

Deno.test("沒帶（沒有、null、空字串）才是沒帶：視窗照收、沒有 partner_id 這個鍵、不算 dropped", () => {
  const r = parsePartnerSync({ windows: [{ name: "甲" }, { name: "乙", partner_id: null }, { name: "丙", partner_id: "" }] })!;
  assertEquals(r.dropped, []);
  assertEquals(r.windows.map((w) => "partner_id" in w), [false, false, false]);
});

Deno.test("被丟掉的那一列不記 released（名字與對話沒有問題，不該讓別位讓出名字）；名字壞的列照舊記", () => {
  const r = parsePartnerSync({ windows: [{ name: "壞編號", session_id: S1, partner_id: "p_" + "A".repeat(20) }, { name: "", session_id: S2 }] })!;
  assertEquals(r.released, [S2]);
  assertEquals(r.dropped, ["壞編號", ""]);
});

Deno.test("handlePartnerSync：壞編號的列不送給資料庫、也不帶 released；回應的 dropped 有它", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const rpc: RpcFn = (_fn, args) => { calls.push(args); return Promise.resolve({ data: { partners: [] }, error: null }); };
  const r = await handlePartnerSync({ rpc }, { id: "T" }, { windows: [{ name: "好", session_id: S1, partner_id: GOOD }, { name: "壞", session_id: S2, partner_id: "p_" + "A".repeat(20) }] });
  assertEquals(r, { status: 200, body: { ok: true, partners: [], dropped: ["壞"] } });
  assertEquals(calls[0].p_windows, [{ name: "好", session_id: S1, engine: null, model: null, partner_id: GOOD }]);
});

Deno.test("整批的編號都壞：沒有一列送給資料庫（資料庫看不到任何合法編號也看不到名單，不會當舊版電腦去用名字認人）", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const rpc: RpcFn = (_fn, args) => { calls.push(args); return Promise.resolve({ data: { partners: [] }, error: null }); };
  const r = await handlePartnerSync({ rpc }, { id: "T" }, { windows: [{ name: "甲", session_id: S1, partner_id: 7 }, { name: "乙", partner_id: "x" }] });
  assertEquals(calls[0].p_windows, []);
  assertEquals((r.body as { dropped: string[] }).dropped, ["甲", "乙"]);
});

Deno.test("保留的寄件名照舊不收也不算 dropped（先於編號檢查）", () => {
  const r = parsePartnerSync({ windows: [{ name: "ASN 通知", partner_id: 7 }, { name: "好" }] }, "T")!;
  assertEquals(r.windows.map((w) => w.name), ["好"]);
  assertEquals(r.dropped, []);
});
