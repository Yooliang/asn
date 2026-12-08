// asn#3061 守門：這台電腦的 Claude 設定資料夾只有一個出口（app/src-tauri/src/vendors/claude/claude_dirs.rs）。
// 正式程式自己拼 `.claude`、自己讀環境變數，就會回到「名單看得到、找不到對話檔」。清單裡的是另有用途的檔，只准變少。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const SRC = new URL("../../src-tauri/src/", import.meta.url);
const OUTLET = "vendors/claude/claude_dirs.rs";

/** 正式程式：不含測試檔、檔尾的測試模組與註解行 */
const sources = readdirSync(SRC, { recursive: true })
  .map((p) => p.replaceAll("\\", "/"))
  .filter((p) => p.endsWith(".rs") && !/(^|\/)tests?(\/|\.rs$)|_tests?\.rs$|_it\.rs$/.test(p))
  .map((p) => {
    const all = readFileSync(new URL(p, SRC), "utf8");
    const cut = all.search(/^#\[cfg\(test\)\]\r?\n(pub(\([a-z]+\))? )?mod \w+ \{/m);
    const text = (cut < 0 ? all : all.slice(0, cut)).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    return [p, text];
  });

const hits = (re) => sources.filter(([, t]) => re.test(t)).map(([p]) => p).sort();

test("自己拼 ~/.claude 的只有這幾個檔（視窗名單、對話記錄、用量一律走出口）", () => {
  assert.deepEqual(hits(/join\("\.claude["/\\]/), [
    "quota/usage.rs", // real_roots：只給登入失效偵測
    "statusline_restore.rs", // 清舊版寫在 ~/.claude 的狀態列
    OUTLET,
    "vendors/claude/claude_accounts/store.rs", // 帳號切換的登入檔固定在家目錄
    "vendors/claude/claude_mod.rs", // 外掛快取
    "vendors/claude/compact_window.rs", // 寫設定檔用的單一資料夾
  ].sort());
});

test("讀 CLAUDE_CONFIG_DIR 找名單或對話記錄的只有出口", () => {
  assert.deepEqual(hits(/var(_os)?\("CLAUDE_CONFIG_DIR"\)/), [
    "accounts/headless_acct.rs",
    "bridge/compact.rs", // 只判斷有沒有設
    "launch/pretrust.rs",
    "launch/term/screen_actions.rs", // 計畫檔
    "quota/usage.rs",
    "vendors/claude/claude_accounts.rs",
    "vendors/claude/claude_login.rs",
    "vendors/claude/compact_window.rs",
  ].sort());
});

test("只看單邊的舊規則 real_roots 只剩登入失效偵測在用", () => {
  assert.deepEqual(hits(/\breal_roots\(/), ["accounts/login_watch.rs", "quota/usage.rs"]);
  const usage = sources.find(([p]) => p === "quota/usage.rs")[1];
  assert.equal(usage.match(/\breal_roots\(/g).length, 1, "usage.rs 只定義它，用量掃描走 claude_dirs::read_roots");
});
