!macro ASN_TRY_OLD ID FILE SUF
  Delete "$INSTDIR\wezterm\${FILE}${SUF}"
  IfFileExists "$INSTDIR\wezterm\${FILE}${SUF}" +3 0
    Rename "$INSTDIR\wezterm\${FILE}" "$INSTDIR\wezterm\${FILE}${SUF}"
    Goto asn_done_${ID}
!macroend

; ID 是唯一的編號（標籤名用），FILE 是 wezterm 資料夾內的檔名
!macro ASN_ROTATE ID FILE
  IfFileExists "$INSTDIR\wezterm\${FILE}" 0 asn_done_${ID}
  !insertmacro ASN_TRY_OLD ${ID} ${FILE} .old
  !insertmacro ASN_TRY_OLD ${ID} ${FILE} .old1
  !insertmacro ASN_TRY_OLD ${ID} ${FILE} .old2
  !insertmacro ASN_TRY_OLD ${ID} ${FILE} .old3
  !insertmacro ASN_TRY_OLD ${ID} ${FILE} .old4
  !insertmacro ASN_TRY_OLD ${ID} ${FILE} .old5
  !insertmacro ASN_TRY_OLD ${ID} ${FILE} .old6
  !insertmacro ASN_TRY_OLD ${ID} ${FILE} .old7
  !insertmacro ASN_TRY_OLD ${ID} ${FILE} .old8
  !insertmacro ASN_TRY_OLD ${ID} ${FILE} .old9
  asn_done_${ID}:
!macroend

; 「安裝中」記號（todo-next-191 B1）：在關掉舊的 ASN、覆蓋檔案之前寫在安裝資料夾裡（asn.exe 旁邊的 asn-installing），
; 自動重開的守護（asn.exe --guard）看到就不重開，免得安裝程式強制結束舊 ASN（不會留「正常結束」記號）後，
; 守護又用舊路徑把 ASN 開回來、卡住檔案覆蓋。裝完（POSTINSTALL）刪掉；安裝中途失敗留下的，守護 30 分鐘後不理、新版開起來也會清。
; 檔名要和 src/guard.rs 的 INSTALLING_FILE 一致（有測試核對）。寫不進去不擋安裝。
!macro NSIS_HOOK_PREINSTALL
  Push $R9
  CreateDirectory "$INSTDIR"
  ClearErrors
  FileOpen $R9 "$INSTDIR\asn-installing" w
  ${IfNot} ${Errors}
    FileWrite $R9 "1"
    FileClose $R9
  ${EndIf}
  ClearErrors
  Pop $R9
  Delete "$INSTDIR\asn-cli.old"
  IfFileExists "$INSTDIR\asn-cli.exe" 0 +2
    Rename "$INSTDIR\asn-cli.exe" "$INSTDIR\asn-cli.old"
  Delete "$INSTDIR\asn-askpass.old"
  IfFileExists "$INSTDIR\asn-askpass.exe" 0 +2
    Rename "$INSTDIR\asn-askpass.exe" "$INSTDIR\asn-askpass.old"
  Delete "$INSTDIR\wezterm\*.old*"
  !insertmacro ASN_ROTATE 1 wezterm-gui.exe
  !insertmacro ASN_ROTATE 2 wezterm.exe
  !insertmacro ASN_ROTATE 3 wezterm-mux-server.exe
  !insertmacro ASN_ROTATE 4 conpty.dll
  !insertmacro ASN_ROTATE 5 OpenConsole.exe
  !insertmacro ASN_ROTATE 6 libEGL.dll
  !insertmacro ASN_ROTATE 7 libGLESv2.dll
!macroend

; 「剛裝過」記號（#3217）：安裝程式強制結束舊 ASN 不會留「正常結束」記號，新版開起來如果只看 asn-installing（上面裝完就刪了），
; 會把這次覆蓋安裝誤判成「上次意外關閉」。所以另外在裝完時留一個 asn-installed（不是守護用的那個，守護還是裝完就能重開），
; 新版開起來判定「上次是不是意外關閉」時，看它的時間是否晚於舊程序最後一次心跳，判完就刪；超過一天沒人刪（新版一直沒開）就當作不存在。
; 檔名要和 src/guard/crash_notice.rs 的 INSTALLED_FILE 一致（有測試核對）。寫不進去（唯讀、權限）只是不寫，不跳框、不擋安裝。
!macro NSIS_HOOK_POSTINSTALL
  Delete "$INSTDIR\asn-installing"
  Push $R9
  ClearErrors
  FileOpen $R9 "$INSTDIR\asn-installed" w
  ${IfNot} ${Errors}
    FileWrite $R9 "1"
    FileClose $R9
  ${EndIf}
  ClearErrors
  Pop $R9
  Delete "$INSTDIR\asn-cli.old"
  Delete "$INSTDIR\asn-askpass.old"
  Delete "$INSTDIR\wezterm\*.old*"
!macroend

; 解除安裝前：刪掉「ASN 意外關閉時自動重新開啟」建的工作排程（todo-next-191 B1）。排程名由 asn.exe 自己算
; （使用者名，或有中文、空白時用雜湊；見 src/guard.rs 的 task_name），所以交給還在的 asn.exe --guard-remove 處理，
; NSIS 不另算一份。找不到排程、刪不掉、asn.exe 不在，都不擋解除安裝（ClearErrors）；--guard-remove 自己最多等 10 秒。
; 自動更新（/UPDATE）不會跑解除安裝；萬一帶 /UPDATE 跑到這裡（範本 un.onInit 會設 $UpdateMode = 1）也不刪。
; 手動用新安裝檔覆蓋安裝時，舊版的解除安裝不一定會跑：有畫面的安裝在「重新安裝」頁決定（升級、降版預設先解除，同版本預設不解除；
; 解除時不帶 /UPDATE，排程會被刪掉）；/S 靜默安裝跳過那一頁，不跑（11-11 實測同版本 /S 覆蓋，排程留著）。兩種都沒關係：新版開起來看到「使用者有勾（guard\enabled）、
; 排程卻不在或指到別的 asn.exe」會照設定重建（guard.rs 的 restore_from_intent）
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    IfFileExists "$INSTDIR\asn.exe" 0 +2
      ExecWait '"$INSTDIR\asn.exe" --guard-remove'
    ClearErrors
  ${EndIf}
!macroend

!macro ASN_RMDIR_RETRY ID DIR
  Push $R9
  StrCpy $R9 0
  asn_rmdir_${ID}:
    RMDir /r "${DIR}"
    IfFileExists "${DIR}\*.*" 0 asn_rmdir_done_${ID}
    IntOp $R9 $R9 + 1
    ${If} $R9 < 5
      Sleep 500
      Goto asn_rmdir_${ID}
    ${EndIf}
    RMDir /r /REBOOTOK "${DIR}"
  asn_rmdir_done_${ID}:
  Pop $R9
!macroend

!macro ASN_DROP_OWN_DESKTOP ID HOME
  Push $R7
  Push $R8
  FindFirst $R7 $R8 "${HOME}\machine-*"
  asn_own_${ID}:
    StrCmp $R8 "" asn_own_done_${ID}
    !insertmacro ASN_RMDIR_RETRY ${ID}1 "${HOME}\$R8\desktop"
    !insertmacro ASN_RMDIR_RETRY ${ID}2 "${HOME}\$R8\desktop.migrating"
    FindNext $R7 $R8
    Goto asn_own_${ID}
  asn_own_done_${ID}:
  FindClose $R7
  Pop $R8
  Pop $R7
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\asn-installed"
  Delete "$INSTDIR\asn-cli.old"
  Delete "$INSTDIR\asn-askpass.old"
  Delete "$INSTDIR\wezterm\*.old*"
  ${If} $UpdateMode <> 1
    Delete "$INSTDIR\asn-installing"
  ${EndIf}
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    SetShellVarContext current
    !insertmacro ASN_RMDIR_RETRY 61541 "$LOCALAPPDATA\ASN\m"
    RMDir "$INSTDIR\wezterm"
    RMDir "$LOCALAPPDATA\ASN"
    RMDir "$INSTDIR"
    !insertmacro ASN_RMDIR_RETRY 61542 "$APPDATA\${BUNDLEID}"
    !insertmacro ASN_RMDIR_RETRY 61543 "$LOCALAPPDATA\${BUNDLEID}"
    Push $R6
    ReadEnvStr $R6 ASN_HOME
    ${If} $R6 == ""
      ReadEnvStr $R6 IRORI_HOME
    ${EndIf}
    ${If} $R6 != ""
      !insertmacro ASN_DROP_OWN_DESKTOP 90411 "$R6"
    ${EndIf}
    !insertmacro ASN_DROP_OWN_DESKTOP 90412 "$PROFILE\.asn"
    !insertmacro ASN_DROP_OWN_DESKTOP 90413 "$PROFILE\.irori-relay"
    Pop $R6
  ${EndIf}
!macroend
