# Claude 外掛替視窗寄回信：信在一對一房間就寄進房間，沒有才寄回信位址（#9412）

## 唯一出口
`plugins/claude-mod/hooks/rooms.ts` 的 `runLetter`；記得哪封信在哪個房間、寄過哪個房間的是同檔的 `createRooms`

## 怎麼用
自動回信、沒回到的通知、回給本人的區段都交給 `runLetter`：房間用 `createRooms` 的 of 拿（信件編號和寄件人都要對得上）。房間那條只有「確定沒寄出」才改寄回信位址：asn-cli 結束碼 3，或 asn-cli 太舊、不認得 `--pair`；其他失敗可能已經送到，不重寄。AI 自己用 `asn_send` 寄的照他給的收件人，不經過這裡。

## 守門測試
`plugins/claude-mod/hooks/rooms.test.ts`、`app/test/tools/claude-mod-room-9412.test.mjs`

## 還沒收斂的副本
無
