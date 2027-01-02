# 電腦端問「這一家的程式裝在哪裡、最新版去哪裡問、登入了沒」（#9545）

## 唯一出口
`app/src-tauri/src/vendors/tool_doors.rs`

## 怎麼用
各家在自己的資料夾寫一個 `DOOR`，再加進 `DOORS`；沒有的格子不填，就是「不找、不問、查不到」。外面照舊叫 `resolve_binary` 找程式、叫 `status_here` 問狀態，不直接碰 `DOORS`，也不在共用的檔裡用廠商名判斷。

## 守門測試
`app/src-tauri/src/vendors/tool_doors.rs`、`app/src-tauri/src/agent_tools/status.rs`、`app/src-tauri/src/agent_tools/detect.rs`、`app/test/ui/tool-status.test.mjs`

## 還沒收斂的副本
無
