use super::*;
use crate::launch::local::launch_here;
use crate::launch::LocalLaunchReq;

const LISTED: &str = "gemini-3.8-flash";

fn ready(s: &Path, p: &Path, f: impl FnOnce(&mut FakeEnv)) -> Arc<FakeEnv> {
    term_env(s, p, |e| {
        e.agy_list = Some(vec![LISTED.into()]);
        f(e);
    })
}

fn started(env: &FakeEnv) -> Vec<(String, String, Option<String>)> {
    let models = env.term_models.lock().unwrap().clone();
    env.term_started.lock().unwrap().iter().zip(models).map(|((t, n, _), m)| (t.clone(), n.clone(), m)).collect()
}

fn one(tool: &str, title: &str, model: Option<&str>) -> Vec<(String, String, Option<String>)> {
    vec![(tool.into(), title.into(), model.map(String::from))]
}

#[tokio::test]
async fn _8957_別台開_gemini_終端_帶得了清單裡的型號_回報實際用的() {
    let mut l = lharness(|s, p| ready(s, p, |_| {}), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-終端1", &cwd, json!({"profile": "gemini-term", "model": LISTED})));
    l.h.core.pull("bell", T0).await;
    assert_eq!(results(&l.h), vec![json!({"id": uid(1), "status": "ok", "detail": "T-終端1 已在 asn終端開啟", "model_used": LISTED})]);
    assert_eq!(started(&l.env), one("agy", "T-終端1", Some(LISTED)));
}

#[tokio::test]
async fn _8957_別台開終端_型號用不了就說原因_一個都不開() {
    let mut l = lharness(|s, p| ready(s, p, |_| {}), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    {
        let mut st = l.h.fr.st.lock().unwrap();
        st.launches.push(lreq(1, "T-終端1", &cwd, json!({"profile": "gemini-term", "model": "gemini-0"})));
        st.launches.push(lreq(2, "T-終端2", &cwd, json!({"profile": "grok-term", "model": LISTED})));
        st.launches.push(lreq(3, "T-終端3", &cwd, json!({"profile": "gemini-term", "model": "a b"})));
        st.launches.push(lreq(4, "T-終端4", &cwd, json!({"profile": "gemini-term", "model": ""})));
    }
    l.h.core.pull("bell", T0).await;
    let r = results(&l.h);
    let why: Vec<&str> = r.iter().map(|x| x["detail"].as_str().unwrap()).collect();
    assert_eq!(why, ["這台電腦的 agy 沒有「gemini-0」這個型號（可能清單剛換過），請重新選一次", launcher::MODEL_TERM, crate::launch::local::MODEL_BAD, crate::launch::local::MODEL_BAD]);
    assert!(r.iter().all(|x| x["status"] == "failed") && l.env.term_started.lock().unwrap().is_empty());
    assert!(!l.h.work.path().join("launch-history.json").exists(), "沒開就不計入每小時次數");
}

#[tokio::test]
async fn _8957_別台開終端_沒選型號照舊開_讀不到清單也不擋() {
    let mut l = lharness(|s, p| ready(s, p, |e| e.agy_list = None), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-終端1", &cwd, json!({"profile": "gemini-term", "model": null})));
    l.h.core.pull("bell", T0).await;
    l.h.fr.st.lock().unwrap().launches.push(lreq(2, "T-終端2", &cwd, json!({"profile": "gemini-term", "model": LISTED})));
    l.h.core.pull("bell", T0 + 1).await;
    let r = results(&l.h);
    assert_eq!((r[0]["status"].as_str(), r[1]["detail"].as_str()), (Some("ok"), Some(launcher::AGY_LIST_UNREADABLE)));
    assert_eq!(started(&l.env), one("agy", "T-終端1", None));
}

#[tokio::test]
async fn _8957_開得了_gemini_終端才回報它收型號_舊的兩家照舊() {
    let mut l = lharness(|s, p| ready(s, p, |_| {}), (30_000, 60_000, 20)).await;
    let told = |h: &H| h.fr.rosters().last().unwrap()["launcher"]["launch_model_vendors"].clone();
    l.h.core.refresh_roster(T0).await;
    assert_eq!(told(&l.h), json!(["claude", "gemini", "geminiterm"]));
    flag(&l.env.term_active, false);
    l.h.core.refresh_roster(T0 + 1).await;
    assert_eq!(told(&l.h), json!(["claude", "gemini"]));
}

struct Here {
    env: Arc<FakeEnv>,
    proj: tempfile::TempDir,
    work: tempfile::TempDir,
    data: tempfile::TempDir,
}

fn here(f: impl FnOnce(&mut FakeEnv)) -> Here {
    let (proj, work, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    Here { env: ready(proj.path(), proj.path(), f), proj, work, data }
}

impl Here {
    fn open(&self, profile: &str, title: &str, model: &str) -> Result<Value, String> {
        self.send(self.req(profile, title, model))
    }
    fn req(&self, profile: &str, title: &str, model: &str) -> LocalLaunchReq {
        LocalLaunchReq { profile: profile.into(), name: title.into(), cwd: self.proj.path().to_string_lossy().into_owned(), fresh: false, first_message: String::new(), pi_provider: String::new(), pi_model: String::new(), model: model.into() }
    }
    fn send(&self, req: LocalLaunchReq) -> Result<Value, String> {
        launch_here(self.env.config(true).unwrap(), &*self.env, self.work.path(), self.data.path(), req)
    }
    fn queued(&self) -> usize {
        std::fs::read_dir(self.work.path()).unwrap().count()
    }
}

#[test]
fn _8957_本機開得出_gemini_和_grok_終端_不進背景佇列_不用同意別台開() {
    let h = here(|e| e.term_consent = std::sync::atomic::AtomicBool::new(false));
    let g = h.open("gemini-term", "8957-甲", LISTED).unwrap();
    assert_eq!((g["ok"].clone(), g["mode"].clone(), g["in_term_service"].clone()), (json!(true), json!("term"), json!(true)));
    h.open("grok-term", "8957-乙", "").unwrap();
    assert_eq!(started(&h.env), [one("agy", "8957-甲", Some(LISTED)), one("grok", "8957-乙", None)].concat());
    assert_eq!(h.queued(), 0, "開在終端就不能再排一位背景夥伴");
}

#[test]
fn _8957_本機開背景的_gemini_和_grok_照舊排佇列_不碰終端() {
    let h = here(|_| {});
    for (profile, name) in [("gemini", "8957-丙"), ("grok", "8957-丁")] {
        assert_eq!(h.open(profile, name, "").unwrap(), json!({ "ok": true, "mode": "background", "queued": true }));
    }
    assert!(h.queued() > 0 && h.env.term_started.lock().unwrap().is_empty());
}

#[test]
fn _8957_本機開不了終端就說原因_不偷偷改開背景() {
    let off = here(|e| e.term_fail = true);
    assert_eq!(off.open("gemini-term", "8957-戊", "").unwrap_err(), "WezTerm 開不起來");
    let none = here(|e| e.term_cli = std::sync::atomic::AtomicBool::new(false));
    assert_eq!(none.open("grok-term", "8957-己", "").unwrap_err(), "這台電腦找不到 grok");
    let h = here(|_| {});
    assert!(h.open("gemini-term", "8957-庚", "gemini-0").unwrap_err().contains("沒有「gemini-0」這個型號"));
    assert_eq!(h.open("grok-term", "8957-辛", LISTED).unwrap_err(), launcher::MODEL_TERM);
    for x in [&none, &h] {
        assert!(x.env.term_started.lock().unwrap().is_empty());
    }
    let said = LocalLaunchReq { first_message: "嗨".into(), ..h.req("gemini-term", "8957-子", "") };
    assert_eq!(h.send(said).unwrap_err(), launcher::TERM_EXTRA);
    assert!(h.env.term_started.lock().unwrap().is_empty(), "帶不了第一句話就說，不能開了卻把話丟掉");
    for x in [&off, &none, &h] {
        assert_eq!(x.queued(), 0);
    }
}

#[test]
fn _8957_本機連按兩次只開一個_開失敗後馬上能再試() {
    let h = here(|_| {});
    h.open("gemini-term", "8957-壬", "").unwrap();
    assert!(h.open("gemini-term", "8957-壬", "").unwrap_err().contains("正在開啟中"));
    assert_eq!(h.env.term_started.lock().unwrap().len(), 1);
    let bad = here(|e| e.term_fail = true);
    for _ in 0..2 {
        assert_eq!(bad.open("gemini-term", "8957-癸", "").unwrap_err(), "WezTerm 開不起來");
    }
}
