use super::tests::{HOUR, NOW};
use super::*;

#[test]
fn minimax_key_無效或不是方案的_key_講得出來_而且不再重試() {
    let said = |code: i64| parse_minimax(&json!({"base_resp": {"status_code": code, "status_msg": "不該出現的原文"}}), NOW).unwrap_err();
    for code in [1004, 2049] {
        assert_eq!(said(code), Failure::Auth, "{code}：HTTP 是 200，但 key 被拒");
    }
    assert_eq!(said(2057), Failure::WrongKey);
    for code in [1002, 2062, 1033] {
        assert_eq!(said(code), Failure::Other(format!("回傳失敗狀態 {code}")), "暫時的失敗照舊會再試");
        assert_eq!(said(code).user_text(Source::MiniMax), "暫時讀不到額度，稍後會自動重試");
    }
    assert_eq!(Failure::WrongKey.user_text(Source::MiniMax), "這把 key 查不到方案額度，請移除後改用訂閱方案的 key");
    for refused in [Failure::Auth, Failure::WrongKey] {
        let mut g = Gate::default();
        assert!(g.failure(&refused, NOW, None));
        assert!(!g.due(NOW + 365 * 24 * HOUR, None), "{refused:?}：換 key 之前不再打");
    }
}

#[tokio::test]
async fn minimax_兩個地區都試_一邊收了就算數() {
    async fn read(world: Result<u8, Failure>, china: Result<u8, Failure>) -> (Result<u8, Failure>, Vec<&'static str>) {
        let asked = std::cell::RefCell::new(vec![]);
        let got = first_region(&MINIMAX_URLS, |url| {
            asked.borrow_mut().push(url);
            let answer = if url.contains("minimax.io") { world.clone() } else { china.clone() };
            async move { answer }
        })
        .await;
        (got, asked.into_inner())
    }
    let down = Failure::Other("連線失敗".into());
    assert_eq!(read(Ok(1), Ok(2)).await, (Ok(1), vec![MINIMAX_URLS[0]]), "國際版收了就不把 key 送去中國版");
    assert_eq!(read(Err(Failure::Auth), Ok(2)).await.0, Ok(2), "中國版的 key");
    assert_eq!(read(Err(down.clone()), Ok(2)).await.0, Ok(2), "國際版連不上也要試中國版");
    assert_eq!(read(Err(Failure::Auth), Err(Failure::Auth)).await.0, Err(Failure::Auth), "兩邊都拒絕才算 key 無效");
    assert_eq!(read(Err(down.clone()), Err(Failure::Auth)).await.0, Err(down.clone()), "有一邊連不上就不能說 key 無效");
    assert_eq!(read(Err(Failure::Auth), Err(down.clone())).await.0, Err(down.clone()));
    assert_eq!(read(Err(Failure::WrongKey), Err(down.clone())).await.0, Err(down), "另一邊連不上，還不能說不是方案的 key");
    assert_eq!(read(Err(Failure::WrongKey), Err(Failure::Auth)).await.0, Err(Failure::WrongKey));
}

#[cfg(target_os = "linux")]
pub(super) mod minimax_key_on_linux {
    use super::super::creds::{delete_sealed, keyring_guards, read_sealed, sealed_path, write_sealed, NO_KEY};
    use crate::keystore::{is_sealed, SecretStore, StoreErr, LOCKED};
    use std::sync::Mutex;
    use zeroize::Zeroizing;

    type Attrs = Vec<(String, String)>;

    #[derive(Default)]
    struct Ring {
        items: Mutex<Vec<(Attrs, Vec<u8>)>>,
        broken: Mutex<Option<StoreErr>>,
    }

    impl Ring {
        fn works(&self) -> Result<(), StoreErr> {
            self.broken.lock().unwrap().clone().map_or(Ok(()), Err)
        }
        fn breaks(&self, how: Option<StoreErr>) {
            *self.broken.lock().unwrap() = how;
        }
    }

    impl SecretStore for &Ring {
        fn get(&self, attrs: &[(String, String)]) -> Result<Option<Zeroizing<Vec<u8>>>, StoreErr> {
            self.works()?;
            Ok(self.items.lock().unwrap().iter().find(|(a, _)| a == attrs).map(|(_, s)| Zeroizing::new(s.clone())))
        }
        fn create(&self, attrs: &[(String, String)], secret: &[u8]) -> Result<(), StoreErr> {
            self.works()?;
            self.items.lock().unwrap().push((attrs.to_vec(), secret.to_vec()));
            Ok(())
        }
        fn ready(&self) -> Result<(), StoreErr> {
            self.works()
        }
    }

    thread_local! {
        static RING: &'static Ring = Box::leak(Box::default());
    }

    #[derive(Clone, Copy)]
    pub(in super::super) struct TestRing;

    impl SecretStore for TestRing {
        fn get(&self, attrs: &[(String, String)]) -> Result<Option<Zeroizing<Vec<u8>>>, StoreErr> {
            RING.with(|r| r.get(attrs))
        }
        fn create(&self, attrs: &[(String, String)], secret: &[u8]) -> Result<(), StoreErr> {
            RING.with(|r| r.create(attrs, secret))
        }
        fn ready(&self) -> Result<(), StoreErr> {
            RING.with(|r| r.ready())
        }
    }

    fn home() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join(".asn")).unwrap();
        d
    }

    #[test]
    fn 存得進去讀得回來_檔案裡看不到_key_也看不到信箱() {
        let (d, ring) = (home(), Ring::default());
        assert!(keyring_guards(&ring, d.path()));
        assert_eq!(read_sealed(&ring, d.path(), "a@x.test"), Err(NO_KEY.into()));
        write_sealed(&ring, d.path(), "a@x.test", "key-of-a").unwrap();
        write_sealed(&ring, d.path(), "b@x.test", "key-of-b").unwrap();
        write_sealed(&ring, d.path(), "a@x.test", "newer-key-of-a").unwrap();
        assert_eq!(read_sealed(&ring, d.path(), "a@x.test").as_deref(), Ok("newer-key-of-a"), "同一個帳號再加一次就是換 key");
        assert_eq!(read_sealed(&ring, d.path(), "b@x.test").as_deref(), Ok("key-of-b"));
        let file = sealed_path(d.path(), "a@x.test");
        let bytes = std::fs::read(&file).unwrap();
        assert!(is_sealed(&bytes) && !String::from_utf8_lossy(&bytes).contains("key-of-a"));
        assert!(!file.to_string_lossy().contains("a@x.test"));
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        delete_sealed(d.path(), "a@x.test").unwrap();
        delete_sealed(d.path(), "a@x.test").unwrap();
        assert_eq!(read_sealed(&ring, d.path(), "a@x.test"), Err(NO_KEY.into()));
        assert_eq!(read_sealed(&ring, d.path(), "b@x.test").as_deref(), Ok("key-of-b"), "只刪那一個帳號");
    }

    #[test]
    fn 沒有金鑰圈就不存_絕不寫成明文() {
        let (d, ring) = (home(), Ring::default());
        for how in [StoreErr::Unavailable, StoreErr::NoDefault] {
            ring.breaks(Some(how));
            assert!(!keyring_guards(&ring, d.path()));
            assert!(write_sealed(&ring, d.path(), "a@x.test", "key-of-a").is_err());
        }
        assert!(!sealed_path(d.path(), "a@x.test").exists());
    }

    #[test]
    fn 金鑰圈鎖著講得出來_解鎖後照舊讀得到() {
        let (d, ring) = (home(), Ring::default());
        write_sealed(&ring, d.path(), "a@x.test", "key-of-a").unwrap();
        ring.breaks(Some(StoreErr::Locked));
        assert!(keyring_guards(&ring, d.path()), "鎖著不等於沒有");
        assert_eq!(read_sealed(&ring, d.path(), "a@x.test"), Err(LOCKED.into()));
        assert_eq!(write_sealed(&ring, d.path(), "a@x.test", "other"), Err(format!("[settings:key_locked] {LOCKED}")));
        ring.breaks(None);
        assert_eq!(read_sealed(&ring, d.path(), "a@x.test").as_deref(), Ok("key-of-a"), "沒存成不能弄壞原本那把");
    }

    #[test]
    fn 被換成明文或別人的檔案都不拿來用() {
        let (d, ring) = (home(), Ring::default());
        write_sealed(&ring, d.path(), "a@x.test", "key-of-a").unwrap();
        std::fs::copy(sealed_path(d.path(), "a@x.test"), sealed_path(d.path(), "b@x.test")).unwrap();
        assert!(read_sealed(&ring, d.path(), "b@x.test").is_err());
        std::fs::write(sealed_path(d.path(), "a@x.test"), "plain").unwrap();
        assert_eq!(read_sealed(&ring, d.path(), "a@x.test"), Err(NO_KEY.into()));
    }

    #[test]
    fn 加入_看得到_移除_整條都走金鑰圈() {
        use super::super::{add_minimax, load_settings, minimax_key, remove_minimax, view, FAILURES};
        let d = home();
        let who = "wired@x.test";
        super::super::set_failure(&format!("minimax:{who}"), Some("舊的失敗".into()));
        add_minimax(d.path(), who, "key-of-wired").unwrap();
        let v = view(d.path());
        assert_eq!((&v["minimax_supported"], &v["minimax"]), (&serde_json::json!(true), &serde_json::json!([{ "email": who, "has_key": true }])));
        assert!(v["status"]["minimax"].get(who).is_none(), "換了 key，舊的失敗不能還掛著");
        assert_eq!(minimax_key(d.path(), who).as_deref(), Ok("key-of-wired"));
        RING.with(|r| r.breaks(Some(StoreErr::Unavailable)));
        let v = view(d.path());
        assert_eq!((&v["minimax_supported"], &v["minimax"][0]["email"]), (&serde_json::json!(false), &serde_json::json!(who)), "金鑰圈不在，存過的帳號還是列得出來");
        remove_minimax(d.path(), who).unwrap();
        assert!(load_settings(d.path()).minimax.is_empty() && !sealed_path(d.path(), who).exists());
        assert!(!FAILURES.lock().unwrap().contains_key(&format!("minimax:{who}")));
    }

    #[test]
    fn 刪不掉_key_就照實說_帳號還在() {
        use super::super::{load_settings, remove_minimax, settings_path};
        let d = home();
        std::fs::write(settings_path(d.path()), r#"{"minimax":["stuck@x.test"]}"#).unwrap();
        std::fs::create_dir_all(sealed_path(d.path(), "stuck@x.test").join("x")).unwrap();
        assert!(remove_minimax(d.path(), "stuck@x.test").is_err());
        assert_eq!(load_settings(d.path()).minimax, ["stuck@x.test"]);
    }

    #[tokio::test]
    async fn 背景讀取_金鑰圈鎖著每分鐘再看一次_不越等越久_原因進_log() {
        use super::super::{add_minimax, tick, update_settings, AgyEnv, Gates, FAILURES};
        let d = home();
        let who = "locked@x.test";
        add_minimax(d.path(), who, "key-of-locked").unwrap();
        update_settings(d.path(), |s| (s.grok_usage, s.agy_usage, s.extra_claude_usage) = (false, false, false)).unwrap();
        let logs = Mutex::new(vec![]);
        let mut gates = Gates::default();
        let bad = sealed_path(d.path(), who);
        std::fs::write(&bad, "plain").unwrap();
        for i in 0..4 {
            tick(d.path(), d.path(), &mut gates, &AgyEnv::default(), super::NOW + i * 60_000, None, &|l| logs.lock().unwrap().push(l)).await;
            assert!(gates.minimax[who].due(super::NOW + (i + 1) * 60_000, None), "第 {i} 次之後一分鐘就再看");
        }
        assert_eq!(FAILURES.lock().unwrap()[&format!("minimax:{who}")], "讀不到存好的 key，請移除後重新加入");
        assert_eq!(logs.lock().unwrap().len(), 1, "同一個原因只記一次");
        FAILURES.lock().unwrap().remove(&format!("minimax:{who}"));
    }

    #[test]
    fn 存好的_key_讀不到時_說的都是做得到的事() {
        use super::super::{Failure, Source};
        let said = |why: &str| Failure::Stored(why.into()).user_text(Source::MiniMax);
        assert_eq!(said(LOCKED), "系統金鑰圈鎖著，解鎖後一分鐘內會自動再讀");
        for why in [NO_KEY, "存檔解不開", "系統金鑰庫裡找不到這台的金鑰，需要重新登入或重新配對"] {
            assert_eq!(said(why), "讀不到存好的 key，請移除後重新加入", "{why}");
        }
    }
}
