// #2506：啟動設定摘要壞一筆只丟那一筆。以前一個超過 260 字的資料夾就讓資料庫整份不寫、名單照回成功，沒有人知道。
import { assert, assertEquals } from "jsr:@std/assert@1";
import { applyLauncher, jsonbTextBytes, LAUNCHER_BYTES_MAX, sanitizeLauncher } from "./launch.ts";

type P = { id: string; label: string | null; mode?: string };
type L = { profiles: P[]; cwd_allow: string[] };
const run = (raw: unknown) => {
  const reasons: string[] = [];
  return { out: sanitizeLauncher(raw, reasons) as unknown as L, reasons };
};
// 電腦端 bridge/launcher.rs 的 summary() 與終端項目的實際形狀
const claude = { id: "claude", label: "Claude", engine: "claude", mode: "window" };
const terms = [
  { id: "gemini-term", label: "Gemini（asn終端）", engine: "agy", mode: "term" },
  { id: "grok-term", label: "Grok（asn終端）", engine: "grok", mode: "term" },
];
const base = (cwd_allow: unknown[], profiles: unknown[] = [claude]) => ({ profiles, cwd_allow, max_per_hour: 6, launch_model: true });
const user = (i: number) => ({ id: `p${i}`, label: `自訂 ${i}`, engine: "claude", mode: "window" });

Deno.test("#2506 資料夾：超過 260 字、空的、不是字串、收不下的字元只丟那一筆，其餘照存；長度算字元", () => {
  const ok260 = "/專".padEnd(260, "案");
  const emoji = "/" + "😀".repeat(259); // 260 個字元、519 個 UTF-16 單位
  const { out, reasons } = run(base(["/home/u/proj", "/" + "a".repeat(260), ok260, emoji, "", 7, "/a\u0000b", "/a\ud800"]));
  assertEquals(out.cwd_allow, ["/home/u/proj", ok260, emoji]);
  assertEquals(reasons, ["cwd_too_long", "bad_cwd", "bad_cwd", "bad_cwd", "bad_cwd"]);
});

Deno.test("#2506 啟動設定：不是物件、編號不合規只丟那一筆；顯示名照字元截 60，不切出半個表情符號", () => {
  const label = "a".repeat(59) + "😀尾";
  const { out, reasons } = run(base(["/x"], [null, "x", { id: "" }, { id: "i".repeat(41) }, { label: "沒編號" }, { id: "ok", label }, { id: "nul", label: "a\u0000b\ud800" }]));
  assertEquals(out.profiles, [{ id: "ok", label: "a".repeat(59) + "😀" }, { id: "nul", label: "ab" }]);
  assertEquals(reasons, ["profile_not_object", "profile_not_object", "bad_profile_id", "bad_profile_id", "bad_profile_id"]);
});

Deno.test("#2506 超過筆數：啟動設定保住 ASN 附加的終端項目、先丟後面的使用者項目；資料夾丟後面的", () => {
  const { out, reasons } = run(base(Array.from({ length: 52 }, (_, i) => `/d${i}`), [...Array.from({ length: 21 }, (_, i) => user(i)), ...terms]));
  assertEquals(out.profiles.map((p) => p.id), [...Array.from({ length: 18 }, (_, i) => `p${i}`), "gemini-term", "grok-term"]);
  assertEquals(out.cwd_allow.length, 50);
  assertEquals(out.cwd_allow.at(-1), "/d49");
  assertEquals(reasons.filter((r) => r === "too_many_profiles").length, 3);
  assertEquals(reasons.filter((r) => r === "too_many_cwds").length, 2);
});

Deno.test("#2506 整份超過 16000 位元組：從後面丟資料夾到剛好放得下", () => {
  const dirs = Array.from({ length: 50 }, (_, i) => `/home/u/${i}/`.padEnd(200, "專"));
  const { out, reasons } = run({ ...base(dirs), models: [{ vendor: "claude", status: "ok", models: [{ id: "opus", name: "Opus" }] }] });
  assert(out.cwd_allow.length > 0 && out.cwd_allow.length < 50);
  assertEquals(out.cwd_allow, dirs.slice(0, out.cwd_allow.length));
  assertEquals(reasons, Array(50 - out.cwd_allow.length).fill("too_big"));
  const { models: _m, ...counted } = out as L & { models?: unknown };
  assert(jsonbTextBytes(counted) <= LAUNCHER_BYTES_MAX);
  assert(jsonbTextBytes({ ...counted, cwd_allow: dirs.slice(0, out.cwd_allow.length + 1) }) > LAUNCHER_BYTES_MAX);
});

Deno.test("#2506 沒有壞的：輸出與原樣相同、不記任何原因", () => {
  const raw = base(["/home/u/proj", "D:\\工作"], [claude, ...terms]);
  const { out, reasons } = run(raw);
  assertEquals(out, raw as unknown as L);
  assertEquals(reasons, []);
});

Deno.test("#2506 名單回應欄位：有丟才帶 launcher_dropped；資料庫回錯帶 launcher_error；都沒有就是空的", async () => {
  const calls: Record<string, unknown>[] = [];
  const rpc = (reply: { data: unknown; error: unknown }) => (_fn: string, args: Record<string, unknown>) => {
    calls.push(args);
    return Promise.resolve(reply);
  };
  const fine = { data: { ok: true }, error: null };
  assertEquals(await applyLauncher(rpc(fine), "N", base(["/x"])), {});
  assertEquals(await applyLauncher(rpc(fine), "N", null), {});
  assertEquals(await applyLauncher(rpc(fine), "N", base(["/x", "/" + "a".repeat(300)])), { launcher_dropped: { count: 1, reasons: ["cwd_too_long"] } });
  assertEquals((calls.at(-1)!.p_launcher as L).cwd_allow, ["/x"]);
  assertEquals(await applyLauncher(rpc({ data: { error: "bad_request" }, error: null }), "N", base(["/x"])), { launcher_error: "bad_request" });
  assertEquals(await applyLauncher(rpc({ data: null, error: { message: "細節不回給用戶端" } }), "N", base(["/x"])), { launcher_error: "internal" });
  const before = calls.length;
  assertEquals(await applyLauncher(rpc(fine), "N", { profiles: "x" }), null);
  assertEquals(calls.length, before);
});

Deno.test("#2506 守門：relay 的名單分支把這些欄位併進成功回應，不碰名單自己的 dropped", () => {
  const src = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url));
  assert(src.includes("await applyLauncher("));
  assert(src.includes("{ ok: true, count: data.count }), ...launcherExtra });"));
});
