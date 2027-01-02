use super::*;
use crate::bridge::engines::minimax_adopt::Talk;

const SID: &str = "mvs_4e52aa9c24e94a0dac05feab4a003243";
const STARTED: u64 = 1_798_768_452_000;
const ENTRY: &str = "minimax #7001（前景）";

pub(super) struct FakeMcode {
    talks: Mutex<Result<Vec<Talk>, String>>,
    asked: Mutex<Vec<String>>,
    pub(super) home: Mutex<PathBuf>,
}

impl Default for FakeMcode {
    fn default() -> Self {
        FakeMcode { talks: Mutex::new(Ok(vec![])), asked: Mutex::default(), home: Mutex::new("/沒有這個資料夾".into()) }
    }
}

impl FakeMcode {
    pub(super) fn ask(&self, folder: &str) -> Result<Vec<Talk>, String> {
        self.asked.lock().unwrap().push(folder.into());
        self.talks.lock().unwrap().clone()
    }
}

impl FakeAcp {
    pub(super) fn took(&self, what: &str, t: &Take) -> Result<(), String> {
        self.calls.lock().unwrap().push(format!("{what} {} {} {} {}", t.profile, t.name, t.cwd, t.session_id));
        self.fail_with.lock().unwrap().clone().filter(|e| e.starts_with(what)).map_or(Ok(()), Err)
    }

    pub(super) fn recorded(&self, shown: &str) -> Result<bool, String> {
        match self.fail_with.lock().unwrap().as_deref() {
            Some("名冊讀不到") => Err("名冊讀不到".into()),
            away => Ok(away == Some(&format!("名冊上有 {shown}"))),
        }
    }

    pub(super) fn taken(&self, t: &Take) -> Result<Taken, String> {
        self.took("take", t)?;
        Ok(Taken { remembered: self.fail_with.lock().unwrap().as_deref() != Some("記不住") })
    }
}

fn mcode_rig() -> (Rig, Arc<FakeAcp>, String) {
    let r = rig(Opt::default());
    let work = r.work.to_str().unwrap().to_string();
    let os = r.os();
    os.table.lock().unwrap().extend([p(7000, 100, "bash"), p(7001, 7000, "minimax-code"), p(7002, 7001, "node"), p(7101, 7000, "minimax-code")]);
    os.alive.lock().unwrap().extend([7000, 7001, 7002, 7101]);
    os.started.lock().unwrap().extend([(7000, STARTED - 60_000), (7001, STARTED), (7002, STARTED + 60_000), (7101, STARTED + 1_000)]);
    os.cmd.lock().unwrap().extend([(7001, "minimax-code".to_string()), (7101, "minimax-code".to_string())]);
    os.cwds.lock().unwrap().extend([(7001, work.clone()), (7101, "/別的資料夾".to_string())]);
    *r.env.mcode.talks.lock().unwrap() = Ok(vec![talk(SID, &work, STARTED + 10_000), talk("mvs_f51bf52759d7468b80476be24a103e8b", &work, STARTED - 10_000)]);
    let acp = with_acp(&r, &["別位"]);
    (r, acp, work)
}

fn talk(id: &str, cwd: &str, updated_ms: u64) -> Talk {
    Talk { session_id: id.into(), cwd: cwd.into(), updated_ms }
}

fn refused(r: &Rig, acp: &FakeAcp, entry: &str, why: &str) {
    let res = adopt_run(r, entry);
    assert!(res.status == "failed" && res.detail.contains(why), "要說「{why}」：{}", res.detail);
    assert!(r.terminated().is_empty() && r.os().closed.lock().unwrap().is_empty(), "{why}：原本的不能動");
    assert!(!acp.calls.lock().unwrap().iter().any(|c| c.starts_with("take ")), "{why}：不能開新的");
}

#[test]
fn _9237_先確認能開_再關掉原本的_才用同一段對話開背景夥伴() {
    for entry in [ENTRY, "minimax #7001"] {
        let (r, acp, work) = mcode_rig();
        let res = adopt_run(&r, entry);
        assert_eq!(res.status, "ok", "{}", res.detail);
        assert_eq!(r.terminated(), [7002, 7001], "外殼和另一個 mcode 不能動");
        assert_eq!(*r.env.mcode.asked.lock().unwrap(), [work.clone()]);
        let same = format!("mcode MiniMax-工作資料夾 {work} {SID}");
        assert_eq!(*acp.calls.lock().unwrap(), [format!("can_take {same}"), format!("take {same}")]);
        assert_eq!(*r.env.progress.lock().unwrap(), ["stage:closing", "stage:opening"]);
        assert!(res.detail.contains("「MiniMax-工作資料夾」接著同一段對話") && !res.detail.contains(SID), "{}", res.detail);
        assert_eq!(res.result.unwrap(), json!({ "kind": "bg_adopt", "app": "MiniMax", "name": "MiniMax-工作資料夾", "old_pid": 7001, "kept_terminal": true, "remembered": true }));
    }
}

#[test]
fn _9237_名字可以自己給_預設的撞名就多帶對話前四碼_都撞或不合規就不關() {
    let named = |taken: &[&str], asked: &str| {
        let (r, _, _) = mcode_rig();
        with_acp(&r, taken);
        let res = r.run("handover", json!({ "name": ENTRY, "new_name": asked }));
        (res.result.map(|v| v["name"].as_str().unwrap().to_string()).unwrap_or(res.detail), r.terminated().len())
    };
    assert_eq!(named(&[], "小米").0, "小米");
    assert_eq!(named(&["MiniMax-工作資料夾"], "").0, "MiniMax-工作資料夾-4e52");
    for (taken, asked, why) in [(vec!["MiniMax-工作資料夾", "MiniMax-工作資料夾-4e52"], "", "已經有別的夥伴"), (vec!["小米"], "小米", "已經有別的夥伴"), (vec![], "-壞", "英數")] {
        let (told, ended) = named(&taken, asked);
        assert!(told.contains(why) && ended == 0, "{told}");
    }
}

#[test]
fn _9237_名字只在名冊上_還沒開著的_也算有人用() {
    let (r, acp, _) = mcode_rig();
    *acp.fail_with.lock().unwrap() = Some("名冊上有 MiniMax-工作資料夾".into());
    assert_eq!(adopt_run(&r, ENTRY).result.unwrap()["name"], json!("MiniMax-工作資料夾-4e52"));
}

#[test]
fn _9237_它自己開的子程序和上層不算旁邊還有一個() {
    let (r, _, work) = mcode_rig();
    let os = r.os();
    os.table.lock().unwrap().push(p(7003, 7002, "minimax-code"));
    os.alive.lock().unwrap().insert(7003);
    os.started.lock().unwrap().insert(7003, STARTED + 70_000);
    os.cmd.lock().unwrap().insert(7003, "minimax-code".to_string());
    os.cwds.lock().unwrap().insert(7003, work);
    let res = adopt_run(&r, ENTRY);
    assert_eq!(res.status, "ok", "{}", res.detail);
}

#[test]
fn _9237_分不出是哪一段對話就不關_並說原因() {
    let (r, acp, _) = mcode_rig();
    r.os().cwds.lock().unwrap().insert(7101, r.work.to_str().unwrap().to_string());
    refused(&r, &acp, ENTRY, "還有別的 MiniMax 在跑");
    assert!(r.env.mcode.asked.lock().unwrap().is_empty(), "已經分不出來就不用再問清單");
    let (r, acp, work) = mcode_rig();
    let two = vec![talk(SID, &work, STARTED + 1), talk("mvs_f51bf52759d7468b80476be24a103e8b", &work, STARTED + 2)];
    *r.env.mcode.talks.lock().unwrap() = Ok(two);
    refused(&r, &acp, ENTRY, "不只一段對話");
    *r.env.mcode.talks.lock().unwrap() = Ok(vec![]);
    refused(&r, &acp, ENTRY, "先在裡面講一句話");
    *r.env.mcode.talks.lock().unwrap() = Err("等不到它回答".into());
    refused(&r, &acp, ENTRY, "問不到 MiniMax 的對話清單，所以沒有接手，原本的 MiniMax 沒有動：等不到它回答");
    r.os().cwds.lock().unwrap().remove(&7001);
    refused(&r, &acp, ENTRY, "讀不到這個 MiniMax 的工作資料夾");
}

#[test]
fn _9237_別的夥伴在用_資料夾沒開放_開不了新的_都在關掉以前就擋() {
    let (r, acp, _) = mcode_rig();
    *acp.holds.lock().unwrap() = Some((SID.into(), "小米".into()));
    refused(&r, &acp, ENTRY, "夥伴「小米」在用");
    *acp.holds.lock().unwrap() = None;
    *acp.fail_with.lock().unwrap() = Some("can_take：找不到執行檔".into());
    refused(&r, &acp, ENTRY, "找不到執行檔；原本的 MiniMax 沒有動");
    let (r, acp, _) = mcode_rig();
    *acp.fail_with.lock().unwrap() = Some("名冊讀不到".into());
    refused(&r, &acp, ENTRY, "名冊讀不到；原本的 MiniMax 沒有動");
    let (r, acp, _) = mcode_rig();
    let away = tempfile::tempdir().unwrap();
    *r.env.cfg.lock().unwrap() = Ok(launch_cfg(&[away.path()]));
    refused(&r, &acp, ENTRY, "假環境的做法；原本的 MiniMax 沒有動");
}

#[test]
fn _9237_背景跑的_已在_asn_終端的_不在了的_換成別的程式的_不接手() {
    let (r, acp, _) = mcode_rig();
    r.os().cmd.lock().unwrap().insert(7001, "minimax-code acp".into());
    refused(&r, &acp, ENTRY, "在背景跑的");
    let (r, acp, _) = mcode_rig();
    r.os().table.lock().unwrap().iter_mut().filter(|x| x.pid == 7000).for_each(|x| x.name = "wezterm-mux-server".into());
    refused(&r, &acp, ENTRY, "這個 MiniMax 已經開在 ASN 終端裡了");
    let (r, acp, _) = mcode_rig();
    refused(&r, &acp, "minimax #9999（前景）", "已經不在執行了");
    refused(&r, &acp, "minimax #7002（前景）", "已經不在執行了");
}

#[test]
fn _9237_正在忙就不關_真的對話記錄停在半路() {
    let (r, acp, _) = mcode_rig();
    let home = tempfile::tempdir().unwrap();
    let talk = home.path().join(".minimax/v2/sessions/2027/01/01/01-54-22-584-session_bXZzXzRlNTJhYTljMjRlOTRhMGRhYzA1ZmVhYjRhMDAzMjQz");
    std::fs::create_dir_all(&talk).unwrap();
    std::fs::write(talk.join("messages.jsonl"), include_str!("../../../../tests/fixtures/mcode-acp/0.9.4/asking.jsonl")).unwrap();
    *r.env.mcode.home.lock().unwrap() = home.path().to_path_buf();
    refused(&r, &acp, ENTRY, "正在做事或等你回答");
}

#[test]
fn _9237_關掉後沒開起來_附上自己接回的指令_記不住的照實說() {
    let (r, acp, _) = mcode_rig();
    *acp.fail_with.lock().unwrap() = Some("take：載入那段對話失敗".into());
    let res = adopt_run(&r, ENTRY);
    assert!(res.status == "failed" && res.detail.contains("原本的 MiniMax 已關閉，新的沒開起來") && res.detail.contains("（原因：take：載入那段對話失敗）") && res.detail.contains(&format!("mcode --session {SID}")), "{}", res.detail);
    let (r, acp, _) = mcode_rig();
    *acp.fail_with.lock().unwrap() = Some("記不住".into());
    let res = adopt_run(&r, ENTRY);
    assert!(res.status == "ok" && res.detail.contains("重開 ASN 後它不會回來"), "{}", res.detail);
    assert_eq!(res.result.unwrap()["remembered"], json!(false));
}

#[test]
fn _9237_沒開遠端管理_或沒有背景夥伴功能_不做() {
    let (r, acp, _) = mcode_rig();
    r.env.allow_first.store(0, std::sync::atomic::Ordering::SeqCst);
    refused(&r, &acp, ENTRY, CONSENT_OFF);
    let (r, acp, _) = mcode_rig();
    *r.ops.acp.lock().unwrap() = None;
    refused(&r, &acp, ENTRY, "現在開不了背景夥伴");
}
