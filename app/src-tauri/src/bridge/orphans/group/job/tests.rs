//! #2376、#2374 的 Windows 回歸測試：用自己開的真程序樹。收尾只結束這裡記下的 pid。
use super::*;
use crate::bridge::engines::rpc::{Rpc, SpawnOpts};
use crate::bridge::orphans::{kill_tree, process_table};
use crate::bridge::worker::{ProcWorker, WorkerLine, WorkerSpec};
use crate::nowin::NoWindow;
use std::time::Instant;

/// 根開兩支長睡的 ping：`lost` 由中間那層開、中間層隨即結束（依父 pid 找不到它）；`child` 由根直接開。
/// `ASN_TREE_MODE=exit` 時根開完就自己結束。不用 `Start-Process -Wait`（它會連子孫一起等）
const TREE: &str = r#"$d = $env:ASN_TREE_DIR
$lost = '"' + (Join-Path $d 'lost.ps1') + '"'
$mid = Start-Process powershell.exe -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',$lost -WindowStyle Hidden -PassThru
$mid.WaitForExit()
$p = Start-Process ping.exe -ArgumentList '-n','120','127.0.0.1' -WindowStyle Hidden -PassThru
Set-Content -Path (Join-Path $d 'child') -Value $p.Id
if ($env:ASN_TREE_MODE -ne 'exit') { Start-Sleep -Seconds 120 }
"#;
const LOST: &str = r#"$p = Start-Process ping.exe -ArgumentList '-n','120','127.0.0.1' -WindowStyle Hidden -PassThru
Set-Content -Path (Join-Path $env:ASN_TREE_DIR 'lost') -Value $p.Id
"#;

struct Tree {
    dir: tempfile::TempDir,
    pids: Vec<u32>,
}

impl Tree {
    fn new() -> Tree {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("tree.ps1"), TREE).unwrap();
        std::fs::write(dir.path().join("lost.ps1"), LOST).unwrap();
        Tree { dir, pids: vec![] }
    }
    fn args(&self) -> Vec<String> {
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"].map(String::from).into_iter().chain([self.dir.path().join("tree.ps1").display().to_string()]).collect()
    }
    fn env(&self, mode: &str) -> Vec<(String, String)> {
        vec![("ASN_TREE_DIR".into(), self.dir.path().display().to_string()), ("ASN_TREE_MODE".into(), mode.into())]
    }
    async fn ready(&mut self) {
        let end = Instant::now() + Duration::from_secs(60);
        for name in ["lost", "child"] {
            loop {
                let pid = std::fs::read_to_string(self.dir.path().join(name)).ok().and_then(|t| t.trim().parse::<u32>().ok());
                if let Some(p) = pid.filter(|p| process_table().contains_key(p)) {
                    self.pids.push(p);
                    break;
                }
                assert!(Instant::now() < end, "假程序樹的 {name} 沒有起來");
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
    }
    fn alive(&self) -> Vec<u32> {
        let table = process_table();
        self.pids.iter().copied().filter(|p| table.contains_key(p)).collect()
    }
    async fn gone(&self) -> bool {
        let end = Instant::now() + Duration::from_secs(20);
        while !self.alive().is_empty() && Instant::now() < end {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        self.alive().is_empty()
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        for p in self.alive() {
            kill_tree(p);
        }
    }
}

fn engine(t: &Tree, mode: &str) -> Rpc {
    let mut env: Vec<(String, String)> = std::env::vars().collect();
    env.extend(t.env(mode));
    Rpc::spawn(SpawnOpts {
        command: "powershell".into(),
        args: t.args(),
        cwd: t.dir.path().into(),
        env,
        jsonrpc: false,
        log: Arc::new(|_| {}),
        on_incoming: Arc::new(|_, _| {}),
        on_exit: Arc::new(|_| {}),
        on_json_line: None,
        on_unparsed_line: None,
        on_end: None,
    })
    .unwrap()
}

#[tokio::test]
async fn _2376_windows_stop_收掉整棵_旁邊的不碰() {
    let mut t = Tree::new();
    let mut other = tokio::process::Command::new("ping").no_window().args(["-n", "120", "127.0.0.1"]).stdout(std::process::Stdio::null()).kill_on_drop(true).spawn().unwrap();
    let rpc = engine(&t, "sleep");
    t.ready().await;
    rpc.stop();
    assert!(t.gone().await, "子程序和父先走掉的孫都要收掉，還活著：{:?}", t.alive());
    assert!(other.try_wait().unwrap().is_none(), "不相干的程序不能碰");
}

#[tokio::test]
async fn _2376_windows_引擎自己結束_不收子孫() {
    let mut t = Tree::new();
    let rpc = engine(&t, "exit");
    t.ready().await;
    let end = Instant::now() + Duration::from_secs(30);
    while rpc.alive() {
        assert!(Instant::now() < end, "假引擎沒有自己結束");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    tokio::time::sleep(GRACE + Duration::from_secs(1)).await;
    assert_eq!(t.alive().len(), 2, "不是叫停的，一個都不收");
}

#[tokio::test]
async fn _2374_windows_stop_收掉_worker_的子孫() {
    let mut t = Tree::new();
    let spec = WorkerSpec {
        bin: "powershell".into(),
        pre_args: t.args(),
        mailbox_name: "T-收發室".into(),
        model: "haiku".into(),
        work_dir: t.dir.path().join("work"),
        nonce: "abcdef0123456789".into(),
        extra_env: t.env("sleep"),
        respond: None,
    };
    let (w, mut rx) = ProcWorker::spawn(spec, |_| {});
    let Some(WorkerLine::Started(_)) = rx.recv().await else { panic!("worker 沒起來") };
    t.ready().await;
    w.stop();
    assert!(t.gone().await, "worker 的子孫要收掉，還活著：{:?}", t.alive());
}

#[test]
fn _2376_windows_job_允許脫離_不加_kill_on_close() {
    let job = new_job().unwrap();
    // SAFETY：info 先清零、長度照實給
    let flags = unsafe {
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        assert_ne!(QueryInformationJobObject(job.raw(), JobObjectExtendedLimitInformation, &mut info as *mut _ as *mut _, std::mem::size_of_val(&info) as u32, std::ptr::null_mut()), 0);
        info.BasicLimitInformation.LimitFlags
    };
    assert_eq!(flags, JOB_OBJECT_LIMIT_BREAKAWAY_OK);
}
