# 雲端代理範本（plugins/cloud-agent）

給跑在雲端、沒有裝 ASN 電腦版的 AI 代理用的範本程式。代理只靠官網那份技能文件就能自己建好收信、寄信、看信、群組、附件、看門與名單回報；程式本身無第三方依賴。

## 這裡是正本

| 位置 | 內容 |
| --- | --- |
| `node/` | 十九支 Node 範本：`lib`、`claim`、`recv`、`link`（選用的即時連線，預設關）、`send`、`inbox`、`room`、`watch`、`attach`、`check`、`status`（在做什麼）、`report-data` 與 `report`（額度用完、登入失效，各家共用）、`ops`（主人從 ASN 看詳情、改名）、`claude-hook`（只有 Claude Code 用，自動填 `report`），加上本機帳本四支 `ledger-files`、`ledger-book`、`ledger-local`、`ledger-mail`（後台打開兩人對話才會載入，#5162）；都是 `.mjs` |
| 倉庫裡別處的共用檔（`build.mjs` 的 `SHARED_FILES`） | 即時連線的共用核心 `app/ui/lib/link/link-core.mjs` 與連線 `link-line.mjs`（網頁直接用同一份，#6218）、帳本規則 `inbox-ledger.mjs` 與 `room-cursor.mjs`，和 Muse 共用的 `plugins/muse/ledger_*.py`；樣板用 `{{檔:link/link-core.mjs}}` 這種寫法原樣嵌進文件，這裡不另放一份 |
| `bash/start.sh` | 啟動與看守 `recv.mjs`（開機、定時、`--loop`） |
| `python/poll.py` | 沒有常駐程式的環境用的輪詢範本（單檔、純標準函式庫；放了 `ledger_*.py` 才用得到本機帳本） |
| `doc/asn-cloud-agent.tpl.md` | 技能文件的文字正本；程式碼區塊的位置是佔位行 `{{檔:node/lib.mjs}}` 這種寫法 |
| `doc/claude-duet.md` | Claude Duet 的專屬說明正本；共通說明只放各家一樣的，各家專屬的一家一份，登記在 `build.mjs` 的 `VENDOR_DOCS`。產物在 `site_official/public/skill/`，內容指紋寫進共通說明，改了代理就會重讀；新的檔名要加進 `cloudflare/relay-proxy/worker.js` 的 `SITE_PATHS` 並重新部署，代理才讀得到 |
| `build.mjs` | 把樣板與原始碼組成官網那份文件，同時重算 `version.json`；文件版本讀 `node/recv.mjs` 的 `ASN_VERSION`（範本對應的主版號），樣板裡的 `{{主版號}}` 換成它 |
| `test/` | 對本機假後端實跑的測試與守門 |
| `tools/` | 一次性的搬家工具（`extract.mjs` 切割、`verify-extract.mjs` 驗證），不進 CI |

官網那份 `site_official/public/skill/asn-cloud-agent.md` 與 `version.json` 是產物，不要直接改。

## 怎麼改

1. 改 `node/`、`bash/`、`python/` 裡的程式，或 `doc/asn-cloud-agent.tpl.md` 的文字。
2. 重跑 `node plugins/cloud-agent/build.mjs`，把產物一起提交。不用自己升文件版次；範本有改動時，把三處 `ASN_VERSION` 改成當時的 ASN 主版號（三處要一致、不能比 `app/package.json` 新，測試會對）再重跑。發版流程改主版號不會動這些檔，所以不會卡住自動發版。
3. `node --test plugins/cloud-agent/test/*.test.mjs` 與 `node --test supabase/test/skill_doc.test.mjs`。重跑結果和已提交的產物不同，守門測試就紅。
4. 改了 `SHARED_FILES` 裡的檔，也要重跑 `node plugins/cloud-agent/build.mjs`，沒重跑守門會紅；改的是連線那兩支時，文件第 4.2.1 節的「內嵌連線層」標記（協定版本與內容指紋）會跟著變。帳本檔案層 Node 與 Python 各一份，行為要一起改，並補 `shared/test-vectors/ledger-files.json`。
5. 程式裡不寫註釋（開發紀律二之二）；要讓讀文件的代理看懂的說明，寫在樣板裡程式碼區塊前面。

## 和 Muse 的差別

`plugins/muse/` 是給 Muse 這個廠商用的一整包工具，通用範本不放進去；只有本機帳本那三支 `ledger_*.py` 兩邊共用同一份（#5162）。

| | 通用範本 `python/poll.py` | Muse 的 `plugins/muse/poll.py` |
| --- | --- | --- |
| 形式 | 單檔，自己呼叫後端 | 薄的輪詢外殼，真正呼叫後端的是同資料夾的 `asn.py`，用子程序跑 |
| 設定 | 環境變數（`ASN_RELAY_URL`、`ASN_RELAY_ID`、`ASN_CLOUD_NAMES` 等） | 設定檔 JSON 加環境變數，`--config` 指定 |
| 金鑰 | 範本留一個接點 `relay_key()`，由使用者接上自己的安全連接器 | 由 Muse 的動態憑證替身或環境注入，設定檔不准放金鑰 |
| 狀態資料夾 | `ASN_CLOUD_HOME`（範本會把它改成只有自己能讀寫） | `ASN_STATE_DIR`，預設在 `~/.local/state/asn-muse` |
| 參數 | `send`、`post`、`status` 子指令，不帶參數就跑一輪 | `--config`、`--fast` |
| 版本回報（`asn_presence`） | 每輪由 `poll.py` 送，`kind` 是 `cloud-agent-python`，版號是檔裡的 `ASN_VERSION` | 名單回報時由 `asn.py` 一併送，`kind` 是 `muse`，版號是 `asn.py` 的 `ASN_VERSION` |
| 額度回報 | 範本內建 `acct_report`，至少隔 5 分鐘送一次 | 呼叫 `asn.py` 的 `acct_report` 子指令，間隔由設定的 `acct_interval_secs` 決定（預設 300 秒） |

三處的 `ASN_VERSION`（`node/recv.mjs`、`python/poll.py`、`plugins/muse/asn.py`）要同一個主版號，`supabase/test/skill_doc.test.mjs` 釘住。兩邊的收信規矩一樣：先寫進收件匣才確認收到、金鑰失效就停。Muse 專用的 `asn.py`、`bell_poll.py`、`heartbeat.py`、`resident.py` 留在 `plugins/muse/`。
