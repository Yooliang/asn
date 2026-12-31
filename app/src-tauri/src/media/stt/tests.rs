use super::*;
use std::io::{Read, Write as _};

fn wav(seconds: f32) -> Vec<u8> {
    let n = (seconds * RATE as f32) as usize;
    let mut v = Vec::new();
    v.extend_from_slice(b"RIFF");
    v.extend_from_slice(&((36 + n * 2) as u32).to_le_bytes());
    v.extend_from_slice(b"WAVEfmt ");
    v.extend_from_slice(&16u32.to_le_bytes());
    v.extend_from_slice(&1u16.to_le_bytes());
    v.extend_from_slice(&1u16.to_le_bytes());
    v.extend_from_slice(&RATE.to_le_bytes());
    v.extend_from_slice(&(RATE * 2).to_le_bytes());
    v.extend_from_slice(&2u16.to_le_bytes());
    v.extend_from_slice(&16u16.to_le_bytes());
    v.extend_from_slice(b"data");
    v.extend_from_slice(&((n * 2) as u32).to_le_bytes());
    v.extend(std::iter::repeat(0u8).take(n * 2));
    v
}

#[test]
fn 固定的校驗碼與檔案_網址和長度對得上() {
    assert_eq!(ENGINE_SHA256.len(), 64);
    assert!(ENGINE_URL.starts_with("https://github.com/ggml-org/whisper.cpp/releases/download/") && ENGINE_URL.contains(ENGINE_TAG));
    for m in &MODELS {
        assert_eq!(m.sha256.len(), 64, "{}", m.id);
        assert!(m.sha256.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "{}", m.id);
        assert!(m.url.starts_with("https://huggingface.co/ggerganov/whisper.cpp/resolve/") && m.url.ends_with(m.file), "{}", m.id);
        assert!(model_of(m.id).is_some());
    }
    assert!(model_of("../x").is_none());
    // 設定檔能選的模型都要有對應
    for id in crate::voicecfg::MODEL_IDS {
        assert!(model_of(id).is_some(), "{id}");
    }
}

#[test]
fn 檢查_wav_規格() {
    assert!((check_wav(&wav(1.5)).unwrap() - 1.5).abs() < 0.01);
    assert!(check_wav(&[]).is_err() && check_wav(b"RIFFxxxx").is_err());
    let mut bad = wav(1.0);
    bad[24] = 0x44; // 取樣率改掉
    assert!(check_wav(&bad).is_err());
    let mut stereo = wav(1.0);
    stereo[22] = 2;
    assert!(check_wav(&stereo).is_err());
    let mut trunc = wav(1.0);
    trunc.truncate(trunc.len() - 10);
    assert!(check_wav(&trunc).is_err(), "宣告的長度比實際長");
    assert!(check_wav(&wav(MAX_SECONDS as f32 + 5.0)).is_err(), "超過 60 秒");
    assert!(check_wav(&wav(MAX_SECONDS as f32)).is_ok());
    let mut empty = wav(0.0);
    empty.truncate(44);
    assert!(check_wav(&empty).is_err());
}

#[test]
fn 辨識參數與結果讀取() {
    let a: Vec<String> = build_args(Path::new("m.bin"), Path::new("a.wav"), Path::new("out"), "zh", 4, &[]).iter().map(|s| s.to_string_lossy().to_string()).collect();
    assert_eq!(&a[..4], ["-m", "m.bin", "-f", "a.wav"]);
    for flag in ["-nt", "-np", "-otxt", "--prompt"] {
        assert!(a.contains(&flag.to_string()), "{flag}");
    }
    assert!(a.windows(2).any(|w| w == ["-l", "zh"]) && a.windows(2).any(|w| w == ["-t", "4"]));
    let en: Vec<String> = build_args(Path::new("m"), Path::new("a"), Path::new("o"), "en", 2, &ns(&["正見"])).iter().map(|s| s.to_string_lossy().to_string()).collect();
    assert!(!en.contains(&"--prompt".to_string()), "只有中文才帶繁體提示");
    assert_eq!(read_transcript(" 你好\n\n 世界 \r\n"), "你好 世界");
    assert_eq!(read_transcript("\n \n"), "");
}

#[test]
fn prompt_echo_is_dropped() {
    let p = prompt_for("zh").unwrap();
    assert!(is_prompt_echo(p, &[]));
    assert!(is_prompt_echo("請使用正確的標點符號。", &[]));
    assert!(is_prompt_echo("以下是繁體中文的句子，", &[]));
    assert!(is_prompt_echo(&format!("{p} {p}"), &[]));
    assert!(!is_prompt_echo("", &[]));
    assert!(!is_prompt_echo("標點符號", &[]));
    assert!(!is_prompt_echo("你好，今天天氣很好", &[]));
}

fn ns(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

#[test]
fn 名字整理_去重_上限() {
    assert_eq!(clean_names(&ns(&["正見", " 正見 ", "ASN", "asn", "", "（希緒）", "「」"])), ["正見", "ASN", "希緒"]);
    let many: Vec<String> = (0..40).map(|i| format!("夥伴{i}")).collect();
    assert_eq!(clean_names(&many).len(), NAME_HINT_MAX_NAMES);
    assert!(clean_names(&ns(&["一二三四五六七八九十一二三四五六七"])).is_empty(), "單一名字太長略過");
    let long: Vec<String> = (0..20).map(|i| format!("很長的夥伴名字{:02}", i)).collect(); // 每個 9 字
    let c = clean_names(&long);
    assert!(c.iter().map(|n| n.chars().count()).sum::<usize>() <= NAME_HINT_MAX_TOTAL && c.len() == 13, "總長上限：{}", c.len());
}

#[test]
fn 提示詞帶名字_沒名字照舊() {
    assert_eq!(prompt_with_names("zh", &[]).as_deref(), prompt_for("zh"));
    let p = prompt_with_names("zh", &ns(&["正見", "希緒"])).unwrap();
    assert!(p.starts_with(prompt_for("zh").unwrap()) && p.ends_with("相關人名：正見、希緒。"), "{p}");
    assert!(prompt_with_names("en", &ns(&["正見"])).is_none(), "非中文不帶提示詞");
    let a: Vec<String> = build_args(Path::new("m"), Path::new("a"), Path::new("o"), "zh", 2, &ns(&["正見"])).iter().map(|s| s.to_string_lossy().to_string()).collect();
    assert!(a.windows(2).any(|w| w[0] == "--prompt" && w[1].contains("正見")));
}

#[test]
fn 動態提示詞回音_單獨念名字不算() {
    let names = ns(&["正見", "希緒", "Claude 夥伴小幫手"]);
    // 名字子句被念回來（含前綴）：算回音
    assert!(is_prompt_echo("相關人名：正見、希緒。", &names));
    assert!(is_prompt_echo("相關人名正見希緒", &names));
    assert!(is_prompt_echo("請使用正確的標點符號。相關人名：正見、希緒。", &names));
    // 整段都是提示詞：照舊算回音
    assert!(is_prompt_echo(prompt_for("zh").unwrap(), &names));
    // 單獨念名字（含長名字、多個名字）是正常說話
    assert!(!is_prompt_echo("正見", &names));
    assert!(!is_prompt_echo("希緒。", &names));
    assert!(!is_prompt_echo("Claude 夥伴小幫手", &names));
    assert!(!is_prompt_echo("正見，希緒", &names));
    // 名字加真的話：不是回音
    assert!(!is_prompt_echo("正見你好嗎", &names));
    // 沒帶名字時，名字子句不算提示詞（沒送出去就不會被念回來）
    assert!(!is_prompt_echo("相關人名：正見、希緒。", &[]));
}

#[test]
fn short_or_quiet_wav_is_skipped() {
    // wav() 產生的是全零（靜音）
    assert!(too_short_or_quiet(&wav(2.0)), "靜音");
    let mut loud = wav(2.0);
    for i in (44..loud.len()).step_by(2) {
        let v: i16 = if (i / 2) % 40 < 20 { 3000 } else { -3000 };
        loud[i..i + 2].copy_from_slice(&v.to_le_bytes());
    }
    assert!(!too_short_or_quiet(&loud));
    let mut short = wav(0.3);
    for i in (44..short.len()).step_by(2) {
        short[i..i + 2].copy_from_slice(&3000i16.to_le_bytes());
    }
    assert!(too_short_or_quiet(&short), "太短");
}

/// 起一個只服務一次的本機 HTTP 伺服器
fn serve(status: &str, body: Vec<u8>) -> (String, std::thread::JoinHandle<()>) {
    let ln = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}/f", ln.local_addr().unwrap().port());
    let status = status.to_string();
    let th = std::thread::spawn(move || {
        let (mut s, _) = ln.accept().unwrap();
        let mut buf = [0u8; 2048];
        let _ = s.read(&mut buf);
        let _ = write!(s, "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
        let _ = s.write_all(&body);
    });
    (url, th)
}
fn sha(b: &[u8]) -> String {
    hex_of(&Sha256::digest(b))
}

#[tokio::test]
async fn 下載_校驗碼對才留下() {
    let d = tempfile::tempdir().unwrap();
    let data = vec![7u8; 1_300_000];
    let (url, th) = serve("200 OK", data.clone());
    let dest = d.path().join("sub").join("f.bin");
    let mut seen = 0u32;
    download_verified(&reqwest::Client::new(), &url, &dest, &sha(&data).to_uppercase(), 2_000_000, |_, _| seen += 1).await.unwrap();
    th.join().unwrap();
    assert_eq!(std::fs::read(&dest).unwrap(), data);
    assert!(seen >= 2, "有回報進度");
    assert!(!PathBuf::from(format!("{}.part", dest.display())).exists());
}

#[tokio::test]
async fn 下載_校驗碼不符_過大_失敗狀態都丟掉() {
    let d = tempfile::tempdir().unwrap();
    let data = vec![1u8; 5000];
    // 校驗碼不符
    let (url, th) = serve("200 OK", data.clone());
    let dest = d.path().join("a.bin");
    let e = download_verified(&reqwest::Client::new(), &url, &dest, &sha(b"other"), 10_000, |_, _| {}).await.unwrap_err();
    th.join().unwrap();
    assert!(e.contains("校驗碼不符"), "{e}");
    assert!(!dest.exists() && !PathBuf::from(format!("{}.part", dest.display())).exists());
    // 比預期大
    let (url, th) = serve("200 OK", data.clone());
    let dest = d.path().join("b.bin");
    let e = download_verified(&reqwest::Client::new(), &url, &dest, &sha(&data), 100, |_, _| {}).await.unwrap_err();
    th.join().unwrap();
    assert!(e.contains("比預期大"), "{e}");
    assert!(!dest.exists());
    // HTTP 404
    let (url, th) = serve("404 Not Found", b"no".to_vec());
    let dest = d.path().join("c.bin");
    let e = download_verified(&reqwest::Client::new(), &url, &dest, &sha(b"no"), 100, |_, _| {}).await.unwrap_err();
    th.join().unwrap();
    assert!(e.contains("404"), "{e}");
    assert!(!dest.exists());
}

fn make_zip(path: &Path, files: &[(&str, &[u8])]) {
    let mut z = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
    for (n, b) in files {
        z.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap();
        z.write_all(b).unwrap();
    }
    z.finish().unwrap();
}

#[test]
#[cfg(windows)]
fn 解壓縮_只收_release_底下的_cli_與_dll_路徑穿越一律略過() {
    let d = tempfile::tempdir().unwrap();
    let zp = d.path().join("e.zip");
    make_zip(&zp, &[
        ("Release/whisper-cli.exe", b"EXE"),
        ("Release/whisper.dll", b"DLL"),
        ("Release/ggml-cpu-x64.dll", b"G"),
        ("Release/bench.exe", b"no"),
        ("Release/sub/evil.dll", b"no"),
        ("Release/../evil.dll", b"no"),
        ("../evil.dll", b"no"),
        ("evil.dll", b"no"),
        ("Release/C:evil.dll", b"no"),
    ]);
    let dest = d.path().join("engine");
    assert_eq!(extract_engine(&zp, &dest).unwrap(), 3);
    let mut names: Vec<String> = std::fs::read_dir(&dest).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
    names.sort();
    assert_eq!(names, ["ggml-cpu-x64.dll", "whisper-cli.exe", "whisper.dll"]);
    assert!(!d.path().join("evil.dll").exists() && !dest.join("evil.dll").exists());
    // 重裝會整個換掉，不留舊檔
    make_zip(&zp, &[("Release/whisper-cli.exe", b"EXE2"), ("Release/whisper.dll", b"DLL2")]);
    extract_engine(&zp, &dest).unwrap();
    assert_eq!(std::fs::read_dir(&dest).unwrap().count(), 2);
    assert_eq!(std::fs::read(dest.join("whisper-cli.exe")).unwrap(), b"EXE2");
}

#[test]
#[cfg(windows)]
fn 解壓縮_缺引擎或不是壓縮檔就失敗_不留半成品() {
    let d = tempfile::tempdir().unwrap();
    let zp = d.path().join("e.zip");
    make_zip(&zp, &[("Release/bench.exe", b"x")]);
    let dest = d.path().join("engine");
    assert!(extract_engine(&zp, &dest).is_err());
    assert!(!dest.exists() && !PathBuf::from(format!("{}.tmp", dest.display())).exists());
    std::fs::write(&zp, b"not a zip").unwrap();
    assert!(extract_engine(&zp, &dest).is_err());
}

/// 一個會睡很久的假程式（只連本機的 ping／sleep，不碰網路）
fn sleeper() -> tokio::process::Command {
    #[cfg(windows)]
    let mut c = {
        let mut c = tokio::process::Command::new("ping.exe");
        c.args(["-n", "40", "127.0.0.1"]);
        c.no_window();
        c
    };
    #[cfg(not(windows))]
    let mut c = {
        let mut c = tokio::process::Command::new("sleep");
        c.arg("40");
        c.no_window();
        c
    };
    c.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).kill_on_drop(true);
    c
}
#[cfg_attr(windows, allow(dead_code))]
fn alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        let o = std::process::Command::new("tasklist").no_window().args(["/FI", &format!("PID eq {pid}"), "/NH"]).output().unwrap();
        String::from_utf8_lossy(&o.stdout).contains(&format!(" {pid} "))
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("kill").no_window().args(["-0", &pid.to_string()]).status().map(|s| s.success()).unwrap_or(false)
    }
}

/// 記住測試啟動的那一個子程序，之後問「它是不是真的結束了」。
/// 只用 PID 查（tasklist）不可靠（#2311）：Windows 會立刻把剛釋出的 PID 配給別的新程序，
/// 全套高並行時（大量測試同時開程序）查到的是別人，就誤判成「還沒死」。
/// 所以在 `on_spawn` 那一刻（PID 一定還是這個子程序的）就開一個程序控制代碼，之後看這個控制代碼有沒有訊號，
/// 與 PID 後來被誰用掉無關。正式程式已在回傳前 kill 並 wait，所以回傳後立刻檢查、不輪詢（輪詢會掩蓋沒等它結束的退步）。
struct Spawned {
    pid: std::sync::atomic::AtomicU32,
    #[cfg(windows)]
    handle: std::sync::atomic::AtomicUsize,
}
impl Spawned {
    fn new() -> Self {
        Spawned {
            pid: std::sync::atomic::AtomicU32::new(0),
            #[cfg(windows)]
            handle: std::sync::atomic::AtomicUsize::new(0),
        }
    }
    fn on_spawn(&self, p: u32) {
        self.pid.store(p, Ordering::SeqCst);
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};
            let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, p);
            assert!(!h.is_null(), "要能開啟剛啟動的子程序");
            self.handle.store(h as usize, Ordering::SeqCst);
        }
    }
    fn pid(&self) -> u32 {
        self.pid.load(Ordering::SeqCst)
    }
    fn gone(&self) -> bool {
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
            use windows_sys::Win32::System::Threading::WaitForSingleObject;
            let h = self.handle.load(Ordering::SeqCst);
            assert!(h != 0, "on_spawn 沒被呼叫");
            WaitForSingleObject(h as _, 0) == WAIT_OBJECT_0
        }
        #[cfg(not(windows))]
        {
            !alive(self.pid())
        }
    }
}
#[cfg(windows)]
impl Drop for Spawned {
    fn drop(&mut self) {
        let h = self.handle.load(Ordering::SeqCst);
        if h != 0 {
            unsafe { windows_sys::Win32::Foundation::CloseHandle(h as _) };
        }
    }
}

#[tokio::test]
async fn 子程序逾時_只結束那一個程序_很快就回() {
    let n = tokio::sync::Notify::new();
    let sp = Spawned::new();
    let t0 = std::time::Instant::now();
    let e = run_with_deadline(sleeper(), Duration::from_millis(400), &n, |p| sp.on_spawn(p)).await.unwrap_err();
    assert_eq!(e, "辨識逾時");
    // 假程式睡 40 秒；上限放寬到 30 秒容納機器忙碌時的啟動與排程延遲。逾時機制若失效，要等滿 40 秒才會回，仍會紅
    assert!(t0.elapsed() < Duration::from_secs(30), "不能等到睡醒：{:?}", t0.elapsed());
    let pid = sp.pid();
    assert!(pid != 0 && pid != std::process::id());
    assert!(sp.gone(), "逾時後那個子程序要真的結束");
}

#[tokio::test]
async fn 子程序被取消_也只結束那一個程序() {
    let n = std::sync::Arc::new(tokio::sync::Notify::new());
    let n2 = n.clone();
    // 只通知一次：不論通知比 run_with_deadline 開始等早或晚，都要立刻取消
    let kicker = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        n2.notify_one();
    });
    let sp = Spawned::new();
    let t0 = std::time::Instant::now();
    let e = run_with_deadline(sleeper(), Duration::from_secs(30), &n, |p| sp.on_spawn(p)).await.unwrap_err();
    kicker.abort();
    assert_eq!(e, "已取消");
    // 逾時設 30 秒、假程式睡 40 秒；取消機制失效時會變成「辨識逾時」而不是「已取消」，上面那句就會紅
    assert!(t0.elapsed() < Duration::from_secs(25));
    assert!(sp.gone(), "取消後那個子程序要真的結束");
}

#[tokio::test]
async fn 先取消_後才開始等_也立刻取消() {
    let n = tokio::sync::Notify::new();
    request_cancel(&n); // 通知發生在 run_with_deadline 開始等之前
    let sp = Spawned::new();
    let t0 = std::time::Instant::now();
    let e = run_with_deadline(sleeper(), Duration::from_secs(30), &n, |p| sp.on_spawn(p)).await.unwrap_err();
    assert_eq!(e, "已取消");
    assert!(t0.elapsed() < Duration::from_secs(25), "不能等到逾時：{:?}", t0.elapsed());
    assert!(sp.gone());
    // 許可只用一次：第二次不再被取消（用很短的逾時確認走的是逾時）
    let e = run_with_deadline(sleeper(), Duration::from_millis(300), &n, |_| {}).await.unwrap_err();
    assert_eq!(e, "辨識逾時");
}

#[tokio::test]
async fn 子程序正常結束_不受逾時影響_啟動失敗有說明() {
    let n = tokio::sync::Notify::new();
    #[cfg(windows)]
    let c = {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/C", "exit", "0"]);
        c.no_window();
        c
    };
    #[cfg(not(windows))]
    let c = {
        let mut c = tokio::process::Command::new("true");
        c.no_window();
        c
    };
    let s =run_with_deadline(c, Duration::from_secs(20), &n, |_| {}).await.unwrap();
    assert!(s.success());
    let e = run_with_deadline({ let mut c = tokio::process::Command::new("no-such-program-xyz"); c.no_window(); c }, Duration::from_secs(1), &n, |_| {}).await.unwrap_err();
    assert!(e.contains("啟動失敗"), "{e}");
}

#[test]
fn 狀態_沒下載就是沒準備好() {
    let d = tempfile::tempdir().unwrap();
    let s = status_of(d.path());
    assert!(!s.engine && !s.ready && s.models.iter().all(|m| !m.ready));
    assert_eq!((s.lang.as_str(), s.model.as_str()), ("zh", "small"));
    // 引擎在、模型長度不對（沒下載完）也不算
    let ed = engine_dir(d.path());
    std::fs::create_dir_all(&ed).unwrap();
    std::fs::write(ed.join(engine_cli_name()), b"x").unwrap();
    if cfg!(windows) {
        std::fs::write(ed.join("whisper.dll"), b"x").unwrap();
    } else {
        std::fs::write(ed.join("libwhisper.so"), b"").unwrap();
        assert!(!status_of(d.path()).engine, "以前解壞的那一份不算裝好");
        std::fs::write(ed.join("libwhisper.so.1"), b"x").unwrap();
    }
    let mp = model_path(d.path(), &MODELS[0]);
    std::fs::create_dir_all(mp.parent().unwrap()).unwrap();
    std::fs::write(&mp, b"short").unwrap();
    let s = status_of(d.path());
    assert!(s.engine && !s.ready);
}
