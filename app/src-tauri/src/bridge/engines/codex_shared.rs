use super::OpenWindow;
use std::path::Path;

#[derive(Clone, Debug, PartialEq)]
pub struct Talk {
    pub id: String,
    pub name: String,
    pub cwd: String,
}

impl Talk {
    #[cfg(any(target_os = "linux", test))]
    fn at(&self, pid: u32) -> OpenWindow {
        OpenWindow { pid, name: self.name.clone(), cwd: self.cwd.clone(), session_id: self.id.clone() }
    }
}

#[cfg(target_os = "linux")]
pub fn windows(home: &Path, partners: &[Talk]) -> Vec<OpenWindow> {
    use super::codex_lock::holders;
    let services = service_pids(home);
    let holders_of = |id: &String| holders(home, std::slice::from_ref(id));
    let mut out: Vec<OpenWindow> = partners.iter().flat_map(|t| holders_of(&t.id).into_iter().map(|pid| t.at(pid))).filter(|w| !services.contains(&w.pid)).collect();
    if services.is_empty() {
        return out;
    }
    let ids: Vec<&String> = partners.iter().map(|t| &t.id).collect();
    let by_service = |id: &String| holders_of(id).iter().any(|p| services.contains(p));
    let shared: Vec<Talk> = partners.iter().filter(|t| by_service(&t.id)).cloned().collect();
    if shared.is_empty() {
        return out;
    }
    let locked: Vec<String> = super::codex_state::locked_thread_ids(home, true).into_iter().collect();
    let others: Vec<String> = locked.iter().filter(|id| !ids.contains(id) && by_service(id)).cloned().collect();
    let taken = [services.clone(), holders(home, &locked)].concat();
    out.extend(match_seats(&shared, &others, seats(&crate::launch::switch::RealOs), &taken));
    out
}

#[cfg(not(target_os = "linux"))]
pub fn windows(_home: &Path, _partners: &[Talk]) -> Vec<OpenWindow> {
    vec![]
}

#[cfg(target_os = "linux")]
pub fn service_pids(home: &Path) -> Vec<u32> {
    static UNREADABLE: std::sync::Once = std::sync::Once::new();
    let dir = home.join("app-server-daemon");
    ["daemon.pid", "daemon-updater.pid"]
        .iter()
        .filter_map(|f| {
            let text = std::fs::read_to_string(dir.join(f)).ok().filter(|t| !t.trim().is_empty())?;
            let Some((pid, ticks)) = service_record(&text) else {
                UNREADABLE.call_once(|| elog!("[ASN] codex: unknown format in {f}, its shared service will show up in the roster"));
                return None;
            };
            let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
            (crate::heartbeat::start_ticks(&stat) == Some(ticks)).then_some(pid)
        })
        .collect()
}

#[cfg(not(target_os = "linux"))]
pub fn service_pids(_home: &Path) -> Vec<u32> {
    vec![]
}

#[cfg(any(target_os = "linux", test))]
fn service_record(text: &str) -> Option<(u32, u64)> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    Some((u32::try_from(v.get("pid")?.as_u64()?).ok()?, v.pointer("/processIdentity/startTicks")?.as_u64()?))
}

#[cfg(any(target_os = "linux", test))]
#[derive(Clone)]
struct Seat {
    pid: u32,
    started_ms: u64,
    cwd: std::path::PathBuf,
    resumed: Option<String>,
}

#[cfg(any(target_os = "linux", test))]
const WITHOUT_WINDOW: &[&str] = &["app-server", "exec", "e", "queue", "review", "mcp", "mcp-server", "login", "logout"];

#[cfg(any(target_os = "linux", test))]
fn seat(pid: u32, started_ms: u64, cwd: &str, args: &[String]) -> Option<Seat> {
    if args.iter().skip(1).any(|a| WITHOUT_WINDOW.contains(&a.as_str())) {
        return None;
    }
    let dir = crate::launch::switch::last_flag_value(args, &["-C", "--cd"], "--cd=").unwrap_or_default();
    let resumed = args.iter().any(|a| a == "resume").then(|| super::codex_ops::resume_target(args).unwrap_or_default());
    Some(Seat { pid, started_ms, cwd: Path::new(cwd).join(dir), resumed })
}

#[cfg(target_os = "linux")]
fn seats(os: &dyn crate::launch::switch::Os) -> Vec<Seat> {
    let codex = |program: &str| crate::bridge::procscan::engine_of_process(program, &[]) == Some("codex");
    os.processes()
        .iter()
        .filter(|p| codex(&p.name))
        .filter_map(|p| seat(p.pid, os.started_ms(p.pid)?, &os.cwd(p.pid)?, &crate::launch::switch::parse_cmdline(&os.cmdline(p.pid)?)))
        .collect()
}

#[cfg(any(target_os = "linux", test))]
fn born_ms(thread: &str) -> Option<u64> {
    let hex: String = thread.chars().filter(|c| *c != '-').collect();
    (hex.len() == 32 && hex.is_ascii() && &hex[12..13] == "7").then(|| u64::from_str_radix(&hex[..12], 16).ok()).flatten()
}

#[cfg(any(target_os = "linux", test))]
const FIRST_TALK_WITHIN_MS: u64 = 60_000;

#[cfg(any(target_os = "linux", test))]
fn match_seats(partners: &[Talk], others: &[String], mut free: Vec<Seat>, taken: &[u32]) -> Vec<OpenWindow> {
    free.retain(|s| !taken.contains(&s.pid));
    let mut out = vec![];
    let mut waiting: Vec<(u64, Option<&Talk>)> = others.iter().filter_map(|id| Some((born_ms(id)?, None))).collect();
    for t in partners {
        let by = |word: &str| -> Vec<u32> { free.iter().filter(|s| !word.is_empty() && s.resumed.as_deref().is_some_and(|r| r.eq_ignore_ascii_case(word))).map(|s| s.pid).collect() };
        let mut hits = by(&t.id);
        if hits.is_empty() {
            hits = Some(by(&t.name)).filter(|h| h.len() == 1).unwrap_or_default();
        }
        if hits.is_empty() {
            waiting.extend(born_ms(&t.id).map(|b| (b, Some(t))));
        }
        out.extend(hits.into_iter().map(|pid| t.at(pid)));
    }
    free.retain(|s| s.resumed.is_none());
    loop {
        let mut picks: Vec<(u64, u32, usize)> = vec![];
        for (i, (born, talk)) in waiting.iter().enumerate() {
            let mut fits = free.iter().filter(|s| talk.is_none_or(|t| Path::new(&t.cwd) == s.cwd) && s.started_ms <= *born && born - s.started_ms <= FIRST_TALK_WITHIN_MS);
            if let (Some(s), None) = (fits.next(), fits.next()) {
                picks.push((born - s.started_ms, s.pid, i));
            }
        }
        let Some((_, pid, i)) = picks.into_iter().min() else { return out };
        out.extend(waiting.remove(i).1.map(|t| t.at(pid)));
        free.retain(|s| s.pid != pid);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OLD: &str = "01a2c756-4127-74c1-9879-7b5302d36c7c";
    const BORN: u64 = 1_798_640_709_801;

    fn id(ms: u64) -> String {
        let hex = format!("{ms:012x}");
        format!("{}-{}-79c1-8635-5be116b6162a", &hex[..8], &hex[8..])
    }

    fn talk(id: &str, cwd: &str) -> Talk {
        Talk { id: id.into(), name: format!("名-{}", &id[..13]), cwd: cwd.into() }
    }

    fn open(pid: u32, started_ms: u64, cwd: &str, args: &[&str]) -> Option<Seat> {
        let args: Vec<String> = std::iter::once("codex").chain(args.iter().copied()).map(String::from).collect();
        seat(pid, started_ms, cwd, &args)
    }

    fn ask(partners: &[Talk], others: &[String], seats: &[Option<Seat>]) -> Vec<u32> {
        let found = match_seats(partners, others, seats.iter().flatten().cloned().collect(), &[99]);
        let mut got: Vec<u32> = found.iter().map(|w| w.pid).collect();
        got.sort_unstable();
        got
    }

    #[test]
    fn _7822_共用背景服務時_照開視窗的時間和資料夾對到視窗() {
        assert_eq!(born_ms("01a2c757-30a9-79c1-8635-5be116b6162a"), Some(BORN), "對話代號前半是建立時間");
        for bad in ["", "7", "00000000-0000-4000-8000-00000000ffff", "01a2c757-30a9-79c1-8635-5be116b6162", "資料夾資料夾資料夾資-資"] {
            assert_eq!(born_ms(bad), None, "{bad}");
        }
        let one = [talk(&id(BORN), "/p")];
        let only = |s: Option<Seat>| ask(&one, &[], &[s]);
        assert_eq!(only(open(5, BORN - 1_000, "/p", &[])), [5]);
        assert_eq!(only(open(5, BORN - 1_000, "/p/", &["fork", OLD])), [5], "分出去的是新對話");
        assert_eq!(only(open(5, BORN - 1_000, "/x", &["-C", "/p"])), [5]);
        assert_eq!(only(open(5, BORN - 60_000, "/p", &[])), [5]);
        let none = [0u32; 0];
        assert_eq!(only(open(5, BORN - 60_001, "/p", &[])), none, "開太久了，對不上");
        assert_eq!(only(open(5, BORN + 1, "/p", &[])), none, "對話建好以後才開的不是它");
        assert_eq!(only(open(5, BORN - 1_000, "/other", &[])), none);
        for quiet in WITHOUT_WINDOW {
            assert_eq!(only(open(5, BORN - 1_000, "/p", &[quiet, "x"])), none, "{quiet} 沒有視窗");
        }
    }

    #[test]
    fn _7822_同一個資料夾連開幾個_對得出來的才算_分不出來的照舊列() {
        let (first, second) = (talk(&id(BORN), "/p"), talk(&id(BORN + 10_000), "/p"));
        let two = [open(5, BORN - 1_000, "/p", &[]), open(6, BORN + 9_000, "/p", &[])];
        assert_eq!(ask(&[first.clone(), second.clone()], &[], &two), [5, 6]);
        let mut whose: Vec<(u32, String)> = match_seats(&[second.clone(), first.clone()], &[], two.iter().flatten().cloned().collect(), &[]).into_iter().map(|w| (w.pid, w.session_id)).collect();
        whose.sort();
        assert_eq!(whose, [(5, first.id.clone()), (6, second.id.clone())], "各認各的，不能對調");
        assert_eq!(ask(&[second.clone()], &[first.id.clone()], &two), [6], "沒取名的那段先配走它自己的視窗");
        assert_eq!(ask(&[second.clone()], &[first.id.clone()], &two[..1]), [0u32; 0], "夥伴的視窗關了，不拿別人的來抵");
        assert_eq!(ask(&[second.clone()], &[], &two), [0u32; 0], "兩個都有可能就不猜");
        let alone = [open(99, BORN - 1_000, "/p", &[]), two[1].clone()];
        assert_eq!(ask(&[second.clone()], &[], &alone), [6], "自己鎖著對話的視窗不走背景服務，先扣掉");
        let late = talk(&id(BORN + 30_000), "/p");
        assert_eq!(ask(&[late], &[], &two), [0u32; 0], "開著一陣子才開新對話，也可能是另一個");
        let close = [open(5, BORN - 1_000, "/p", &[]), open(6, BORN - 1_000, "/p", &[])];
        assert_eq!(ask(&[first], &[], &close), [0u32; 0]);
    }

    #[test]
    fn _7822_接回舊對話的視窗_照參數裡的代號或名字對() {
        let old = talk(OLD, "/moved");
        let none = [0u32; 0];
        for args in [&["-c", "x=1", "resume", OLD][..], &["resume", "--search", OLD], &["resume", &OLD.to_uppercase()], &["resume", &old.name]] {
            assert_eq!(ask(&[old.clone()], &[], &[open(5, BORN, "/p", args), open(6, BORN, "/p", &["resume", "別人"])]), [5], "{args:?}");
        }
        let same_name = [open(5, BORN, "/p", &["resume", &old.name]), open(6, BORN, "/p", &["resume", &old.name])];
        assert_eq!(ask(&[old], &[], &same_name), none, "兩個都寫這個名字就不猜");
        let fresh = talk(&id(BORN), "/p");
        assert_eq!(ask(&[fresh.clone()], &[], &[open(8, BORN - 1_000, "/p", &["resume", OLD])]), none, "接回別段的視窗不拿時間去對");
        assert_eq!(ask(&[fresh], &[], &[open(8, BORN - 1_000, "/p", &["resume"])]), none);
    }

    #[test]
    fn _7822_背景服務的紀錄_欄位不對就不認() {
        let text = |pid: &str, id: &str| format!(r#"{{"pid":{pid},"processIdentity":{id}}}"#);
        assert_eq!(service_record(&text("34167", r#"{"bootId":"b","startTicks":1915546}"#)), Some((34167, 1915546)));
        for bad in [text("34167", r#"{"startTicks":"1915546"}"#), text("34167", "{}"), text("99999999999", r#"{"startTicks":1}"#), "{\"pid\":3416".into(), "34167".into()] {
            assert_eq!(service_record(&bad), None, "{bad}");
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn _7822_背景服務和更新小程式照它自己的紀錄認_程序編號被別人用走就不算() {
        let me = std::process::id();
        let ticks = crate::heartbeat::start_ticks(&std::fs::read_to_string("/proc/self/stat").unwrap()).unwrap();
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join("app-server-daemon");
        std::fs::create_dir(&dir).unwrap();
        let put = |f: &str, t: u64| std::fs::write(dir.join(f), serde_json::json!({ "pid": me, "processIdentity": { "startTicks": t } }).to_string()).unwrap();
        assert_eq!(service_pids(d.path()), [0u32; 0]);
        put("daemon-updater.pid", ticks);
        assert_eq!(service_pids(d.path()), [me]);
        put("daemon-updater.pid", ticks + 1);
        assert_eq!(service_pids(d.path()), [0u32; 0]);
        put("daemon.pid", ticks);
        assert_eq!(service_pids(d.path()), [me]);
        assert_eq!(windows(d.path(), &[]), [], "背景服務不是視窗，分開回報");
    }
}
