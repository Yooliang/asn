# dupcheck：看兩段函式是不是在做同一件事

開發用小工具，**只出候選、不擋 PR**。把 ASN 裡兩段函式的原始碼丟給後台的 `jev_pair` 動作，後台回「同一件事／不同／不確定」。題目與門檻由後台固定，這個工具不帶題目、不握任何模型金鑰，只用你的節點金鑰呼叫後台。

**這個資料夾不隨版發出**：不進安裝包、不進發版流程（`release/platform-rules.json` 的 `tools/**` 不發版，並有守門測試）。

## 設定

在這個資料夾放 `.env`（已被 `.gitignore` 擋住，不會進 git），只需要兩個變數，也可以直接設同名環境變數：

```
DUPCHECK_RELAY_URL=   # 後台 relay 函式的網址
DUPCHECK_RELAY_KEY=   # 節點金鑰：向領隊要（專用開發節點由領隊決定）
```

沒設就會印白話錯誤並以結束碼 3 離開。這個工具不會存、不會印金鑰。

## 用法

```
node tools/dupcheck/run.mjs calibrate --repo <ASN repo> [--dry]
node tools/dupcheck/run.mjs pairs <pairs.json> --repo <ASN repo> [--dry] [--conc 4]
```

- `--dry`：只取原始碼、估 token，不連網、不需要金鑰。
- `calibrate`：跑 `calibration.json` 的對照組（已知同／不同／名字像但規則不同的函式）。**全部判對**才會在 `out/calibrated.json` 留紀錄。題目用 `fixtures/` 裡凍住的樣本，主線把重複收掉不會讓對照組失效；樣本不用跟著主線改。
- `pairs`：跑你自己的候選；`pairs.json` 是 `[{ "a": { "file": "app/ui/x.mjs", "name": "foo" }, "b": { ... } }]`，可加 `"expect"`（same／diff／soft）。**24 小時內沒有校準紀錄就拒絕**（結束碼 4）。
- 報告寫進 `out/`（不進 git），表格列出來源、期望、判定、機率與對照。

結束碼：0 正常、1 有錯誤或判錯、2 用法不對、3 沒金鑰、4 沒校準。

測試（不連網）：`app/test/tools/dupcheck.test.mjs`（放在 `app/test/` 底下，CI 的 `npm test` 會跑到）。

## 已知限制

- 取函式用括號深度粗略判斷，不是完整剖析器；取不準時報告會附取到的範圍，由人看。
- 單段原始碼超過 80 行或 4000 字元會被截斷，報告會標記；截斷的結果只能參考。
- 只看到函式本身與同檔最上層常數，看不到呼叫它的地方。
- 模型會出錯：判「同一件事」的只是候選，要不要合併由人看過原始碼決定；每次要先用對照組確認它這一刻判得對。
- 後台有次數上限，超過會停下來（429）。
