use super::*;

fn many(v: Vendor, n: usize, width: usize) -> VendorModels {
    let models = (0..n).map(|i| ModelEntry { id: format!("{i:0>w$}", w = width), name: "n".repeat(width) }).collect();
    VendorModels::from_list(v, models)
}

#[test]
fn 回報上限_每家五十筆_超過截斷並說明_跟讀取上限是兩回事() {
    let r = limit_for_report(vec![many(Vendor::Codex, 60, 5), many(Vendor::Gemini, 10, 5)]);
    assert_eq!((r[0].models.len(), r[0].status), (REPORT_MAX_MODELS, Status::Ok));
    assert!(r[0].reason.contains("截斷") && r[0].reason.contains("60"), "{}", r[0].reason);
    assert!(r[1].models.len() == 10 && r[1].reason.is_empty(), "沒超過的不動");
    assert_ne!(REPORT_MAX_BYTES, run::STDOUT_CAP, "回報上限與讀取上限各自獨立");
}

#[test]
fn 回報上限_照序列化後的_json_大小算_每家有保底_排最後的_pi_不會被吃光() {
    // 每筆 id 90＋name 90 位元組、序列化後約 205；每家 50 筆約 10 KB，四家合計遠超 24000
    let all: Vec<VendorModels> = Vendor::ALL.iter().map(|v| many(*v, 50, 90)).collect();
    let r = limit_for_report(all);
    let json = serde_json::to_vec(&r).unwrap().len();
    assert!(json <= REPORT_MAX_BYTES, "序列化後 {json} 位元組超過上限");
    assert!(r[1].models.len() < 50 && r[1].reason.contains("截斷"), "中間的被截（總額不夠）：{}", r[1].models.len());
    let last = &r[Vendor::ALL.len() - 1];
    assert_eq!(last.vendor, "pi", "pi 要排最後才吃得到保底");
    assert_eq!(last.status, Status::Ok, "pi 有保底額度，不會變 Error");
    let floor_fit = REPORT_FLOOR_BYTES / 210;
    assert!(last.models.len() >= floor_fit - 1, "pi 至少拿到保底的 {floor_fit} 筆上下，實得 {}", last.models.len());
    assert!(last.reason.contains("截斷"), "{}", last.reason);
}

#[test]
fn 回報上限_只算代號與顯示名會低估_跳脫字元與欄位也要算進去() {
    // 顯示名全是要跳脫的雙引號：位元組數是 name.len() 的兩倍
    let q = VendorModels::from_list(Vendor::Codex, (0..40).map(|i| ModelEntry { id: format!("m{i}"), name: "\"".repeat(80) }).collect());
    let raw: usize = q.models.iter().map(|m| m.id.len() + m.name.len()).sum();
    let r = limit_with(vec![q], 50, 3_000, 0);
    let json = serde_json::to_vec(&r).unwrap().len();
    assert!(json <= 3_000, "序列化後 {json}（舊算法只算 {raw} 會放進太多）");
    assert!(r[0].models.len() < 40);
}

#[test]
fn 回報上限_一筆都放不下的改成_error() {
    let big = VendorModels::from_list(Vendor::Pi, vec![ModelEntry { id: "m".into(), name: "n".repeat(80) }]);
    let r = limit_with(vec![big], 50, 100, 0);
    assert_eq!((r[0].status, r[0].code, r[0].models.len()), (Status::Error, Some(Code::TooLarge), 0));
    assert!(r[0].reason.contains("超過回報上限"));
}

#[test]
fn 回報上限_pi_最多兩百筆_其他家五十筆() {
    let r = limit_for_report(vec![many(Vendor::Codex, 120, 3), many(Vendor::Pi, 250, 3)]);
    assert_eq!(r[0].models.len(), REPORT_MAX_MODELS);
    assert_eq!(r[1].models.len(), PI_REPORT_MAX_MODELS, "pi 比 pi_models 的 200 筆少會退化");
    assert!(serde_json::to_vec(&r).unwrap().len() <= REPORT_MAX_BYTES);
}

fn leak() -> &'static ProbeCache {
    Box::leak(Box::default())
}
fn ok(v: Vendor) -> VendorModels {
    VendorModels::from_list(v, vec![ModelEntry { id: "m".into(), name: "M".into() }])
}

#[test]
fn claude_固定讀不到_不寫死任何清單() {
    let r = crate::rt::block_on(probe_uncached(Vendor::Claude, true));
    assert_eq!((r.status, r.code, r.models.len(), r.vendor.as_str()), (Status::Unavailable, Some(Code::Unsupported), 0, "claude"));
    assert!(r.reason.contains("--model"));
}

#[test]
fn 結構序列化_給後台與前端的欄位名_reason_絕不輸出() {
    let j = serde_json::to_value(ok(Vendor::Codex)).unwrap();
    assert_eq!(j, serde_json::json!({ "vendor": "codex", "status": "ok", "code": "ok", "models": [{ "id": "m", "name": "M" }] }));
    let e = serde_json::to_value(VendorModels::error(Vendor::Pi, Code::Timeout, "x")).unwrap();
    assert_eq!((&e["status"], &e["code"]), (&serde_json::json!("error"), &serde_json::json!("timeout")));
    assert_eq!(serde_json::to_value(VendorModels::unavailable(Vendor::Gemini, Code::NotInstalled, "x")).unwrap()["status"], "unavailable");
    // pending：沒有 code、stale、age_s 這些鍵
    assert_eq!(serde_json::to_value(VendorModels::pending(Vendor::Pi)).unwrap(), serde_json::json!({ "vendor": "pi", "status": "pending", "models": [] }));
}

#[test]
fn codex_清單標_partial_其他家與失敗不標_false_不輸出() {
    let codex = r#"{"models":[{"slug":"a-1","display_name":"A","visibility":"list","priority":1},{"slug":"hid","visibility":"hide"}]}"#;
    let r = VendorModels::from_text(Vendor::Codex, codex);
    assert!(r.partial, "Codex 的清單不保證完整");
    assert_eq!(r.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["a-1"], "隱藏的不列");
    assert_eq!(serde_json::to_value(&r).unwrap()["partial"], true);
    let agy = VendorModels::from_text(Vendor::Gemini, "x-1\tX\n");
    assert!(!agy.partial && serde_json::to_value(&agy).unwrap().get("partial").is_none());
    let bad = VendorModels::from_text(Vendor::Codex, "not json");
    assert!(!bad.partial && serde_json::to_value(&bad).unwrap().get("partial").is_none());
    assert!(!ok(Vendor::Codex).partial, "只有探測的解析結果會標，手建的不標");
    let (c, t0) = (leak(), Instant::now());
    c.put(Vendor::Codex, r, t0);
    c.put(Vendor::Codex, VendorModels::error(Vendor::Codex, Code::Timeout, "逾時"), t0 + Duration::from_secs(700));
    let kept = c.current(Vendor::Codex, t0 + Duration::from_secs(710));
    assert!(kept.stale && kept.partial);
    let big = VendorModels { partial: true, ..VendorModels::from_list(Vendor::Codex, vec![ModelEntry { id: "m".into(), name: "n".repeat(80) }]) };
    assert!(!limit_with(vec![big], 50, 100, 0)[0].partial);
}

#[test]
fn 上傳的摘要裡沒有_reason_也沒有原因原文() {
    // 原因原文帶路徑、帳號、環境值：每一種失敗與沿用舊清單，序列化後都不能出現
    let secret = r"C:\Users\someone\.pi\token=SECRET123";
    let all = vec![
        VendorModels::error(Vendor::Codex, Code::SpawnFailed, secret),
        VendorModels::unavailable(Vendor::Gemini, Code::NotInstalled, secret),
        VendorModels { stale: true, age_s: Some(9), reason: secret.into(), ..ok(Vendor::Pi) },
        ok(Vendor::Claude),
    ];
    let text = serde_json::to_string(&to_report_value(&limit_for_report(all))).unwrap();
    assert!(!text.contains("reason") && !text.contains("SECRET123") && !text.contains("someone"), "{text}");
}

const WIRE: &str = include_str!("../../../../../shared/test-vectors/launcher-models-wire.json");

fn wire_models() -> serde_json::Value {
    serde_json::from_str::<serde_json::Value>(WIRE).unwrap()["models"].clone()
}

fn entry(id: &str, label: &str) -> ModelEntry {
    ModelEntry { id: id.into(), name: label.into() }
}

fn wire_sample() -> Vec<VendorModels> {
    let t0 = Instant::now();
    let c = leak();
    c.put(Vendor::Gemini, VendorModels::from_list(Vendor::Gemini, vec![entry("gemini-4-argon-medium", "Gemini 4 Argon (Medium)")]), t0);
    c.put(Vendor::Gemini, VendorModels::error(Vendor::Gemini, Code::Timeout, "逾時"), t0 + Duration::from_secs(700));
    let gemini = c.lookup(Vendor::Gemini, t0 + Duration::from_secs(1260)).unwrap().0;
    vec![
        VendorModels { partial: true, ..VendorModels::from_list(Vendor::Codex, vec![entry("gpt-6-luna", "GPT-6 Luna"), entry("gpt-5.6-terra", "GPT-5.6 Terra")]) },
        gemini,
        VendorModels::pending(Vendor::Pi),
        claude_unsupported(),
    ]
}

#[test]
fn wire_樣本_真的序列化結果與共用樣本逐字相同() {
    assert_eq!(to_report_value(&limit_for_report(wire_sample())), wire_models(), "形狀改了：後台 sanitizeModels 與這份樣本要一起改");
}

fn backend_accepts(v: &serde_json::Value) -> Result<(), String> {
    let arr = v.as_array().ok_or("models 不是陣列")?;
    if arr.len() > 8 {
        return Err("超過 8 家".into());
    }
    let vendor_ok = |s: &str| s.len() <= 20 && s.chars().next().is_some_and(|c| c.is_ascii_lowercase()) && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    for e in arr {
        let o = e.as_object().ok_or("不是物件")?;
        for k in o.keys() {
            if !["vendor", "status", "code", "stale", "age_s", "partial", "models"].contains(&k.as_str()) {
                return Err(format!("後台不收的欄位：{k}"));
            }
        }
        if !vendor_ok(o["vendor"].as_str().ok_or("vendor")?) {
            return Err("vendor 不合格".into());
        }
        if !["ok", "unavailable", "error", "pending"].contains(&o["status"].as_str().ok_or("status")?) {
            return Err("status 不合格".into());
        }
        if let Some(c) = o.get("code") {
            if !Code::ALL.iter().any(|k| serde_json::to_value(k).unwrap() == *c) {
                return Err("code 不合格".into());
            }
        }
        if o.get("stale").is_some_and(|s| !s.is_boolean()) {
            return Err("stale 要布林".into());
        }
        if o.get("age_s").is_some_and(|a| !a.as_u64().is_some_and(|n| n <= 31_536_000)) {
            return Err("age_s 不合格".into());
        }
        if o.get("partial").is_some_and(|p| p != &serde_json::Value::Bool(true)) {
            return Err("partial 只收布林 true".into());
        }
        let list = o["models"].as_array().ok_or("models")?;
        if list.len() > 200 {
            return Err("每家超過 200 筆".into());
        }
        for m in list {
            let (id, name) = (m["id"].as_str().ok_or("id")?, m["name"].as_str().ok_or("name")?);
            let n = name.chars().count();
            if !valid_model_id(id) || n < 1 || n > 80 || name.chars().any(|c| c.is_control() || parse::is_format_char(c)) {
                return Err(format!("型號不合格：{id}"));
            }
        }
    }
    if serde_json::to_vec(v).unwrap().len() > 24_000 {
        return Err("超過 24000 位元組".into());
    }
    Ok(())
}

#[test]
fn wire_後台會收下_樣本與最大量的真輸出都過後台的規則() {
    assert_eq!(backend_accepts(&wire_models()), Ok(()));
    let big: Vec<VendorModels> = Vendor::ALL.iter().map(|v| many(*v, 300, 40)).collect();
    let out = to_report_value(&limit_for_report(big));
    assert_eq!(backend_accepts(&out), Ok(()), "{}", serde_json::to_string(&out).unwrap().len());
    let mut bad = wire_models();
    bad[0]["reason"] = "x".into();
    assert!(backend_accepts(&bad).is_err());
    for partial in [serde_json::json!(false), serde_json::json!("true"), serde_json::json!(1), serde_json::Value::Null] {
        let mut bad = wire_models();
        bad[0]["partial"] = partial;
        assert!(backend_accepts(&bad).is_err());
    }
}

#[test]
fn 固定代碼_八個值與後台逐字相同_每種失敗都有對應() {
    let names: Vec<String> = Code::ALL.iter().map(|c| serde_json::to_value(c).unwrap().as_str().unwrap().to_string()).collect();
    assert_eq!(names, ["ok", "not_installed", "not_logged_in", "timeout", "too_large", "parse_failed", "spawn_failed", "unsupported"]);
    assert_eq!(code_of(&RunFail::Timeout), Code::Timeout);
    assert_eq!(code_of(&RunFail::TooLarge), Code::TooLarge);
    assert_eq!(code_of(&RunFail::Spawn("x".into())), Code::SpawnFailed);
    assert_eq!(code_of(&RunFail::Exit(Some(1))), Code::SpawnFailed);
    assert_eq!(code_of(&RunFail::Io("x".into())), Code::SpawnFailed);
    assert_eq!(VendorModels::from_list(Vendor::Pi, vec![]).code, Some(Code::NotLoggedIn), "沒列出任何型號＝多半沒登入");
    assert_eq!(ok(Vendor::Pi).code, Some(Code::Ok));
}

#[test]
fn 快取_成功十分鐘_失敗只一分鐘() {
    let c = leak();
    let t0 = Instant::now();
    c.put(Vendor::Codex, ok(Vendor::Codex), t0);
    c.put(Vendor::Pi, VendorModels::error(Vendor::Pi, Code::SpawnFailed, "壞了"), t0);
    assert!(c.fresh(Vendor::Codex, t0 + OK_TTL - Duration::from_secs(1)).is_some());
    assert!(c.fresh(Vendor::Codex, t0 + OK_TTL + Duration::from_secs(1)).is_none());
    assert!(c.fresh(Vendor::Pi, t0 + FAIL_TTL - Duration::from_secs(1)).is_some());
    assert!(c.fresh(Vendor::Pi, t0 + FAIL_TTL + Duration::from_secs(1)).is_none(), "失敗只記 1 分鐘，不能拖到 10 分鐘");
    assert!(c.fresh(Vendor::Gemini, t0).is_none());
}

#[test]
fn 第一次回報不等_先回尚未讀取_同時只排一個重查_做完後讀快取() {
    let c = leak();
    let t0 = Instant::now();
    let (v, claim) = c.begin(Vendor::Codex, t0);
    assert_eq!((v.status, v.code, v.reason.as_str()), (Status::Pending, None, "尚未讀取"), "還在讀＝pending，不是「讀不到」");
    let claim = claim.expect("第一次要排一個重查");
    assert!(c.begin(Vendor::Codex, t0).1.is_none(), "同時只跑一個");
    assert!(c.begin(Vendor::Pi, t0).1.is_some(), "別家不受影響");
    claim.finish(ok(Vendor::Codex));
    let (v, claim) = c.begin(Vendor::Codex, Instant::now());
    assert!(v.status == Status::Ok && claim.is_none(), "新鮮的直接讀快取，不再排");
}

#[test]
fn 過期先用舊的_背景再查一次_重查中途_panic_旗標照樣放開() {
    let c = leak();
    let t0 = Instant::now();
    c.put(Vendor::Codex, ok(Vendor::Codex), t0);
    let later = t0 + OK_TTL + Duration::from_secs(1);
    let (v, claim) = c.begin(Vendor::Codex, later);
    assert_eq!(v.status, Status::Ok, "過期時先用舊的");
    let claim = claim.unwrap();
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
        let _held = claim;
        panic!("探測壞了");
    }));
    assert!(r.is_err());
    assert!(c.begin(Vendor::Codex, later).1.is_some(), "panic 後旗標放開，下一輪還會重查");
}

fn os(pairs: &[(&str, &str)]) -> Vec<(OsString, OsString)> {
    pairs.iter().map(|(k, v)| (OsString::from(k), OsString::from(v))).collect()
}
fn names(v: &[(String, String)]) -> Vec<String> {
    let mut n: Vec<String> = v.iter().map(|(k, _)| k.to_uppercase()).collect();
    n.sort();
    n
}
/// 不是合法 UTF-8 的字串（Windows 是孤立的代理碼元，其他系統是 0xFF）
fn bad_os() -> OsString {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        OsString::from_wide(&[0x61, 0xD800, 0x62])
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        OsString::from_vec(vec![b'a', 0xFF, b'b'])
    }
}

const USER_ENV: [(&str, &str); 9] = [
    ("PATH", "/bin"),
    ("AWS_PROFILE", "p"),
    ("GOOGLE_APPLICATION_CREDENTIALS", "g"),
    ("HTTP_PROXY", "http://x"),
    ("NO_PROXY", "localhost"),
    ("NVM_DIR", "/n"),
    ("NODE_EXTRA_CA_CERTS", "c"),
    ("ANTHROPIC_API_KEY", "pi-provider-key"),
    ("PI_CODING_AGENT_DIR", "d"),
];

#[test]
fn pi_環境_繼承整份_只擋_asn_自己的金鑰() {
    let mut vars = os(&USER_ENV);
    vars.extend(os(&[("ASN_RELAY_KEY", "k"), ("asn_relay_anon_key", "a"), ("IRORI_RELAY_KEY", "k2"), ("Irori_Relay_Anon_Key", "a2")]));
    let got = pi_env_from(&vars);
    let n = names(&got);
    for k in ["ASN_RELAY_KEY", "ASN_RELAY_ANON_KEY", "IRORI_RELAY_KEY", "IRORI_RELAY_ANON_KEY"] {
        assert!(!n.contains(&k.to_string()), "{k} 不能傳給子程序：{n:?}");
    }
    for (k, v) in USER_ENV {
        assert!(got.iter().any(|(gk, gv)| gk == k && gv == v), "{k} 應該照樣傳下去（AWS／代理／nvm／提供者金鑰是 pi 自己要讀的）：{n:?}");
    }
}

#[test]
fn agy_與_codex_環境_各走既有規則() {
    let mut vars = os(&USER_ENV);
    vars.extend(os(&[("ASN_RELAY_KEY", "k"), ("OPENAI_API_KEY", "o"), ("CODEX_HOME", "/c"), ("CODEX_THREAD_ID", "t"), ("USERPROFILE", "C:/u")]));
    let agy = names(&agy_env_from(&vars));
    assert_eq!(agy, ["PATH", "USERPROFILE"], "agy＝acp_clean_env 白名單，與工作者原生通道相同");
    let codex = codex_env_from(&vars);
    let n = names(&codex);
    assert!(n.contains(&"CODEX_HOME".into()) && n.contains(&"AWS_PROFILE".into()) && n.contains(&"HTTP_PROXY".into()), "{n:?}");
    for k in ["ASN_RELAY_KEY", "OPENAI_API_KEY", "CODEX_THREAD_ID"] {
        assert!(!n.contains(&k.to_string()), "{k} 不能傳給 Codex：{n:?}");
    }
}

#[test]
fn 環境裡有非_utf8_的變數_不_panic_也不整份丟掉_只略過那一個() {
    let mut vars = os(&[("PATH", "/bin"), ("AWS_PROFILE", "p"), ("HOME", "/h")]);
    vars.push((OsString::from("BAD_VALUE"), bad_os()));
    vars.push((bad_os(), OsString::from("v")));
    vars.push((OsString::from("HTTP_PROXY"), OsString::from("http://x")));
    assert!(bad_os().to_str().is_none(), "測試資料本身要不是 UTF-8");
    let all = utf8_vars(&vars);
    assert_eq!(all.len(), 4, "壞的兩個略過、其餘都在：{all:?}");
    let pi = names(&pi_env_from(&vars));
    assert!(pi.contains(&"AWS_PROFILE".into()) && pi.contains(&"HTTP_PROXY".into()) && !pi.contains(&"BAD_VALUE".into()), "{pi:?}");
    assert!(names(&agy_env_from(&vars)).contains(&"PATH".into()));
    assert!(names(&codex_env_from(&vars)).contains(&"HOME".into()));
    // 真的環境也走 vars_os：不會 panic
    let _ = (pi_env(), os_vars());
}

fn fail(v: Vendor, why: &str) -> VendorModels {
    VendorModels::error(v, Code::Timeout, why)
}

#[test]
fn 重查失敗不蓋掉上次成功的清單_沿用舊的並註明_一分鐘後再試() {
    let c = leak();
    let t0 = Instant::now();
    c.put(Vendor::Pi, ok(Vendor::Pi), t0);
    let t1 = t0 + OK_TTL + Duration::from_secs(1);
    c.put(Vendor::Pi, fail(Vendor::Pi, "pi 逾時沒有回應"), t1);
    let (v, fresh) = c.lookup(Vendor::Pi, t1).unwrap();
    assert_eq!((v.status, v.models.len()), (Status::Ok, 1), "舊清單還在");
    assert!(v.reason.contains("重查失敗，沿用上次的清單") && v.reason.contains("逾時"), "{}", v.reason);
    assert!(fresh);
    assert!(c.fresh(Vendor::Pi, t1 + FAIL_TTL - Duration::from_secs(1)).is_some());
    assert!(c.fresh(Vendor::Pi, t1 + FAIL_TTL + Duration::from_secs(1)).is_none(), "沿用舊清單也只記 1 分鐘，不能拖 10 分鐘");
    // 連續失敗：仍沿用最初那份
    c.put(Vendor::Pi, fail(Vendor::Pi, "第二次也壞了"), t1 + Duration::from_secs(120));
    let (v, _) = c.lookup(Vendor::Pi, t1 + Duration::from_secs(120)).unwrap();
    assert_eq!(v.models.len(), 1);
    assert!(v.reason.contains("第二次") && !v.reason.contains("逾時"), "{}", v.reason);
    // 之後成功就換成新的、不再標沿用
    c.put(Vendor::Pi, ok(Vendor::Pi), t1 + Duration::from_secs(200));
    assert_eq!(c.lookup(Vendor::Pi, t1 + Duration::from_secs(200)).unwrap().0.reason, "");
    // 本來就沒有成功過的：照舊記失敗
    c.put(Vendor::Codex, fail(Vendor::Codex, "壞了"), t0);
    assert_eq!(c.lookup(Vendor::Codex, t0).unwrap().0.status, Status::Error);
    // 沒裝（Unavailable）是真的結果，不當成失敗保留舊清單
    c.put(Vendor::Pi, VendorModels::unavailable(Vendor::Pi, Code::NotInstalled, "這台電腦找不到 pi"), t1 + Duration::from_secs(300));
    assert_eq!(c.lookup(Vendor::Pi, t1 + Duration::from_secs(300)).unwrap().0.status, Status::Unavailable);
}

#[test]
fn 沿用舊清單_標_stale_code_是這次失敗的原因_age_s_從上次成功起算_成功後清掉() {
    let c = leak();
    let t0 = Instant::now();
    c.put(Vendor::Pi, ok(Vendor::Pi), t0);
    let t1 = t0 + OK_TTL + Duration::from_secs(1);
    c.put(Vendor::Pi, VendorModels::error(Vendor::Pi, Code::Timeout, "逾時"), t1);
    let (v, _) = c.lookup(Vendor::Pi, t1 + Duration::from_secs(20)).unwrap();
    assert_eq!((v.status, v.stale, v.code), (Status::Ok, true, Some(Code::Timeout)));
    assert_eq!(v.age_s, Some(OK_TTL.as_secs() + 21), "距上次成功，不是距這次失敗");
    // 連續失敗：age_s 仍從最初那次成功算，code 換成最新的原因
    c.put(Vendor::Pi, VendorModels::error(Vendor::Pi, Code::SpawnFailed, "壞了"), t1 + Duration::from_secs(100));
    let (v, _) = c.lookup(Vendor::Pi, t1 + Duration::from_secs(100)).unwrap();
    assert_eq!((v.code, v.age_s), (Some(Code::SpawnFailed), Some(OK_TTL.as_secs() + 101)));
    // 序列化：stale／age_s／code 都在，reason 不在
    let j = serde_json::to_value(&v).unwrap();
    assert_eq!((j["stale"].clone(), j["age_s"].clone(), j["code"].clone(), j.get("reason")), (true.into(), (OK_TTL.as_secs() + 101).into(), "spawn_failed".into(), None));
    // 成功後 stale／age_s 清掉
    c.put(Vendor::Pi, ok(Vendor::Pi), t1 + Duration::from_secs(200));
    let (v, _) = c.lookup(Vendor::Pi, t1 + Duration::from_secs(250)).unwrap();
    assert_eq!((v.stale, v.age_s, v.code), (false, None, Some(Code::Ok)));
    let j = serde_json::to_value(&v).unwrap();
    assert!(j.get("stale").is_none() && j.get("age_s").is_none(), "沒有 stale 時不輸出這兩個鍵：{j}");
}

#[test]
fn 沒安裝記十分鐘_沒登入與失敗只記一分鐘() {
    let c = leak();
    let t0 = Instant::now();
    c.put(Vendor::Pi, VendorModels::unavailable(Vendor::Pi, Code::NotInstalled, "找不到"), t0);
    c.put(Vendor::Codex, VendorModels::unavailable(Vendor::Codex, Code::NotLoggedIn, "沒登入"), t0);
    assert!(c.fresh(Vendor::Pi, t0 + NOT_INSTALLED_TTL - Duration::from_secs(1)).is_some());
    assert!(c.fresh(Vendor::Pi, t0 + NOT_INSTALLED_TTL + Duration::from_secs(1)).is_none());
    assert!(c.fresh(Vendor::Codex, t0 + FAIL_TTL + Duration::from_secs(1)).is_none());
}

#[test]
fn claude_每輪回報都不排背景工作_永遠回不支援() {
    let c = leak();
    let t0 = Instant::now();
    for i in 0..3 {
        let (v, claim) = c.begin(Vendor::Claude, t0 + Duration::from_secs(i * 3600));
        assert_eq!((v.status, v.code), (Status::Unavailable, Some(Code::Unsupported)));
        assert!(claim.is_none(), "Claude 不該排重查（第 {i} 輪）");
    }
    assert!(c.begin(Vendor::Codex, t0).1.is_some(), "其他家照舊");
}

#[test]
fn 同一家同時只跑一個_手動重讀與背景重查共用旗標() {
    let c = leak();
    let a = c.claim(Vendor::Codex).expect("第一個搶到");
    assert!(c.claim(Vendor::Codex).is_none(), "已經有人在查");
    assert!(c.begin(Vendor::Codex, Instant::now()).1.is_none(), "背景重查也排不進去");
    // probe_in(force)：旗標被佔著時不能同時再開一個（fetch 要等對方放掉旗標之後才跑），
    // 對方做完後自己補查一次，回的是補查的結果（不是對方按下之前開始的那份）
    let a_done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (a_done2, a_done3) = (a_done.clone(), a_done.clone());
    let ran = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let ran2 = ran.clone();
    let h = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        a_done2.store(true, std::sync::atomic::Ordering::SeqCst);
        a.finish(VendorModels::from_list(Vendor::Codex, vec![entry("old", "Old")]));
    });
    let got = crate::rt::block_on(probe_in(c, Vendor::Codex, true, move || async move {
        assert!(a_done3.load(std::sync::atomic::Ordering::SeqCst), "別人還在查時，force 不能再開一個同家 CLI");
        ran2.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        VendorModels::from_list(Vendor::Codex, vec![entry("new", "New")])
    }));
    h.join().unwrap();
    assert_eq!(ran.load(std::sync::atomic::Ordering::SeqCst), 1, "force 等完後補查剛好一次");
    assert_eq!((got.status, got.models[0].id.as_str()), (Status::Ok, "new"), "回的是按下之後才讀到的");
    // 非 force 撞上別人在查：照舊只等、不補查
    assert!(c.claim(Vendor::Codex).is_some(), "旗標放開");
    let c = leak();
    let a = c.claim(Vendor::Codex).unwrap();
    let h = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        a.finish(ok(Vendor::Codex));
    });
    let got = crate::rt::block_on(probe_in(c, Vendor::Codex, false, || async { fail(Vendor::Codex, "非 force 不該補查") }));
    h.join().unwrap();
    assert_eq!((got.status, got.models[0].id.as_str()), (Status::Ok, "m"), "非 force：等別人查完、讀它的結果，不自己補查");
    let c = leak();
    // 沒人在查時 force 會自己查，且查完放掉旗標
    let got = crate::rt::block_on(probe_in(c, Vendor::Codex, true, || async { ok(Vendor::Codex) }));
    assert_eq!(got.status, Status::Ok);
    assert!(c.claim(Vendor::Codex).is_some(), "查完旗標放開");
}

// ---- 一審補件 ① reason 在本機要記（遮罩）、Debug 不印原文 ----

const SECRET_REASON: &str = r"pi 起不來：C:\Users\someone\.pi\bin\pi.exe token=SECRET123 /home/alice/x ey0123456789abcdef0123456789abcdef0123456789";

fn assert_no_raw(text: &str) {
    for raw in ["someone", "SECRET123", "alice", "ey0123456789abcdef0123456789abcdef0123456789"] {
        assert!(!text.contains(raw), "不該出現原文 {raw}：{text}");
    }
}

#[test]
fn 失敗時寫一行記錄_有廠牌_代碼_遮罩後的原因() {
    let line = failure_log_line(&VendorModels::error(Vendor::Pi, Code::SpawnFailed, SECRET_REASON)).unwrap();
    assert!(line.starts_with("[型號探測] vendor=pi status=error code=spawn_failed reason="), "{line}");
    assert_no_raw(&line);
    assert!(line.contains('~') && line.contains("<隱藏>"), "{line}");
    // 沒讀到型號的每一種都記；讀到了與讀取中不記
    assert!(failure_log_line(&VendorModels::unavailable(Vendor::Gemini, Code::NotInstalled, "找不到 agy")).unwrap().contains("code=not_installed"));
    assert!(failure_log_line(&ok(Vendor::Codex)).is_none());
    assert!(failure_log_line(&VendorModels::pending(Vendor::Pi)).is_none());
}

#[test]
fn 寫入快取時每次非_ok_都記一行_含沿用舊清單_原文不外漏() {
    let c = leak();
    let t0 = Instant::now();
    let mut lines: Vec<String> = Vec::new();
    c.put_logged(Vendor::Pi, ok(Vendor::Pi), t0, &mut |l| lines.push(l.to_string()));
    assert!(lines.is_empty(), "成功不記");
    let t1 = t0 + OK_TTL + Duration::from_secs(1);
    c.put_logged(Vendor::Pi, VendorModels::error(Vendor::Pi, Code::Timeout, SECRET_REASON), t1, &mut |l| lines.push(l.to_string()));
    assert_eq!(lines.len(), 1, "沿用舊清單（stale）也要記：{lines:?}");
    assert!(lines[0].contains("stale=true") && lines[0].contains("code=timeout") && lines[0].contains("沿用上次的清單"), "{}", lines[0]);
    c.put_logged(Vendor::Codex, VendorModels::unavailable(Vendor::Codex, Code::NotInstalled, SECRET_REASON), t0, &mut |l| lines.push(l.to_string()));
    c.put_logged(Vendor::Gemini, VendorModels::error(Vendor::Gemini, Code::ParseFailed, SECRET_REASON), t0, &mut |l| lines.push(l.to_string()));
    assert_eq!(lines.len(), 3);
    lines.iter().for_each(|l| assert_no_raw(l));
    // put 本身走 elog!（寫 ui.log）：守門，免得有人把記錄那行拿掉
    let src = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
    assert!(src.contains(r#"self.put_logged(vendor, value, now, &mut |line| elog!("{line}"))"#));
}

#[test]
fn debug_輸出不印原因原文() {
    let v = VendorModels::error(Vendor::Pi, Code::SpawnFailed, SECRET_REASON);
    let d = format!("{v:?} {:?}", vec![v.clone()]);
    assert_no_raw(&d);
    assert!(d.contains("已遮蔽") && d.contains("vendor"), "{d}");
    let e = format!("{:?} {:?}", RunFail::Spawn(SECRET_REASON.into()), RunFail::Io(SECRET_REASON.into()));
    assert_no_raw(&e);
    assert_eq!(format!("{:?}", RunFail::Exit(Some(3))), "Exit(Some(3))");
    assert_eq!(Code::ALL.map(|c| c.as_str().to_string()).to_vec(), Code::ALL.map(|c| serde_json::to_value(c).unwrap().as_str().unwrap().to_string()).to_vec());
}

// ---- 一審補件 ② 有輸出卻解析出 0 筆＝parse_failed ----

fn kind(v: &VendorModels) -> (Status, Option<Code>) {
    (v.status, v.code)
}

#[test]
fn 有輸出但解析出零筆_每一家都是_parse_failed_不叫人去登入() {
    let pf = (Status::Error, Some(Code::ParseFailed));
    // pi：有文字但不是表格
    assert_eq!(kind(&VendorModels::from_text(Vendor::Pi, "Something unexpected happened\n")), pf);
    assert_eq!(kind(&VendorModels::from_text(Vendor::Pi, "No models available.")), pf);
    // agy：有輸出但沒有任何「代號<Tab>顯示名」
    assert_eq!(kind(&VendorModels::from_text(Vendor::Gemini, "Error: something odd\nsee docs\n")), pf);
    assert_eq!(kind(&VendorModels::from_text(Vendor::Gemini, "bad id\tX\n")), pf, "有行但代號全不合法");
    // Codex：合法 JSON 但沒有 list 型號（空陣列、全 hide）；不是合法 JSON；缺 models
    assert_eq!(kind(&VendorModels::from_text(Vendor::Codex, r#"{"models":[]}"#)), pf);
    assert_eq!(kind(&VendorModels::from_text(Vendor::Codex, r#"{"models":[{"slug":"a","visibility":"hide"}]}"#)), pf);
    assert_eq!(kind(&VendorModels::from_text(Vendor::Codex, "not json")), pf);
    assert_eq!(kind(&VendorModels::from_text(Vendor::Codex, "{}")), pf);
    for t in [r#"{"models":[]}"#, "x"] {
        assert_ne!(VendorModels::from_text(Vendor::Codex, t).code, Some(Code::NotLoggedIn), "Codex 不需要登入");
    }
}

// ---- #2353 第④階段：Grok ----

const GROK_IN: &str = include_str!("../../../tests/fixtures/grok-models/logged-in.txt");
const GROK_OUT: &str = include_str!("../../../tests/fixtures/grok-models/not-logged-in.txt");
const GROK_OLD: &str = include_str!("../../../tests/fixtures/grok-models/old-version.txt");
const CODEX_FIXTURE: &str = include_str!("../../../tests/fixtures/codex-models/debug-models.json");

#[test]
fn grok_廠牌明列_all_七家_pi_最後_id_與執行檔() {
    assert_eq!(Vendor::ALL, [Vendor::Claude, Vendor::Codex, Vendor::Gemini, Vendor::Grok, Vendor::Minimax, Vendor::Muse, Vendor::Pi]);
    assert_eq!((Vendor::Grok.id(), Vendor::Grok.binary()), ("grok", "grok"));
    assert_eq!(Vendor::from_id("grok"), Some(Vendor::Grok));
    assert!(include_str!("mod.rs").split("#[cfg(test)]").next().unwrap().contains("super::resolve_binary(v.binary())"));
    assert!(include_str!("../../launch/profiles.rs").contains(r#"resolve_binary("grok")"#));
}

#[test]
fn grok_已登入_清單可用_顯示名是代號() {
    let r = VendorModels::from_text(Vendor::Grok, GROK_IN);
    assert_eq!((r.vendor.as_str(), r.status, r.code, r.reason.as_str()), ("grok", Status::Ok, Some(Code::Ok), ""));
    assert_eq!(r.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["grok-9-sample", "grok-9-mini", "grok-8-legacy"]);
}

#[test]
fn grok_三種讀不到各有各的代碼_原因進_log_不上雲() {
    // 未登入：結束碼 0、照樣列型號，但清單不當可用
    let out = VendorModels::from_text(Vendor::Grok, GROK_OUT);
    assert_eq!(kind(&out), (Status::Unavailable, Some(Code::NotLoggedIn)));
    assert!(out.models.is_empty(), "未登入的清單不能當可用型號");
    // 版本太舊：沒有 models 指令
    let old = VendorModels::from_text(Vendor::Grok, GROK_OLD);
    assert_eq!((kind(&old), old.models.len()), ((Status::Unavailable, Some(Code::Unsupported)), 0));
    // 指令失敗（結束碼非 0、逾時、起不來）走 code_of
    assert_eq!(code_of(&RunFail::Exit(Some(1))), Code::SpawnFailed);
    assert_eq!(code_of(&RunFail::Timeout), Code::Timeout);
    assert_eq!(code_of(&RunFail::Spawn("x".into())), Code::SpawnFailed);
    // 讀不懂（空輸出、第一行不認得、已登入卻沒有型號）＝解析失敗
    for t in ["", "  \n", "Welcome\nAvailable models:\n  * a-1\n", "You are logged in with x.\nAvailable models:\n"] {
        assert_eq!(kind(&VendorModels::from_text(Vendor::Grok, t)), (Status::Error, Some(Code::ParseFailed)), "{t:?}");
    }
    // 原因原文只進 log（遮罩後），不上雲
    let line = failure_log_line(&out).unwrap();
    assert!(line.starts_with("[型號探測] vendor=grok status=unavailable code=not_logged_in"), "{line}");
    let wire = serde_json::to_string(&to_report_value(&limit_for_report(vec![out, old]))).unwrap();
    assert!(!wire.contains("reason") && !wire.contains("grok models"), "{wire}");
}

#[test]
fn grok_from_text_每家明列_不再把非_pi_非_agy_都當_codex() {
    // Codex 的解析器吃不到 grok 的輸出（以前 `_ =>` 會讓 Grok 走這條）
    assert_eq!(kind(&VendorModels::from_text(Vendor::Codex, GROK_IN)), (Status::Error, Some(Code::ParseFailed)));
    // Grok 的解析器也不吃 Codex 的 JSON
    assert_eq!(kind(&VendorModels::from_text(Vendor::Grok, CODEX_FIXTURE)), (Status::Error, Some(Code::ParseFailed)));
    // Claude 不走任何解析器
    assert_eq!(kind(&VendorModels::from_text(Vendor::Claude, GROK_IN)), (Status::Unavailable, Some(Code::Unsupported)));
    // 守門：from_text 與 probe_uncached 不准用 `_ =>` 兜底
    let src = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
    for f in ["pub fn from_text", "pub async fn probe_uncached"] {
        let body = src.split(f).nth(1).unwrap().split("\n}").next().unwrap();
        assert!(!body.contains("_ =>") && body.contains("Vendor::Grok"), "{f} 要明列每家");
    }
}

const HELP_WITH: &str = include_str!("../../../tests/fixtures/grok-models/help-with-models.txt");
const HELP_WITHOUT: &str = include_str!("../../../tests/fixtures/grok-models/help-without-models.txt");

/// 假 runner：記下每次呼叫的參數；--help 回 `help`（Err＝--help 自己失敗），models 回 `models`
fn run_probe_grok(help: Result<&str, RunFail>, models: Result<&str, RunFail>) -> (VendorModels, Vec<String>) {
    let calls = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let c2 = calls.clone();
    let (help, models) = (help.map(String::from), models.map(String::from));
    let r = crate::rt::block_on(probe_grok(move |args, _| {
        c2.lock().unwrap().push(args.join(" "));
        std::future::ready(if args == ["--help"] { help.clone() } else { models.clone() })
    }));
    let got = calls.lock().unwrap().clone();
    (r, got)
}

#[test]
fn grok_說明裡沒有_models_子指令_絕不跑_grok_models_直接回版本太舊() {
    // 沒有 models 子指令的舊版：models 會被當提示詞開一段真的對話。只能問 --help，不能發出 models 呼叫
    let (r, calls) = run_probe_grok(Ok(HELP_WITHOUT), Ok(GROK_IN));
    assert_eq!(calls, ["--help"], "沒有 models 子指令時不能發出 models 呼叫");
    assert_eq!((kind(&r), r.models.len()), ((Status::Unavailable, Some(Code::Unsupported)), 0));
    // 說明是空的、或是別的東西，一樣不跑
    for t in ["", "garbage", "Commands:\n"] {
        let (r, calls) = run_probe_grok(Ok(t), Ok(GROK_IN));
        assert_eq!((calls.as_slice(), kind(&r)), (["--help".to_string()].as_slice(), (Status::Unavailable, Some(Code::Unsupported))), "{t:?}");
    }
}

#[test]
fn grok_說明裡有_models_子指令_才接著跑_grok_models() {
    let (r, calls) = run_probe_grok(Ok(HELP_WITH), Ok(GROK_IN));
    assert_eq!(calls, ["--help", "models"], "先 --help、再 models");
    assert_eq!((kind(&r), r.models.len()), ((Status::Ok, Some(Code::Ok)), 3));
    // 有 models 但未登入：照樣只回未登入、清單不當可用
    let (r, calls) = run_probe_grok(Ok(HELP_WITH), Ok(GROK_OUT));
    assert_eq!((calls.len(), kind(&r), r.models.len()), (2, (Status::Unavailable, Some(Code::NotLoggedIn)), 0));
    // grok models 自己失敗（結束碼非 0、逾時）：指令失敗
    let (r, _) = run_probe_grok(Ok(HELP_WITH), Err(RunFail::Exit(Some(1))));
    assert_eq!(kind(&r), (Status::Error, Some(Code::SpawnFailed)));
    let (r, _) = run_probe_grok(Ok(HELP_WITH), Err(RunFail::Timeout));
    assert_eq!(kind(&r), (Status::Error, Some(Code::Timeout)));
}

#[test]
fn grok_help_自己失敗_照指令失敗處理_也不跑_models() {
    for (e, code) in [(RunFail::Exit(Some(2)), Code::SpawnFailed), (RunFail::Timeout, Code::Timeout), (RunFail::Spawn("x".into()), Code::SpawnFailed)] {
        let (r, calls) = run_probe_grok(Err(e), Ok(GROK_IN));
        assert_eq!((calls.as_slice(), kind(&r)), (["--help".to_string()].as_slice(), (Status::Error, Some(code))));
    }
}

#[test]
fn grok_守門_探測先問_help_再跑_models_且真探測走這條() {
    let src = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
    let body = src.split("async fn probe_grok<").nth(1).unwrap().split("\n}").next().unwrap();
    let (h, m) = (body.find(r#"&["--help"]"#).unwrap(), body.find("runner(Grok.model_list().args").unwrap());
    assert!(h < m && body.contains("grok_help_has_models"), "要先 --help、確認有 models 才跑 models");
    assert!(src.contains("Vendor::Grok => return probe_grok_real().await"), "probe_uncached 的 Grok 要走兩步探測");
    assert!(!src.contains(r#"Vendor::Grok => (&["models"]"#), "其他地方不准直接把 models 當參數送給 grok");
}

#[test]
fn grok_守門_真探測只能經_probe_grok_不准自己帶_models_參數() {
    let src = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
    // 切 probe_grok_real 本體：從函式名起，到頂層的結尾大括號（行首 `}`）；找不到起點或結尾就讓測試失敗，不能空過
    let rest = src.split("async fn probe_grok_real()").nth(1).expect("切不到 probe_grok_real（函式改名了？）");
    let end = rest.find("\n}").expect("切不到 probe_grok_real 的結尾");
    let body = &rest[..end];
    assert!(body.contains("{") && body.contains("probe_grok("), "probe_grok_real 要呼叫 probe_grok（先問 --help 再決定要不要跑 models）");
    assert!(!body.contains(r#""models""#), "probe_grok_real 不准自己帶 \"models\"，參數只能由 probe_grok 決定");
}

#[test]
fn grok_環境_與工作者原生通道同一份白名單() {
    let vars = os(&[("PATH", "/bin"), ("USERPROFILE", "C:/u"), ("XAI_API_KEY", "k"), ("ASN_RELAY_KEY", "r"), ("AWS_PROFILE", "p")]);
    assert_eq!(names(&grok_env_from(&vars)), ["PATH", "USERPROFILE"]);
}

#[test]
fn 真正空輸出照舊_pi_與_agy_是沒登入_有型號仍是_ok() {
    for blank in ["", "  \n\t ", "\u{feff}\n"] {
        assert_eq!(kind(&VendorModels::from_text(Vendor::Pi, blank)), (Status::Unavailable, Some(Code::NotLoggedIn)), "{blank:?}");
        assert_eq!(kind(&VendorModels::from_text(Vendor::Gemini, blank)), (Status::Unavailable, Some(Code::NotLoggedIn)), "{blank:?}");
    }
    assert_eq!(kind(&VendorModels::from_text(Vendor::Codex, "")), (Status::Error, Some(Code::ParseFailed)), "Codex 空輸出本來就是解析失敗");
    assert_eq!(kind(&VendorModels::from_text(Vendor::Gemini, "a-1\tA\n")), (Status::Ok, Some(Code::Ok)));
    assert_eq!(kind(&VendorModels::from_text(Vendor::Pi, "anthropic     claude-sonnet-5-5   1M  128K  yes  yes\n")), (Status::Ok, Some(Code::Ok)));
    assert_eq!(VendorModels::from_text(Vendor::Codex, r#"{"models":[{"slug":"a","visibility":"list"}]}"#).status, Status::Ok);
}

// ---- 一審補件 ③ 最大量 wire 向量（Rust 產生，Edge 與 SQL 驗證） ----

const WIRE_MAX: &str = include_str!("../../../../../shared/test-vectors/launcher-models-wire-max.json");

/// 八家（後台的家數上限）：每家 300 筆候選、id 100 字（合法最長）、顯示名 80 字（合法最長），pi 排最後
fn max_list() -> Vec<VendorModels> {
    let pad = |mut s: String, fill: char, to: usize| {
        while s.chars().count() < to {
            s.push(fill);
        }
        s
    };
    ["claude", "codex", "gemini", "grok", "kimi", "qwen", "droid", "pi"]
        .iter()
        .map(|v| VendorModels {
            vendor: v.to_string(),
            status: Status::Ok,
            code: Some(Code::Ok),
            stale: false,
            age_s: None,
            partial: false, efforts: Default::default(),
            models: (0..300).map(|i| ModelEntry { id: pad(format!("{v}-{i:03}-"), 'x', 100), name: pad(format!("{v} {i:03} "), 'N', 80) }).collect(),
            reason: String::new(),
        })
        .collect()
}

#[test]
fn wire_最大量_真輸出與共用向量逐字相同_且後台規則收得下() {
    let out = to_report_value(&limit_for_report(max_list()));
    let want = serde_json::from_str::<serde_json::Value>(WIRE_MAX).unwrap()["models"].clone();
    if out != want {
        panic!("最大量輸出變了。把下面這一行貼進 launcher-models-wire-max.json 的 models：\n{}", serde_json::to_string(&out).unwrap());
    }
    assert_eq!(backend_accepts(&out), Ok(()));
    let bytes = serde_json::to_vec(&out).unwrap().len();
    assert!(bytes <= 24_000 && bytes > 23_000, "要逼近上限但不超過：{bytes}");
    let arr = out.as_array().unwrap();
    assert_eq!(arr.len(), 8);
    let counts: Vec<usize> = arr.iter().map(|e| e["models"].as_array().unwrap().len()).collect();
    assert!(counts.iter().all(|n| *n > 0), "每家都有保底：{counts:?}");
    assert!(WIRE_MAX.chars().all(|c| !c.is_control() || c == '\n' || c == '\r'), "向量檔不放不可見字元");
    assert!(!WIRE_MAX.chars().any(is_invisible), "向量檔不放格式字元");
}

fn is_invisible(c: char) -> bool {
    parse::is_format_char(c)
}

#[test]
fn 子程序守門_環境清空_退出時殺掉_不閃視窗() {
    let src = include_str!("run.rs");
    let body = src.split("#[cfg(test)]").next().unwrap();
    assert!(body.contains(".env_clear()") && body.contains(".kill_on_drop(true)") && body.contains(".no_window()"));
    assert!(body.contains("tokio::time::timeout"), "一定要有逾時");
}

#[test]
fn _9227_minimax_要開一次程式才問得到_失敗十分鐘後才再問_沒登入的照舊一分鐘() {
    let kept = |v: Vendor, code: Code| ttl_for(&Slot { at: Instant::now(), ok_at: Instant::now(), value: VendorModels::error(v, code, "") });
    assert_eq!((kept(Vendor::Minimax, Code::Timeout), kept(Vendor::Minimax, Code::NotLoggedIn), kept(Vendor::Grok, Code::Timeout)), (NOT_INSTALLED_TTL, FAIL_TTL, FAIL_TTL));
}
