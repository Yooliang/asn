// #1752（接 #931／#1126）整條路的守門：Rust 端送出的摘要 → 後台 sanitizeLauncher → 畫面 remoteModelRows。
// 以前兩段各測各的：畫面的測試自己造帶 mode: 'term' 的假資料，後台把 mode 丟掉，所以畫面的過濾在真實資料上永遠不觸發。
// 這支把兩段接起來，輸入的形狀由 app/src-tauri/src/bridge/launcher.rs 的 TERM_PROFILES 與 summary() 讀出來，不手寫一份剛好會過的資料。
import { assert, assertEquals } from "jsr:@std/assert@1";
import { launchErrorText as backendErrorText, sanitizeLauncher } from "./launch.ts";
// @ts-ignore
import { remoteModelRows, remoteTermProfile } from "../../../app/ui/lib/partner/partner-launch-ui.mjs";
// @ts-ignore
import { isTermProfile } from "../../../app/ui/lib/launch/model-catalog.mjs";
// @ts-ignore
import { NARROW_RE, NONE_TEXT, modelState } from "../../../app/ui/lib/launch/remote-models.mjs";
// @ts-ignore
import { launchModelView, remoteLaunchModelChoice } from "../../../app/ui/lib/launch/remote-launch-models.mjs";
// @ts-ignore
import { CODE_TEXT as phoneErrorText, launchErrorText as phoneLaunchErrorText } from "../../../app/ui/lib/mobile/mobile-launch.mjs";

const LAUNCHER_RS = new URL("../../../app/src-tauri/src/bridge/launcher.rs", import.meta.url);

type P = Record<string, unknown>;

function rustFiles(dir: URL): string[] {
  return [...Deno.readDirSync(dir)].flatMap((e) => e.isDirectory ? rustFiles(new URL(`${e.name}/`, dir)) : e.name.endsWith(".rs") ? [Deno.readTextFileSync(new URL(e.name, dir))] : []);
}

function termProfilesFromRust(src: string): { id: string; label: string; engine: string }[] {
  assert(/by_asn_terminal_id|asn_terminal_id/.test(src), "launcher.rs 不再向介面問 asn終端：這支守門測試要跟著 Rust 端的形狀走");
  const vendors = new URL("../../../app/src-tauri/src/vendors/", import.meta.url);
  const adapter = Deno.readTextFileSync(new URL("adapter.rs", vendors));
  const listed = [...(adapter.match(/pub const ADAPTERS[^=]*=\s*\[([^\]]*)\];/)?.[1] ?? "").matchAll(/&(\w+)/g)].map((m) => m[1]);
  const suffix = adapter.match(/fn asn_terminal_id[^}]*format!\("\{\}([^"]+)"/)?.[1] ?? "";
  const files = rustFiles(vendors);
  const out = listed.map((name) => {
    const own = files.map((f) => f.split(`impl VendorAdapter for ${name} {`)[1]).find(Boolean) ?? "";
    const says = (fn: string) => own.match(new RegExp(`fn ${fn}\\(&self\\)[^{]*\\{\\s*"?([^"\\s]+)"?\\s*\\}`))?.[1] ?? "";
    return { id: says("launch_key") + suffix, label: `${says("label")}（asn終端）`, engine: says("program"), on: says("in_asn_terminal") === "true" };
  }).filter((t) => t.on).map(({ on: _on, ...t }) => t);
  assert(out.length >= 2 && out.every((t) => t.label[0] !== "（" && t.engine && t.id !== suffix) && suffix, "至少要讀得到 gemini-term 與 grok-term");
  return out;
}

// Rust 端 summary() 實際送出的一般項目：每個都帶 engine 與 mode（window／background）；asn終端的虛擬項目由 Launcher::summary 另外加上 mode: "term"
function summaryShapeFromRust(src: string, term: { id: string; label: string; engine: string }[]) {
  assert(/"engine":\s*if p\.engine\.is_empty\(\)/.test(src) && /"mode":\s*if p\.mode == LaunchMode::Background/.test(src), "launcher.rs summary() 的欄位形狀變了，請同步這支測試");
  assert(/"mode":\s*"term"/.test(src), "launcher.rs 不再替 asn終端的虛擬項目帶 mode: term？");
  const normal: P[] = [
    { id: "claude", label: "Claude", engine: "claude", mode: "window" },
    { id: "default", label: "一般（含 Chrome）", engine: "claude", mode: "window" },
    { id: "gemini", label: "Gemini", engine: "acp", mode: "background" },
    { id: "grok", label: "Grok", engine: "acp", mode: "background" },
    { id: "pi", label: "pi", engine: "pi", mode: "window" },
  ];
  const virt: P[] = term.map((t) => ({ id: t.id, label: t.label, engine: t.engine, mode: "term" }));
  return { profiles: [...normal, ...virt], cwd_allow: ["D:/Github"], max_per_hour: 6 };
}

const LABELS = ["Claude", "一般（含 Chrome）", "Gemini", "Grok", "pi"];

Deno.test("#1752 整條路：Rust 摘要 → 後台 sanitizeLauncher → 畫面 remoteModelRows，過完後台沒有 *-term，asn終端仍找得到", async () => {
  const src = await Deno.readTextFile(LAUNCHER_RS);
  const term = termProfilesFromRust(src);
  const sent = summaryShapeFromRust(src, term);
  assert(sent.profiles.some((p: P) => p.id === "gemini-term" && p.mode === "term"), "送出的資料要含 gemini-term（mode: term）");
  assert(sent.profiles.some((p: P) => p.id === "grok-term" && p.mode === "term"), "送出的資料要含 grok-term（mode: term）");

  const stored = sanitizeLauncher(sent) as { profiles: P[] };
  assert(stored && !("error" in stored), "後台不該拒收 Rust 送的摘要");

  const rows = remoteModelRows(stored) as { label: string; profileId: string }[];
  assertEquals(rows.map((r) => r.label), LABELS);
  assertEquals(rows.filter((r) => /asn終端/.test(r.label) || /-term$/.test(r.profileId)).length, 0, "畫面上不該有 *-term 的獨立項目");

  // 選 Gemini／Grok 的「asn終端（原生 cli）」時，仍找得到那一家的終端項目
  assertEquals(remoteTermProfile(stored, { id: "gemini" }), "gemini-term");
  assertEquals(remoteTermProfile(stored, { id: "grok" }), "grok-term");
  assertEquals(remoteTermProfile(stored, { id: "claude" }), "");
});

Deno.test("#1752 整條路：後台存下來的 *-term 項目，畫面認得它是 asn終端（不論 mode 有沒有被留下）", async () => {
  const src = await Deno.readTextFile(LAUNCHER_RS);
  const sent = summaryShapeFromRust(src, termProfilesFromRust(src));
  const stored = sanitizeLauncher(sent) as { profiles: P[] };
  const terms = stored.profiles.filter((p) => String(p.id).endsWith("-term"));
  assert(terms.length >= 2);
  for (const p of terms) assert(isTermProfile(p), `${p.id} 過了後台之後畫面要認得它是 asn終端`);
});

Deno.test("#2381 整條路：Rust 送的每個 profile 的 engine 過了後台都還在（claude、acp、pi、asn終端的工具名）", async () => {
  const src = await Deno.readTextFile(LAUNCHER_RS);
  const sent = summaryShapeFromRust(src, termProfilesFromRust(src));
  const stored = sanitizeLauncher(sent) as { profiles: P[] };
  assertEquals(stored.profiles.map((p) => p.engine), sent.profiles.map((p) => p.engine));
  assert(stored.profiles.every((p) => typeof p.engine === "string" && p.engine !== ""));
});

Deno.test("#2353 第③階段：指定型號只在那台電腦有回報 models 時才放行——Rust 摘要沒帶 models 時後台存下來也沒有（SQL 以此回 model_unsupported）", async () => {
  const src = await Deno.readTextFile(LAUNCHER_RS);
  const sent = summaryShapeFromRust(src, termProfilesFromRust(src));
  const old = sanitizeLauncher(sent) as Record<string, unknown>;
  assertEquals("models" in old, false, "舊電腦：沒有 models");
  const withModels = sanitizeLauncher({ ...sent, models: [{ vendor: "claude", status: "ok", models: [{ id: "opus", name: "Opus" }] }] }) as Record<string, unknown>;
  assert(Array.isArray(withModels.models), "新電腦：有 models 陣列");
  const bad = sanitizeLauncher({ ...sent, models: [{ vendor: "claude", status: "ok", models: [{ id: "a b", name: "x" }] }] }) as Record<string, unknown>;
  assert(Array.isArray(bad.models), "整理後仍是陣列（壞的那筆被丟掉，不是整份拒收）");
});

// #2355 P4：launcher.models → 後台 sanitizeLauncher → 畫面 modelState／remoteLaunchModelChoice，整條路接得起來。
// launch_model 與 models 讀 Rust 測試產出的 golden（shared/test-vectors/launcher-summary-models-2355p4.json）：
// 那份是 Rust 真的 Launcher::summary／report_value() 讀 agy 實機清單的輸出（Rust 端有測試逐字比對），這裡不手寫、不鏡像。
const SUMMARY_GOLDEN = new URL("../../../shared/test-vectors/launcher-summary-models-2355p4.json", import.meta.url);
Deno.test("#2355 P4 整條路：Rust 摘要的 models、launch_model → 後台 sanitizeLauncher → 畫面型號下拉（Claude 別名、Gemini 讀清單；沒旗標或舊電腦不出下拉）", async () => {
  const src = await Deno.readTextFile(LAUNCHER_RS);
  const golden = JSON.parse(await Deno.readTextFile(SUMMARY_GOLDEN)) as { launch_model: boolean; launch_model_vendors: string[]; models: { vendor: string; models: { id: string; name: string }[] }[] };
  assertEquals(golden.launch_model, true, "golden 的旗標");
  const agy = golden.models.find((m) => m.vendor === "gemini")!.models;
  assert(agy.length > 3, "golden 的 gemini 清單讀不到");
  const sent = {
    ...summaryShapeFromRust(src, termProfilesFromRust(src)),
    launch_model: golden.launch_model,
    launch_model_vendors: golden.launch_model_vendors,
    models: golden.models,
  };
  const stored = sanitizeLauncher(sent) as Record<string, unknown>;
  assert(stored && !("error" in stored));
  assertEquals(stored.launch_model, true, "旗標過了後台還在");
  assertEquals(stored.launch_model_vendors, golden.launch_model_vendors, "能選的廠牌過了後台還在");

  const rows = remoteModelRows(stored) as { id: string; profileId: string }[];
  const gem = rows.find((r) => r.id === "gemini")!;
  const choice = remoteLaunchModelChoice(stored, gem, "acp");
  assertEquals([choice.show, choice.kind, choice.vendor], [true, "list", "gemini"]);
  const state = modelState(stored, "gemini", { where: "remote", narrow: true });
  assertEquals(state.state, "ready");
  assertEquals(state.models.map((m: { id: string }) => m.id), agy.filter((m) => NARROW_RE.test(m.id)).map((m) => m.id));
  const view = launchModelView(choice, { ...state, loading: false });
  assert(view.models.length > 3 && view.note === "");

  // Claude 讀不到清單（unsupported），下拉用別名，不看清單
  const claude = remoteLaunchModelChoice(stored, rows.find((r) => r.id === "claude")!, "term");
  assertEquals([claude.show, claude.kind], [true, "aliases"]);
  assertEquals(claude.models.map((m: { id: string }) => m.id), ["fable", "opus", "sonnet", "haiku"]);

  const { launch_model: _drop, launch_model_vendors: _which, ...noFlag } = sent;
  const old = sanitizeLauncher(noFlag) as Record<string, unknown>;
  const oldRows = remoteModelRows(old) as { id: string; profileId: string }[];
  const oldChoice = remoteLaunchModelChoice(old, oldRows.find((r) => r.id === "gemini")!, "acp");
  assertEquals([oldChoice.show, oldChoice.note], [false, NONE_TEXT]);
  const newer = remoteLaunchModelChoice({ ...stored, launch_model_vendors: ["claude"] }, gem, "acp");
  assertEquals([newer.show, newer.note], [false, "那台電腦現在不能替這一家選型號，會用它自己的設定"]);

  const { models: _m, ...noModels } = sent;
  const none = sanitizeLauncher(noModels) as Record<string, unknown>;
  assertEquals(modelState(none, "gemini", { where: "remote" }).state, "none");
});

Deno.test("#2355 P4：bad_model、model_unsupported 的中文，手機與電腦版（mobile-launch.mjs）跟後台 launch.ts 逐字相同", () => {
  for (const code of ["bad_model", "model_unsupported"]) {
    assertEquals((phoneErrorText as Record<string, string>)[code], backendErrorText(code), code);
    assertEquals(phoneLaunchErrorText(`launch HTTP 400 ${code}`), backendErrorText(code), code);
  }
});
