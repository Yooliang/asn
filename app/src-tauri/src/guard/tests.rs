use super::*;

const NOW: u64 = 1_800_000_000_000;
fn a(age_ms: u64) -> Option<Alive> {
    Some(Alive { pid: 42, t: NOW - age_ms })
}
fn r(times: &[u64], paused: bool) -> Relaunches {
    Relaunches { times: times.to_vec(), paused }
}

#[test]
fn 在跑就不動_心跳太久沒更新只記_log_不開新的() {
    assert_eq!(decide(a(30_000), true, false, &r(&[], false), NOW), Action::Nothing);
    assert_eq!(decide(a(HUNG_AFTER_MS + 1), true, false, &r(&[], false), NOW), Action::LogHung);
    // 在跑時不管有沒有正常結束記號、有沒有暫停，都不開
    assert_eq!(decide(a(HUNG_AFTER_MS + 1), true, true, &r(&[], true), NOW), Action::LogHung);
}

#[test]
fn 不在_正常結束就不重開_不是正常結束才重開() {
    assert_eq!(decide(a(600_000), false, true, &r(&[], false), NOW), Action::Nothing, "使用者按結束：不重開");
    assert_eq!(decide(a(600_000), false, false, &r(&[], false), NOW), Action::Relaunch, "當掉或被關：重開");
    assert_eq!(decide(None, false, false, &r(&[], false), NOW), Action::Relaunch, "沒有心跳檔也算不在");
}

#[test]
fn 一小時內重開_3_次就暫停_暫停後不再開_超過一小時的不算() {
    let two = r(&[NOW - 10 * 60_000, NOW - 20 * 60_000], false);
    assert_eq!(decide(None, false, false, &two, NOW), Action::Relaunch);
    let three = with_relaunch(&two, NOW);
    assert_eq!(three.times.len(), 3);
    assert_eq!(decide(None, false, false, &three, NOW + 60_000), Action::Pause);
    assert_eq!(decide(None, false, false, &r(&[], true), NOW), Action::Nothing, "暫停後不開");
    let old = r(&[NOW - 2 * HOUR_MS, NOW - 3 * HOUR_MS, NOW - 4 * HOUR_MS], false);
    assert_eq!(decide(None, false, false, &old, NOW), Action::Relaunch, "一小時前的不算");
    assert_eq!(with_relaunch(&old, NOW).times, vec![NOW], "只留一小時內的");
}

#[test]
fn 記號與心跳檔_開起來清掉正常結束記號_恢復清掉暫停() {
    let d = tempfile::tempdir().unwrap();
    note_user_quit(d.path());
    assert!(user_quit(d.path()));
    note_start(d.path(), 7, NOW);
    assert!(!user_quit(d.path()));
    assert_eq!(read_alive(d.path()), Some(Alive { pid: 7, t: NOW }));
    write_relaunches(d.path(), &r(&[NOW], true));
    assert!(read_relaunches(d.path()).paused);
    resume(d.path());
    assert_eq!(read_relaunches(d.path()), Relaunches::default());
    // 壞掉的檔案當沒有
    fs::write(d.path().join("relaunch.json"), "壞").unwrap();
    assert_eq!(read_relaunches(d.path()), Relaunches::default());
}

#[test]
fn 同一時間只有一個守護() {
    let d = tempfile::tempdir().unwrap();
    assert!(take_lock(d.path()));
    assert!(!take_lock(d.path()), "鎖還在就不做");
}

#[test]
fn 排程名與參數() {
    assert_eq!(task_name("cwen0708"), "AsnGuard-cwen0708");
    assert_eq!(task_name("a_b-c"), "AsnGuard-a_b-c");
    assert_eq!(task_name(""), "AsnGuard");
    // 中文、空白、其他字元（#762 那類）、太長：改用雜湊前 8 碼，排程名只有英數
    let hashed = |n: &str| n.strip_prefix("AsnGuard-").is_some_and(|h| h.len() == 8 && h.bytes().all(|b| b.is_ascii_hexdigit()));
    let long = "x".repeat(41);
    for u in ["擁有者", "擁有者 哥", "John Smith", "user.name", "Ünïcödé", "a\"b", long.as_str()] {
        let n = task_name(u);
        assert!(hashed(&n), "{u} → {n}");
        assert_eq!(n, task_name(u), "同一個名字每次算出一樣的");
    }
    assert_ne!(task_name("擁有者"), task_name("擁有者 哥"), "不同的使用者名不撞");
    assert_eq!(task_name("John Smith"), task_name("john smith"), "Windows 使用者名不分大小寫");
    // 演算法固定：FNV-1a 64 的標準測試值（換掉會讓解除安裝算出的名字和當初建的不一樣）
    assert_eq!(fnv1a(b""), 0xcbf2_9ce4_8422_2325);
    assert_eq!(fnv1a(b"a"), 0xaf63_dc4c_8601_ec8c);
    assert_eq!(task_name("John Smith"), format!("AsnGuard-{:08x}", fnv1a(b"john smith") >> 32));
    let xml = Path::new(r"C:\Users\擁有者 哥\AppData\Local\tw.yooliang.asn\guard\task.xml");
    assert_eq!(create_args("AsnGuard-u", xml), ["/Create", "/TN", "AsnGuard-u", "/XML", r"C:\Users\擁有者 哥\AppData\Local\tw.yooliang.asn\guard\task.xml", "/F"]);
    assert_eq!(delete_args("AsnGuard-u"), ["/Delete", "/TN", "AsnGuard-u", "/F"]);
    assert_eq!(query_args("AsnGuard-u"), ["/Query", "/TN", "AsnGuard-u"]);
}

#[test]
fn 排程_xml_用電池也跑_登入與每_5_分鐘_同時只跑一個_路徑與使用者跳脫() {
    let exe = Path::new(r"C:\Users\擁有者 & 哥\AppData\Local\ASN\asn.exe");
    let x = task_xml(r"DESKTOP-1\擁有者 & 哥", exe);
    for want in [
        "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
        "<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
        "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
        "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
        "<LogonTrigger>",
        "<Delay>PT1M</Delay>",
        "<Interval>PT5M</Interval>",
        "<StopAtDurationEnd>false</StopAtDurationEnd>",
        "<LogonType>InteractiveToken</LogonType>",
        "<RunLevel>LeastPrivilege</RunLevel>",
        r"<UserId>DESKTOP-1\擁有者 &amp; 哥</UserId>",
        r"<Command>C:\Users\擁有者 &amp; 哥\AppData\Local\ASN\asn.exe</Command>",
        "<Arguments>--guard</Arguments>",
    ] {
        assert!(x.contains(want), "少了 {want}");
    }
    assert_eq!(x.matches("<UserId>").count(), 2, "登入觸發與執行身分都是目前使用者");
    assert!(!x.contains("<Duration>"), "每 5 分鐘重複不設結束時間");
    assert!(x.starts_with(r#"<?xml version="1.0" encoding="UTF-16"?>"#));
    // 存檔是 UTF-16 小端、帶 BOM
    let b = utf16_bom("<中");
    assert_eq!(&b[..2], &[0xFF, 0xFE]);
    assert_eq!(&b[2..], &[0x3C, 0x00, 0x2D, 0x4E]);
    assert_eq!(xml_escape(r#"a&b<c>d"e'f"#), "a&amp;b&lt;c&gt;d&quot;e&apos;f");
}

#[test]
fn 使用者自己開_asn_且一小時內沒重開過_就解除暫停_還在循環裡就不解除() {
    let d = tempfile::tempdir().unwrap();
    write_relaunches(d.path(), &r(&[NOW - 2 * HOUR_MS], true));
    note_start(d.path(), 7, NOW);
    assert!(!read_relaunches(d.path()).paused, "一小時內沒有重開紀錄：使用者自己開的，解除暫停");
    write_relaunches(d.path(), &r(&[NOW - 10 * 60_000], true));
    note_start(d.path(), 7, NOW);
    assert!(read_relaunches(d.path()).paused, "一小時內還有重開：可能還在反覆當掉的循環裡，維持暫停");
}

#[test]
fn 勾選的意思另存一份_手動覆蓋安裝被刪排程後可以照它重建() {
    let d = tempfile::tempdir().unwrap();
    assert!(!intended(d.path()));
    set_intent(d.path(), true);
    assert!(intended(d.path()));
    set_intent(d.path(), false);
    assert!(!intended(d.path()));
}

#[test]
fn 設定頁狀態_暫停提示是人話_開發版擋下() {
    let exe = Path::new(r"C:\Users\u\AppData\Local\ASN\asn.exe");
    let v = view(true, true, Some(exe));
    if cfg!(windows) {
        assert_eq!(v.paused, PAUSED_TEXT);
        assert!(!v.paused.contains("pid") && !v.paused.contains("AsnGuard"));
    }
    assert_eq!(view(true, false, Some(exe)).paused, "");
    assert_eq!(view(true, false, Some(Path::new(r"G:\x\target\release\asn.exe"))).blocked, DEV_BUILD_MSG);
    assert_eq!(view(false, true, Some(exe)).paused, "", "沒開就不顯示暫停");
}

#[test]
fn 安裝中_不在也不重開_記號超過_30_分鐘不理_在跑時照常() {
    assert!(installing_fresh(Some(0)) && installing_fresh(Some(INSTALLING_STALE_MS - 1)));
    assert!(!installing_fresh(Some(INSTALLING_STALE_MS)) && !installing_fresh(None));
    assert_eq!(decide_all(None, false, true, false, &r(&[], false), NOW), Action::Installing, "強制結束（沒有 user-quit）也不開");
    assert_eq!(decide_all(None, false, false, false, &r(&[], false), NOW), Action::Relaunch);
    assert_eq!(decide_all(a(HUNG_AFTER_MS + 1), true, true, false, &r(&[], false), NOW), Action::LogHung, "在跑就照原本的判斷");
    let d = tempfile::tempdir().unwrap();
    let m = d.path().join(INSTALLING_FILE);
    assert!(!installing_at(&m));
    fs::write(&m, "1").unwrap();
    assert!(installing_at(&m), "剛寫的記號有效");
}

#[test]
fn 安裝程式掛勾_動手前寫安裝中記號_裝完刪掉_檔名一致() {
    let nsh = include_str!("../../installer-hooks.nsh").replace("\r\n", "\n");
    let body = |hook: &str| {
        let start = nsh.find(&format!("!macro {hook}\n")).unwrap_or_else(|| panic!("少了 {hook}"));
        let rest = &nsh[start..];
        rest[..rest.find("!macroend").unwrap()].to_string()
    };
    let marker = format!("\"$INSTDIR\\{INSTALLING_FILE}\"");
    let pre = body("NSIS_HOOK_PREINSTALL");
    let open = pre.find(&format!("FileOpen $R9 {marker} w")).expect("PREINSTALL 要寫安裝中記號");
    assert!(open < pre.find("Rename").unwrap(), "要在動任何檔案之前寫");
    assert!(pre.contains("Push $R9") && pre.contains("Pop $R9"), "不弄亂範本的暫存器");
    assert!(body("NSIS_HOOK_POSTINSTALL").contains(&format!("Delete {marker}")), "裝完刪掉");
}

#[test]
fn 被單實例擋下的那次不算重開() {
    assert_eq!(spawned_of(Some(EXIT_OTHER_INSTANCE)), Spawned::OtherInstance);
    assert_eq!(spawned_of(None), Spawned::Started, "30 秒內沒結束＝開起來了");
    assert_eq!(spawned_of(Some(1)), Spawned::Started, "別的原因馬上結束照樣算（一直失敗才會暫停）");
    let lib = crate::settings::src_scan::module_source("lib.rs");
    assert!(lib.contains("std::process::exit(3);"), "單實例擋下的結束碼要和 EXIT_OTHER_INSTANCE 一致");
}

#[test]
fn 排程指到別的_asn_exe_就重建_路徑不分大小寫() {
    let exe = Path::new(r"C:\Users\擁有者\AppData\Local\ASN\asn.exe");
    assert!(!needs_rebuild(false, false, None, exe), "沒勾不建");
    assert!(needs_rebuild(true, false, Some(exe), exe), "排程不在");
    assert!(needs_rebuild(true, true, None, exe), "沒有記錄（舊測試版建的）：重建一次");
    assert!(needs_rebuild(true, true, Some(Path::new(r"D:\ASN\asn.exe")), exe), "改裝到別的資料夾");
    assert!(!needs_rebuild(true, true, Some(exe), exe));
    assert!(!needs_rebuild(true, true, Some(Path::new(r"c:\users\擁有者\appdata\local\asn\ASN.EXE")), exe));
    let d = tempfile::tempdir().unwrap();
    record_task_exe(d.path(), Some(exe));
    assert_eq!(recorded_task_exe(d.path()).as_deref(), Some(exe));
    record_task_exe(d.path(), None);
    assert_eq!(recorded_task_exe(d.path()), None);
}

#[test]
fn 排程是不是這份的_照建排程時記下的路徑判斷_真的寫檔再讀回() {
    let d = tempfile::tempdir().unwrap();
    let (me, other) = (d.path().join("me-asn.exe"), d.path().join("other-asn.exe"));
    std::fs::write(&me, b"").unwrap();
    std::fs::write(&other, b"").unwrap();
    let dev = Path::new(r"G:\x\target\release\asn.exe");
    assert!(task_is_ours(Some(d.path()), &me), "沒有紀錄：正式版當自己的");
    record_task_exe(d.path(), Some(&me));
    assert!(task_is_ours(Some(d.path()), &me), "紀錄指到自己");
    assert!(!task_is_ours(Some(d.path()), dev), "開發版按關不能刪到正式版的排程（#2411）");
    record_task_exe(d.path(), Some(&other));
    assert!(!task_is_ours(Some(d.path()), &me), "指到另一份還在的 ASN：不是自己的");
    std::fs::remove_file(&other).unwrap();
    assert!(task_is_ours(Some(d.path()), &me), "指到的檔已經不在（搬家留下的）：清得掉");
    record_task_exe(d.path(), Some(dev));
    assert!(task_is_ours(Some(d.path()), &me), "以前誤寫成開發版的排程：正式版清得掉");
    assert!(task_is_ours(Some(d.path()), dev), "開發版清得掉自己的");
}

#[test]
fn 更新安裝失敗_撤回正常結束記號_補心跳() {
    let d = tempfile::tempdir().unwrap();
    note_user_quit(d.path());
    note_still_running(d.path(), 9, NOW);
    assert!(!user_quit(d.path()));
    assert_eq!(read_alive(d.path()), Some(Alive { pid: 9, t: NOW }));
    let up = include_str!("../shell/updater.rs").replace("\r\n", "\n");
    let i = up.find("if let Err(e) = update.install(bytes) {").expect("install 失敗要接住");
    assert!(up[i..].chars().take(300).collect::<String>().contains("crate::guard::note_still_running("), "install 回錯時要清掉記號");
    assert!(up[..i].rfind("crate::cleanup(app);").is_some());
}
