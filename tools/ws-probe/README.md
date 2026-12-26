# 連線探測工具（#6201）

量常駐層（Cloudflare Durable Objects）的連線上限、心跳計費與延遲用的測試工具，不進產品程式。對應評估 [WS-TWO-WAY-6187.md](../../docs/design/WS-TWO-WAY-6187.md) 第五節。

## 內容

- `cf/`：測試用的 Worker 與 Durable Object（單檔、不含任何金鑰與帳號）。物件用休眠式 WebSocket；應用層自動回應 `ping` 回 `pong`；其他訊息原樣回；`{"bcast"` 開頭的訊息推給同一物件全部連線；`{"relay"` 開頭的訊息交給指定名字的另一個物件推送（量跨物件呼叫）。
- `load.mjs`：連線產生器。從 `--start` 條連線開始，每階段加倍到 `--max`，每階段維持 `--hold-ms` 毫秒，期間每 `--ping-ms` 毫秒每條連線送一次心跳，記錄連線時間與往返延遲（只量前 `--sample` 條），每階段輸出一行 JSON；連線失敗率超過 `--stop-fail-rate` 或往返 p95 超過 `--stop-p95-ms` 就在該階段後停下。
- `plan.mjs`：參數、階段、百分位的純邏輯（有單元測試）。

## 心跳模式（`--mode`）

- `app`：應用層訊息（要物件處理）。
- `auto`：應用層 `ping`，由 `setWebSocketAutoResponse` 回 `pong`，不喚醒物件。
- `proto`：WebSocket 協定層的 ping，官方計價頁寫明不收費。

## 本機試跑（不需要任何帳號）

```
npm install wrangler
cd tools/ws-probe/cf
npx wrangler dev --local --port 8799 --ip 127.0.0.1
node tools/ws-probe/load.mjs --url "ws://127.0.0.1:8799/?room=t1" --mode auto --start 10 --max 40 --hold-ms 6000 --ping-ms 1000
```

本機的執行環境不是正式環境，數字只用來確認工具本身可用，不能當成官方上限的證據。

## 廣播與跨物件延遲（`fanout.mjs`）

```
node tools/ws-probe/fanout.mjs <wss網址根> bcast|relay <接收者條數> <每秒幾則> <幾秒>
```

`bcast`：全部接收者連同一個房間，其中一條每秒送若干則，物件廣播給同房全部。`relay`：一條送者在另一個房間，物件呼叫對方房間的物件，推給那邊的接收者。輸出一行 JSON：送出、預期、送達、遺失，每則單條延遲與「最後一條收到」的 p50／p95／最大（毫秒；送出與收到用同一台機器的時鐘，所以不含時鐘誤差）。

## 對測試帳號實測

只對專用的測試 Cloudflare 帳號部署與加壓，不碰正式帳號與正式後台。測完要刪掉測試用的 Worker、物件與資料。先小量（1,000 條、10 分鐘）看用量表，再放大。
