import { assert, assertEquals } from "jsr:@std/assert@1";
import { acceptedRosterAgents, rosterAllDropped } from "./roster.ts";

// #2498：資料庫丟掉不合規條目後，Edge 的改名與自動入群只能用資料庫收下的條目
const A = { name: "甲" }, B = { name: "乙" }, C = { name: "丙" };

Deno.test("acceptedRosterAgents：全收下（沒有 dropped）＝原樣", () => {
  const l = [A, B, C];
  assertEquals(acceptedRosterAgents(l, []), [A, B, C]);
});

Deno.test("acceptedRosterAgents：部分丟＝只留收下的", () => {
  assertEquals(acceptedRosterAgents([A, B, C], ["乙"]), [A, C]);
});

Deno.test("acceptedRosterAgents：全部丟＝空；名字超過 80 字照 80 字比對", () => {
  assertEquals(acceptedRosterAgents([A, B], ["甲", "乙"]), []);
  const long = { name: "x".repeat(200) };
  assertEquals(acceptedRosterAgents([long, A], ["x".repeat(80)]), [A]);
});

Deno.test("acceptedRosterAgents：空陣列＝空；名字不是字串的條目不被當成丟掉", () => {
  assertEquals(acceptedRosterAgents([], ["甲"]), []);
  const odd = { name: 5 };
  assertEquals(acceptedRosterAgents([odd, A], ["甲"]), [odd]);
});

Deno.test("rosterAllDropped：只有「上傳不空、有丟、count 0」才算全部不合規", () => {
  assertEquals(rosterAllDropped(2, ["a", "b"], 0), true);
  assertEquals(rosterAllDropped(0, [], 0), false); // 使用者真的清空名單
  assertEquals(rosterAllDropped(2, ["a"], 1), false); // 部分丟
  assertEquals(rosterAllDropped(2, [], 2), false); // 沒丟
  assertEquals(rosterAllDropped(2, [], 0), false); // 舊資料庫沒有 dropped：行為與以前相同
});

Deno.test("relay/index.ts：全部不合規跳過改名與自動入群；部分不合規只傳收下的", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const start = src.indexOf("const dropped = rosterDropped(data)");
  const end = src.indexOf("dropped.length ? { ok: true, count: data.count, dropped }");
  assert(start > 0 && end > start);
  const blk = src.slice(start, end);
  const guard = blk.indexOf("if (!rosterAllDropped(agents.length, dropped, data.count))");
  assert(guard > 0, "全部不合規時要跳過");
  const rename = blk.indexOf("renamesFromRoster(acceptedRosterAgents(b.agents, dropped), me.id)");
  const auto = blk.indexOf("syncNodeAuto(roomDeps(), me.id, acceptedRosterAgents(agents, dropped)");
  assert(rename > guard && auto > guard, "改名與自動入群都在 guard 裡、都只用收下的條目");
  assert(!blk.includes("renamesFromRoster(b.agents"), "不能再用上傳的全部名字改名");
  assert(!/syncNodeAuto\(roomDeps\(\), me\.id, agents\.map/.test(blk), "不能再用上傳的全部名字自動入群");
});
