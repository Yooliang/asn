use crate::settings::{LoadStatus, LaunchPrefsDoc};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub fn launch_prefs_path(data_dir: &Path) -> PathBuf {
    data_dir.join("launch-prefs.json")
}

/// 讀整份啟動偏好（走共用設定層，#2162）。**唯讀**：不搬檔、不寫檔（收發室橋那一側也在讀，搬檔只准在寫入時發生）。
/// 維持舊行為：沒有檔、暫時讀不到、不是合法文字編碼、合法 JSON 但不是物件，都回 `{}`；
/// 只有「不是合法的 JSON」回 `Err`（舊版是 serde 英文原文，現在是固定白話句），呼叫端照舊用預設，下次畫面存檔時才把壞檔搬走
pub fn launch_prefs_get_sync(data_dir: &Path) -> Result<Value, String> {
    let l = crate::settings::peek_in::<LaunchPrefsDoc>(data_dir);
    match l.status {
        LoadStatus::Corrupt { reason } if reason == crate::settings::migrate::NOT_JSON => Err("[settings:corrupt] 啟動設定檔損毀，這次先用預設值".into()),
        LoadStatus::Unreadable { .. } => Err(format!("{} 啟動設定暫時讀不到（可能被其他程式占用），請稍後再試", crate::settings::CODE_UNREADABLE)),
        _ => Ok(Value::Object(l.value.extra)),
    }
}

pub fn launch_prefs_set_sync(data_dir: &Path, prefs: Value) -> Result<(), String> {
    check_prefs_shape(&prefs)?;
    launch_prefs_update(data_dir, |v| *v = prefs).map(|_| ())
}

/// 存檔前的形狀檢查：要是物件、序列化後不超過 200,000 位元組
pub fn check_prefs_shape(prefs: &Value) -> Result<(), String> {
    if !prefs.is_object() {
        return Err("設定格式不對".into());
    }
    let text = serde_json::to_string(prefs).map_err(|e| e.to_string())?;
    if text.len() > 200_000 {
        return Err("設定太大".into());
    }
    Ok(())
}

/// 持鎖「讀、改、寫」啟動偏好（一律重讀原檔）。`f` 拿到整份物件，欄位原樣保留，改哪個動哪個。寫不進去回固定白話句
pub fn launch_prefs_update<R>(data_dir: &Path, f: impl FnOnce(&mut Value) -> R) -> Result<R, String> {
    match launch_prefs_try_update::<R, std::convert::Infallible>(data_dir, |v| Ok(f(v)))? {
        Ok(r) => Ok(r),
        Err(never) => match never {},
    }
}

/// 同上，但 `f` 回 `Err`（驗證沒過）就不寫檔，原樣交回。
/// 所有寫入點在這裡統一檢查大小：`f` 改完、寫入之前跑 [`check_prefs_shape`]，超過上限就不寫（原檔不動），回白話錯誤
pub fn launch_prefs_try_update<R, E>(data_dir: &Path, f: impl FnOnce(&mut Value) -> Result<R, E>) -> Result<Result<R, E>, String> {
    std::fs::create_dir_all(data_dir).map_err(|_| "設定資料夾建不起來，這次沒有存".to_string())?;
    enum Stop<E> {
        Rejected(E),
        Shape(String),
    }
    let r = crate::settings::try_update_in::<LaunchPrefsDoc, R, Stop<E>>(data_dir, |d| {
        let mut v = Value::Object(std::mem::take(&mut d.extra));
        let r = f(&mut v);
        let r = match r {
            Ok(r) => check_prefs_shape(&v).map(|_| r).map_err(Stop::Shape),
            Err(e) => Err(Stop::Rejected(e)),
        };
        if let Value::Object(m) = v {
            d.extra = m;
        }
        r
    })
    .map_err(|e| e.to_string())?;
    match r {
        Ok(r) => Ok(Ok(r)),
        Err(Stop::Rejected(e)) => Ok(Err(e)),
        Err(Stop::Shape(msg)) => Err(msg),
    }
}

pub(super) fn keep_saved_cwds(saved: &Value, incoming: &mut Value) {
    use super::cwds::{dedupe_key, norm_path, str_list};
    if incoming.get("cwdAllow").is_none() {
        return;
    }
    let key = |s: &String| norm_path(s).map(|p| dedupe_key(&p));
    let mut all = str_list(incoming, "cwdAllow");
    let have: crate::key_tables::PathKeySet = all.iter().filter_map(key).collect();
    all.extend(str_list(saved, "cwdAllow").into_iter().filter(|s| key(s).is_none_or(|k| !have.contains(&k))));
    incoming["cwdAllow"] = serde_json::json!(all);
}

#[cfg(test)]
mod keep_saved_cwds_7703 {
    use super::*;
    use serde_json::json;

    fn saved(prefs: Value) -> (tempfile::TempDir, String, String) {
        let d = tempfile::tempdir().unwrap();
        let dir = |n: &str| {
            let p = d.path().join(n);
            std::fs::create_dir(&p).unwrap();
            super::super::cwds::norm_path(&p.to_string_lossy()).unwrap()
        };
        let (a, b) = (dir("my proj"), dir("other"));
        launch_prefs_set_sync(d.path(), prefs).unwrap();
        super::super::cwds::add_to_prefs_allow(d.path(), &a).unwrap();
        (d, a, b)
    }
    fn allow(d: &tempfile::TempDir) -> Value {
        launch_prefs_get_sync(d.path()).unwrap()["cwdAllow"].clone()
    }
    fn set(d: &tempfile::TempDir, prefs: Value) {
        crate::launch::launch_prefs_set_checked(d.path(), prefs).unwrap();
    }

    #[test]
    fn _7703_畫面拿舊清單整份存檔時_剛同意的資料夾還在() {
        let (d, a, b) = saved(json!({}));
        set(&d, json!({ "recentCwd": [a.clone()], "cwdAllow": [] }));
        assert_eq!(allow(&d), json!([a.clone()]));
        set(&d, json!({ "cwdAllow": [b.clone()] }));
        assert_eq!(allow(&d), json!([b.clone(), a.clone()]));
        set(&d, json!({ "cwdAllow": [a.clone(), b.clone()] }));
        assert_eq!(allow(&d), json!([a, b]));
    }

    #[test]
    fn _7703_按移除拿掉的不會被帶回來() {
        let (d, a, _) = saved(json!({}));
        assert!(super::super::cwds::remove_from_prefs_allow(d.path(), &a).unwrap().is_empty());
        set(&d, json!({ "cwdAllow": [] }));
        assert_eq!(allow(&d), json!([]));
    }

    #[test]
    fn _7703_重開後接得回_剛同意的資料夾算允許() {
        let (d, a, _) = saved(json!({}));
        set(&d, json!({ "cwdAllow": [] }));
        let mut c = crate::launch::config::LaunchConfig { profiles: Default::default(), cwd_allow: vec![], max_per_hour: 6 };
        super::super::cwds::allow_consented(&mut c, &a, d.path());
        assert_eq!(c.cwd_allow, vec![crate::launch::config::canonical_launch_cwd(&a).unwrap()]);
    }
}

#[cfg(test)]
mod tests;
