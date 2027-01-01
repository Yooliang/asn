use super::super::tests::Npm;
use super::super::{of, updatable, with_record, NpmTool};
use super::*;
use serde_json::json;
use std::cell::RefCell;

const GROK: &str = "@xai-official/grok";
const LINUX: &str = "@xai-official/grok-linux-x64/1.0.122";
const V122: &[u8] = &[27, 14, 0, 248, 165, 93, 96, 98, 100, 84, 33, 178, 4, 57, 250, 67, 122];
const V123: &[u8] = &[27, 14, 0, 248, 5, 54, 198, 230, 19, 173, 42, 68, 150, 32, 71, 127, 72, 59];

fn tool() -> Tool<'static> {
    let npm: &'static NpmTool = of("grok").unwrap();
    Tool { label: "Grok CLI", binary: "grok", npm }
}

fn reads(exe: &Path) -> Result<(i32, String), String> {
    std::fs::read_to_string(exe).map(|said| (0, said)).map_err(|e| e.to_string())
}

fn tgz(dir: &Path, packed: &[u8]) -> PathBuf {
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(vec![], flate2::Compression::fast()));
    let mut head = tar::Header::new_gnu();
    head.set_size(packed.len() as u64);
    tar.append_data(&mut head, format!("package/bin/grok{EXE}.br"), packed).unwrap();
    let file = dir.join("x.tgz");
    std::fs::write(&file, tar.into_inner().unwrap().finish().unwrap()).unwrap();
    file
}

struct Pc(tempfile::TempDir);

impl Pc {
    fn new() -> Self {
        Pc(tempfile::tempdir().unwrap())
    }
    fn bin(&self) -> PathBuf {
        self.0.path().join("bin")
    }
    fn exe(&self) -> PathBuf {
        self.bin().join(format!("grok{EXE}"))
    }
    fn put(&self, version: &str, packed: &[u8]) -> Result<PathBuf, Fail> {
        super::put(&tool(), version, &tgz(self.0.path(), packed), &self.exe(), &reads)
    }
    fn files(&self) -> Vec<String> {
        let mut all: Vec<_> = std::fs::read_dir(self.bin()).map_or(vec![], |d| d.map(|e| e.unwrap().file_name().into_string().unwrap()).collect());
        all.sort();
        all
    }
    fn install(&self, fetch: &Npm) -> Fail {
        let t = tool();
        with_record(&t, |rec| install(&t, fetch, "linux-x64", &self.bin(), self.0.path(), &reads, rec)).0.unwrap_err()
    }
}

#[test]
fn _9226_解開放好_換新版時舊的那一份還留著() {
    let pc = Pc::new();
    let first = pc.put("1.0.122", V122).unwrap();
    assert_eq!(reads(&pc.exe()).unwrap().1, "program 1.0.122");
    assert!(ours(&pc.exe()));
    let second = pc.put("1.0.123", V123).unwrap();
    assert_eq!(reads(&pc.exe()).unwrap().1, "program 1.0.123");
    assert!(first.is_file() && second.is_file(), "正在跑的舊版不受影響");
    assert_eq!(pc.files().len(), 3, "沒有留下暫存檔：{:?}", pc.files());
    #[cfg(unix)]
    assert_eq!(std::os::unix::fs::PermissionsExt::mode(&second.metadata().unwrap().permissions()) & 0o777, 0o755);
}

#[test]
fn _9226_解不開_或執行起來不是那一版_原本的照樣能用() {
    let pc = Pc::new();
    pc.put("1.0.122", V122).unwrap();
    for (packed, say) in [(&b"not brotli at all"[..], "不一樣"), (V122, "執行不起來")] {
        let e = pc.put("1.0.123", packed).unwrap_err();
        assert!(e.shown.contains(say), "{e:?}");
        assert_eq!((reads(&pc.exe()).unwrap().1.as_str(), pc.files().len()), ("program 1.0.122", 2), "{say}");
    }
}

#[test]
fn _9226_平台那一包的簽章_版本_檔案_三樣都要對() {
    let other = json!(format!("sha512-{}==", "A".repeat(86)));
    for (why, fetch, say) in [
        ("檔案不是簽過的那個", Npm::real(), "不一樣"),
        ("平台那一包的雜湊被換", Npm::real().change_in(LINUX, "/dist/integrity", other), "簽章沒有通過"),
        ("平台那一包是別版", Npm::real().change_in(LINUX, "/version", json!("1.0.121")), "資料不對"),
        ("拿別的套件頂替", Npm::real().change_in(LINUX, "/name", json!(GROK)), "資料不對"),
        ("主套件的版本被換", Npm::real().change_in(GROK, "/version", json!("1.0.121")), "簽章沒有通過"),
    ] {
        let pc = Pc::new();
        let e = pc.install(&fetch);
        assert!(e.shown.contains(say), "{why}：{e:?}");
        assert!(pc.files().is_empty() && !pc.0.path().join("kept-grok").exists(), "{why}：什麼都不留");
    }
}

#[test]
fn _9226_別的方式裝的不動_比較新的不換舊() {
    let pc = Pc::new();
    std::fs::create_dir_all(pc.bin()).unwrap();
    std::fs::write(pc.exe(), "program 0.9").unwrap();
    assert!(!ours(&pc.exe()));
    assert!(pc.install(&Npm::real()).shown.contains("別的方式裝的"));
    assert_eq!(reads(&pc.exe()).unwrap().1, "program 0.9");
    let pc = Pc::new();
    pc.put("1.0.123", V123).unwrap();
    let asked = RefCell::new(0);
    let t = tool();
    let ask = |exe: &Path| {
        *asked.borrow_mut() += 1;
        reads(exe)
    };
    let e = with_record(&t, |rec| install(&t, &Npm::real(), "linux-x64", &pc.bin(), pc.0.path(), &ask, rec)).0.unwrap_err();
    assert!(e.shown.contains("比較新的版本（1.0.123）") && *asked.borrow() == 1, "{e:?}");
}

#[test]
fn 上一次換下來的舊檔還刪不掉_就換一個名字放_之後再清() {
    let d = tempfile::tempdir().unwrap();
    let exe = d.path().join(format!("grok{EXE}"));
    let (first, second) = (exe.with_extension("asn-old0"), exe.with_extension("asn-old1"));
    assert_eq!(aside(&exe).unwrap(), first);
    std::fs::create_dir(&first).unwrap();
    std::fs::write(&second, "old").unwrap();
    assert_eq!(aside(&exe).unwrap(), second);
    assert!(!second.exists() && first.exists());
}

#[test]
fn 沒有_node_也能裝_只看這台有沒有對應的那一包() {
    assert!(build().is_some());
    assert!(super::super::ready("grok"));
}

fn placed(home: &Path, points_to: &str) -> PathBuf {
    let bin = home.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let (exe, file) = (bin.join(format!("grok{EXE}")), format!("{points_to}{EXE}"));
    std::fs::write(bin.join(&file), "program").unwrap();
    same_as(&bin.join(&file), &exe).unwrap();
    exe
}

#[test]
fn _9271_只有_asn_放的那一種才算自己的_才由_asn_更新() {
    let d = tempfile::tempdir().unwrap();
    for (points_to, mine) in [("grok-1.0.122", true), ("grok-latest", false), ("grok1.0.122", false), ("other-1.0.122", false)] {
        let exe = placed(&d.path().join(points_to), points_to);
        assert_eq!((ours(&exe), updatable("grok", Some(exe))), (mine, mine), "{points_to}");
    }
    let plain = d.path().join(format!("grok{EXE}"));
    std::fs::write(&plain, "program").unwrap();
    assert!(!ours(&plain) && !updatable("grok", Some(plain)) && !updatable("grok", None), "沒有指到帶版號的檔");
}

#[cfg(windows)]
#[test]
fn _9271_大小不一樣就不是同一份() {
    let d = tempfile::tempdir().unwrap();
    let exe = placed(d.path(), "grok-1.0.122");
    std::fs::write(&exe, "another program").unwrap();
    assert!(!ours(&exe));
}

#[test]
fn _9271_裝好才記下是哪一份_沒裝成記錄不動_檔被換過就不認() {
    let pc = Pc::new();
    let home = pc.0.path();
    let put = |version: &str, packed: &[u8]| put_and_note(&tool(), version, &tgz(home, packed), &pc.exe(), home, &reads);
    let known = || crate::agent_setup::kept::unchanged(home, "grok");
    let file = |version: &str| pc.bin().join(format!("grok-{version}{EXE}"));
    assert_eq!(known(), None);
    put("1.0.122", V122).unwrap();
    assert_eq!(known(), Some(file("1.0.122")), "記的是帶版號的那一份");
    put("1.0.123", V122).unwrap_err();
    assert_eq!(known(), Some(file("1.0.122")), "沒裝成");
    put("1.0.123", V123).unwrap();
    assert_eq!(known(), Some(file("1.0.123")));
    std::fs::write(file("1.0.123"), "program 1.0.123 changed").unwrap();
    assert_eq!(known(), None, "換過");
}

#[test]
fn _9271_安裝紀錄寫得出版本_簽章來源_和下載檔的雜湊() {
    let pc = Pc::new();
    let t = tool();
    let (r, rec) = with_record(&t, |rec| install(&t, &Npm::real(), "linux-x64", &pc.bin(), pc.0.path(), &reads, rec));
    assert!(r.is_err() && !rec.ok);
    assert_eq!((rec.version.as_deref(), rec.signer.as_deref(), rec.sum.is_some()), (Some("1.0.122"), Some("npm registry"), true));
}
