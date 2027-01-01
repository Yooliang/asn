// #2353 第②階段：電腦端（Rust）送出的 models wire 樣本，丟進真的 Edge 整理函式，一筆都不能被丟或改。
// 樣本與 Rust 測試共用 shared/test-vectors/launcher-models-wire.json（Rust 端斷言序列化結果與它逐字相同）。
import { assertEquals } from "jsr:@std/assert@1";
import { MODELS_MAX_BYTES, sanitizeLauncher, sanitizeModels } from "./launch.ts";

const WIRE = JSON.parse(
  Deno.readTextFileSync(new URL("../../../shared/test-vectors/launcher-models-wire.json", import.meta.url)),
);
const models = WIRE.models;

Deno.test("wire 樣本：真的 sanitizeModels 整理後與原值深度相等（Edge 一筆都不丟）", () => {
  assertEquals(models.length, 4);
  assertEquals(sanitizeModels(models), models);
});

// 最大量樣本（Rust 在八家、每家塞滿、id 100 字、顯示名 80 字，經回報上限後的真輸出）：一筆都不能被丟，也不能超過上限
const MAX = JSON.parse(
  Deno.readTextFileSync(new URL("../../../shared/test-vectors/launcher-models-wire-max.json", import.meta.url)),
).models;

Deno.test("wire 最大量：真的 sanitizeModels 整理後與原值深度相等，一筆不丟，且緊湊 JSON 沒超過 24000 位元組", () => {
  assertEquals(MAX.length, 8);
  const total = MAX.reduce((n: number, e: { models: unknown[] }) => n + e.models.length, 0);
  assertEquals(total > 100, true);
  const bytes = new TextEncoder().encode(JSON.stringify(MAX)).length;
  assertEquals(bytes <= MODELS_MAX_BYTES && bytes > 23000, true, `bytes=${bytes}`);
  const out = sanitizeModels(MAX) as { models: unknown[] }[];
  assertEquals(out, MAX);
  assertEquals(out.reduce((n, e) => n + e.models.length, 0), total, "每一筆型號都在");
});

Deno.test("wire 最大量：包進完整 launcher 經 sanitizeLauncher，launcher.models 與原值深度相等（整份沒被丟）", () => {
  const out = sanitizeLauncher({ profiles: [{ id: "claude", label: "Claude" }], cwd_allow: ["C:/x"], models: MAX }) as Record<string, unknown>;
  assertEquals(out.models, MAX);
});

Deno.test("wire 樣本：包進完整 launcher 經 sanitizeLauncher，launcher.models 與原值深度相等", () => {
  const out = sanitizeLauncher({ profiles: [{ id: "claude", label: "Claude" }], cwd_allow: ["C:/x"], models }) as Record<string, unknown>;
  assertEquals(out.models, models);
});

Deno.test("#1917 launch_model_vendors：只留合格的廠商代號；不是清單就不進摘要（讀的人當成舊版）", () => {
  const base = { profiles: [{ id: "claude", label: "Claude" }], cwd_allow: ["C:/x"], launch_model: true };
  const get = (v: unknown) => sanitizeLauncher({ ...base, launch_model_vendors: v } as never) as Record<string, unknown>;
  assertEquals(get(["claude", "grok"]).launch_model_vendors, ["claude", "grok"]);
  assertEquals(get(["claude", 1, "Grok", "a b", "x".repeat(17), null]).launch_model_vendors, ["claude"]);
  assertEquals(get([]).launch_model_vendors, []);
  assertEquals((get(Array(30).fill("claude")).launch_model_vendors as string[]).length, 12);
  for (const v of ["claude", true, {}, null, undefined]) assertEquals("launch_model_vendors" in get(v), false, JSON.stringify(v));
});

Deno.test("launch_model 旗標：只收布林值 true／false，其他型別與沒給的都不進摘要", () => {
  const base = { profiles: [{ id: "claude", label: "Claude" }], cwd_allow: ["C:/x"] };
  const get = (v: unknown) => sanitizeLauncher({ ...base, launch_model: v } as never) as Record<string, unknown>;
  assertEquals(get(true).launch_model, true);
  assertEquals(get(false).launch_model, false);
  for (const v of ["true", 1, 0, null, {}, [], "yes"]) assertEquals("launch_model" in get(v), false, JSON.stringify(v));
  assertEquals("launch_model" in (sanitizeLauncher(base as never) as Record<string, unknown>), false);
});

Deno.test("#6996 efforts：只留清單裡那幾個型號的檔位，怪字丟掉、最多 12 檔；一個都沒有就不帶這個欄位", () => {
  const list = [{ id: "gpt-6-luna", name: "Luna" }, { id: "gpt-5.5", name: "GPT-5.5" }];
  const get = (efforts: unknown) => (sanitizeModels([{ vendor: "codex", status: "ok", efforts, models: list }]) as Record<string, unknown>[])[0];
  assertEquals(get({ "gpt-6-luna": ["low", "Bad One", 3, "max"], "gpt-9": ["low"], "gpt-5.5": "low" }).efforts, { "gpt-6-luna": ["low", "max"] });
  assertEquals((get({ "gpt-5.5": Array(20).fill("low") }).efforts as Record<string, string[]>)["gpt-5.5"].length, 12);
  for (const v of [undefined, null, [], "x", {}, { "gpt-5.5": [] }, { toString: ["low"] }]) {
    assertEquals(get(v), { vendor: "codex", status: "ok", models: list }, JSON.stringify(v));
  }
});

Deno.test("#1918 每個開法的登入狀態：只收 in、out、unknown，別的值丟掉、開法照留", () => {
  const profiles = ["in", "out", "unknown", "maybe", 1, null, undefined].map((login, i) => ({ id: `p${i}`, label: "x", login }));
  const out = sanitizeLauncher({ profiles, cwd_allow: ["C:/x"] } as never) as { profiles: Record<string, unknown>[] };
  assertEquals(out.profiles.map((p) => p.login), ["in", "out", "unknown", undefined, undefined, undefined, undefined]);
  assertEquals(out.profiles.length, 7);
});
