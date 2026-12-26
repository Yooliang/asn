use crate::cli::args_text;
use super::*;

fn utf16_file(text: &str, big: bool) -> Vec<u8> {
    std::iter::once(0xFEFF).chain(text.encode_utf16()).flat_map(|u| if big { u.to_be_bytes() } else { u.to_le_bytes() }).collect()
}

#[test]
fn 內文用哪種方式存成檔案_對方收到的都一樣() {
    const TEXT: &str = "# 週報\n@小明 看一下 😀";
    const BIG5: [u8; 4] = [0xA4, 0xA4, 0xA4, 0xE5];
    let b = backend(200);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let file = f.home.join("m.txt");
    let path = file.to_str().unwrap();
    let by_file = ["send", "--to", "PC1", "--body-file", path, "--no-reply"];
    let by_pipe = ["send", "--to", "PC1", "--body", "-", "--no-reply"];
    let with_bom = [&[0xEF, 0xBB, 0xBF], TEXT.as_bytes()].concat();
    for bytes in [TEXT.as_bytes().to_vec(), with_bom, utf16_file(TEXT, false), utf16_file(TEXT, true)] {
        std::fs::write(&file, &bytes).unwrap();
        assert_eq!(go(&f.env, &by_file, "").0, 0);
        assert_eq!(go_bytes(&f.env, &by_pipe, &bytes).0, 0);
    }
    let sent = b.of("send");
    assert_eq!(sent.len(), 8);
    assert!(sent.iter().all(|r| r.json()["body"] == TEXT), "{:?}", sent.iter().map(|r| r.json()["body"].clone()).collect::<Vec<_>>());

    let odd = [utf16_file(TEXT, false), vec![0x41]].concat();
    for bytes in [BIG5.to_vec(), odd, vec![0xFF, 0xFE, 0x00, 0xD8]] {
        std::fs::write(&file, &bytes).unwrap();
        let (code, _, err) = go(&f.env, &by_file, "");
        assert_eq!(code, 1);
        assert!(err.contains(path) && err.contains("UTF-8"), "{err}");
        let (code, _, err) = go_bytes(&f.env, &by_pipe, &bytes);
        assert_eq!(code, 1);
        assert!(err.contains("--body-file") && !err.contains("stream did not"), "{err}");
    }
    assert_eq!(b.of("send").len(), 8);
    std::fs::remove_file(&file).unwrap();
    assert!(go(&f.env, &by_file, "").2.contains("讀不到"));
}

#[cfg(unix)]
#[test]
fn 指令裡有不是_utf8_的字時_說清楚是哪一個_不當掉() {
    use std::os::unix::ffi::OsStringExt;
    let os = |b: &[u8]| std::ffi::OsString::from_vec(b.to_vec());
    assert_eq!(args_text([os(b"send"), os("早安".as_bytes())].into_iter()), Ok(vec!["send".to_string(), "早安".to_string()]));
    let why = args_text([os(b"send"), os(b"scan-\xA4\xA4.png")].into_iter()).unwrap_err();
    assert!(why.contains("「scan-") && why.contains("UTF-8") && why.contains("--body-file"), "{why}");
}
