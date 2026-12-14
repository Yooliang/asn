import { assert, assertEquals } from "jsr:@std/assert@1";
import { BATCH_RULES, BATCH_SITES } from "./batch_actions.ts";

// #2505 守門：後台每一處「吃陣列」的檢查都要登記在 batch_actions.ts，寫明壞一筆時怎麼處理。
// 新增一處沒登記就紅；登記了但原始碼已經沒有也紅（不留過期的登記）。

const ROOT = new URL("../", import.meta.url); // supabase/functions/

function walk(dir: URL, out: string[] = [], rel = ""): string[] {
  for (const e of Deno.readDirSync(dir)) {
    const next = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
    const r = rel + e.name;
    if (e.isDirectory) walk(next, out, r + "/");
    else if (e.name.endsWith(".ts") && !e.name.endsWith("_test.ts") && r !== "_shared/batch_actions.ts") out.push(r);
  }
  return out;
}

// 只認「!Array.isArray(…)」；排除「typeof x === "object" && !Array.isArray(x)」這種判斷是不是物件的寫法與註解行
const OBJECT_GUARD = /typeof [\w.]+ === "object"/;
const NOT_ARRAY = /!Array\.isArray\(([^)]+)\)/g;

export function scanSources(): Map<string, number> {
  const found = new Map<string, number>();
  for (const f of walk(ROOT)) {
    const text = Deno.readTextFileSync(new URL(f, ROOT));
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) continue;
      if (OBJECT_GUARD.test(line)) continue;
      for (const m of line.matchAll(NOT_ARRAY)) {
        const key = `${f}\u0000!Array.isArray(${m[1]})`;
        found.set(key, (found.get(key) ?? 0) + 1);
      }
    }
  }
  return found;
}

export function registered(): Map<string, number> {
  const reg = new Map<string, number>();
  for (const s of BATCH_SITES) {
    const key = `${s.file}\u0000${s.expr}`;
    reg.set(key, (reg.get(key) ?? 0) + s.times);
  }
  return reg;
}

const show = (k: string) => k.replace("\u0000", "  ");

Deno.test("守門：原始碼裡每一處吃陣列的檢查都登記在 batch_actions.ts（新增沒登記＝紅）", () => {
  const found = scanSources();
  const reg = registered();
  const missing = [...found].filter(([k, n]) => (reg.get(k) ?? 0) < n).map(([k, n]) => `${show(k)}（原始碼 ${n} 處，登記 ${reg.get(k) ?? 0}）`);
  assertEquals(missing, [], "有吃陣列的檢查沒登記：到 supabase/functions/_shared/batch_actions.ts 補一列，寫明壞一筆時是 drop_one／whole_batch／keep_whole／single_request／read_only／not_input");
});

Deno.test("守門：登記的每一列在原始碼裡都找得到（不留過期的登記）", () => {
  const found = scanSources();
  const reg = registered();
  const stale = [...reg].filter(([k, n]) => (found.get(k) ?? 0) !== n).map(([k, n]) => `${show(k)}（登記 ${n}，原始碼 ${found.get(k) ?? 0}）`);
  assertEquals(stale, []);
});

Deno.test("守門：每一列都寫明壞一筆時的處理（rule 合法、說明不空），對外動作名在原始碼裡找得到", () => {
  const sources = walk(ROOT).map((f) => Deno.readTextFileSync(new URL(f, ROOT))).join("\n");
  for (const s of BATCH_SITES) {
    assert((BATCH_RULES as readonly string[]).includes(s.rule), `${s.file} ${s.expr}：rule ${s.rule} 不合法`);
    assert(s.note.trim().length > 0 && s.label.trim().length > 0, `${s.file} ${s.expr}：要寫 label 與 note`);
    assert(Number.isInteger(s.times) && s.times >= 1, `${s.file} ${s.expr}：times`);
    if (s.action !== null) assert(sources.includes(`"${s.action}"`), `${s.file}：找不到動作名 ${s.action}`);
  }
});

Deno.test("守門：夥伴編號同步與名單都已經是「只丟壞的那一筆」；整批拒絕的缺口照實登記", () => {
  const rule = (action: string) => BATCH_SITES.filter((s) => s.action === action).map((s) => s.rule);
  assert(rule("partner_sync").every((r) => r === "drop_one") && rule("partner_sync").length > 0);
  assert(rule("roster").includes("drop_one"));
  assert(rule("mux_resume_notice").every((r) => r === "drop_one") && rule("mux_resume_notice").length > 0, "mux_resume_notice 已改成只丟壞的那一個名字（#2506）");
  assert(rule("acct_report").every((r) => r === "drop_one") && rule("acct_report").length > 0, "acct_report 已改成只丟壞的那一個帳號（#2510）");
  assert(rule("read_sync").includes("drop_one") && !rule("read_sync").includes("whole_batch"), "read_sync 已改成只丟壞的那一筆（#2511）");
  assert(rule("usage_report").includes("drop_one") && !rule("usage_report").includes("whole_batch"), "usage_report 已改成只丟壞的那一列（#2512）");
});

Deno.test("守門：設備回報類（有 action）還是整批拒絕的，說明要標「整批拒絕，待改」並附單號", () => {
  // 改好一個就把那列改成 drop_one，這裡自動不再要求它；新增的整批拒絕設備回報也要附單號
  const pending = BATCH_SITES.filter((s) => s.rule === "whole_batch" && ["read_sync", "usage_report", "mux_resume_notice"].includes(s.action ?? ""));
  for (const s of pending) assert(/^整批拒絕，待改 #\d+：/.test(s.note), `${s.action} 的說明要以「整批拒絕，待改 #單號：」開頭，實際：${s.note}`);
});

Deno.test("#2506 守門：剩下幾類都評估完了：沒有待改的整批拒絕；刻意整批的要寫理由與單號", () => {
  const rules = (file: string) => BATCH_SITES.filter((s) => s.file === file).map((s) => s.rule);
  assertEquals(BATCH_SITES.filter((s) => s.rule === "whole_batch").map((s) => s.label), []);
  for (const s of BATCH_SITES.filter((s) => s.rule === "keep_whole")) assert(/^評估後維持（#\d+）：/.test(s.note), `${s.label} 的說明要以「評估後維持（#單號）：」開頭`);
  assertEquals(BATCH_SITES.filter((s) => s.action === "ack").map((s) => s.rule), ["keep_whole", "keep_whole"]);
  assertEquals(rules("_shared/account.ts"), ["keep_whole"]);
  assertEquals(rules("_shared/groups.ts"), ["keep_whole"]);
  assertEquals(rules("_shared/site_write.ts"), ["single_request", "single_request"]);
  assert(BATCH_SITES.filter((s) => s.label.startsWith("啟動設定摘要")).every((s) => s.rule === "drop_one"));
});
