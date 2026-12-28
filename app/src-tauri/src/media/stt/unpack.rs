use std::path::Path;

pub(crate) fn usable(dir: &Path) -> bool {
    dir.join("whisper-cli").is_file() && dir.join("libwhisper.so.1").is_file()
}

pub(crate) fn extract_engine(tar_path: &Path, tmp: &Path, dest: &Path) -> Result<usize, String> {
    const PREFIX: &str = "whisper-bin-ubuntu-x64/";
    let file = std::fs::File::open(tar_path).map_err(|e| format!("開啟壓縮檔失敗：{e}"))?;
    let dec = flate2::read::GzDecoder::new(file);
    let mut archive = tar::Archive::new(dec);
    let _ = std::fs::remove_dir_all(tmp);
    std::fs::create_dir_all(tmp).map_err(|e| format!("建立資料夾失敗：{e}"))?;
    let mut n = 0;
    let res = (|| -> Result<(), String> {
        for entry in archive.entries().map_err(|e| format!("讀壓縮檔失敗：{e}"))? {
            let mut entry = entry.map_err(|e| format!("讀壓縮檔失敗：{e}"))?;
            let path = entry.path().map_err(|e| format!("讀壓縮檔失敗：{e}"))?;
            let name = path.to_string_lossy().replace('\\', "/");
            let Some(rest) = name.strip_prefix(PREFIX) else { continue };
            if rest.is_empty() || rest.contains('/') || rest.contains("..") || rest.contains(':') {
                continue;
            }
            let lower = rest.to_ascii_lowercase();
            let wanted = lower == "whisper-cli" || (lower.starts_with("lib") && lower.contains(".so"));
            if !wanted {
                continue;
            }
            if entry.size() > 64 * 1024 * 1024 {
                return Err("壓縮檔裡有異常大的檔案，已中止。".into());
            }
            if entry.header().entry_type().is_symlink() {
                let target = entry.link_name().ok().flatten().map(|t| t.to_string_lossy().into_owned()).unwrap_or_default();
                if !target.starts_with("lib") || target.contains('/') {
                    return Err("壓縮檔裡的捷徑指到別的地方，已中止。".into());
                }
                std::os::unix::fs::symlink(&target, tmp.join(rest)).map_err(|e| format!("寫檔失敗：{e}"))?;
            } else {
                use std::os::unix::fs::OpenOptionsExt;
                let mut out = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o755).open(tmp.join(rest)).map_err(|e| format!("寫檔失敗：{e}"))?;
                std::io::copy(&mut entry, &mut out).map_err(|e| format!("解壓縮失敗：{e}"))?;
            }
            n += 1;
        }
        if !usable(tmp) {
            return Err("壓縮檔裡找不到辨識引擎。".into());
        }
        Ok(())
    })();
    if let Err(e) = res {
        let _ = std::fs::remove_dir_all(tmp);
        return Err(e);
    }
    let _ = std::fs::remove_dir_all(dest);
    std::fs::rename(tmp, dest).map_err(|e| {
        let _ = std::fs::remove_dir_all(tmp);
        format!("安裝引擎失敗：{e}")
    })?;
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nowin::NoWindow;

    #[test]
    fn half_unpacked_engine_from_before_is_not_usable() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("whisper-cli"), b"x").unwrap();
        std::fs::write(d.path().join("libwhisper.so"), b"").unwrap();
        assert!(!usable(d.path()));
        std::fs::write(d.path().join("libwhisper.so.1"), b"x").unwrap();
        assert!(usable(d.path()));
    }

    fn make_tar(path: &Path, files: &[(&str, &[u8])], links: &[(&str, &str)]) {
        let mut t = tar::Builder::new(flate2::write::GzEncoder::new(std::fs::File::create(path).unwrap(), flate2::Compression::fast()));
        for (name, body) in files {
            let mut h = tar::Header::new_gnu();
            h.set_size(body.len() as u64);
            h.set_mode(0o644);
            t.append_data(&mut h, format!("whisper-bin-ubuntu-x64/{name}"), *body).unwrap();
        }
        for (name, to) in links {
            let mut h = tar::Header::new_gnu();
            h.set_entry_type(tar::EntryType::Symlink);
            h.set_size(0);
            t.append_link(&mut h, format!("whisper-bin-ubuntu-x64/{name}"), to).unwrap();
        }
        t.into_inner().unwrap().finish().unwrap();
    }

    #[test]
    fn linux_engine_is_unpacked_ready_to_run() {
        let d = tempfile::tempdir().unwrap();
        let (tp, dest) = (d.path().join("e.tgz"), d.path().join("engine"));
        let lib = b"real library";
        make_tar(
            &tp,
            &[("whisper-cli", b"#!/bin/sh\ncat \"$(dirname \"$0\")/libwhisper.so.1\" \"$(dirname \"$0\")/libggml.so\""), ("libwhisper.so.1.9.5", lib), ("libggml.so.0.26.0", lib), ("whisper-server", b"x"), ("sub/libx.so", b"x")],
            &[("libwhisper.so.1", "libwhisper.so.1.9.5"), ("libwhisper.so", "libwhisper.so.1"), ("libggml.so", "libggml.so.0"), ("libggml.so.0", "libggml.so.0.26.0")],
        );
        assert_eq!(extract_engine(&tp, &d.path().join("half"), &dest).unwrap(), 7);
        let out = std::process::Command::new(dest.join("whisper-cli")).no_window().output().unwrap();
        assert_eq!((out.status.success(), out.stdout.as_slice()), (true, &b"real libraryreal library"[..]));
        assert!(!dest.join("whisper-server").exists() && !dest.join("sub").exists());
    }

    #[test]
    fn linux_engine_links_that_point_elsewhere_are_refused() {
        let d = tempfile::tempdir().unwrap();
        let (tp, dest) = (d.path().join("e.tgz"), d.path().join("engine"));
        for to in ["/etc/passwd", "lib/../../x", "../x", "whisper-server"] {
            make_tar(&tp, &[("whisper-cli", b"x"), ("libwhisper.so.1", b"x")], &[("libggml.so", to)]);
            assert!(extract_engine(&tp, &d.path().join("half"), &dest).is_err(), "{to}");
            assert!(!dest.exists() && !d.path().join("engine.tmp").exists(), "{to}");
        }
    }

    #[test]
    fn linux_engine_skips_entries_outside_the_folder() {
        let d = tempfile::tempdir().unwrap();
        let (tp, dest) = (d.path().join("e.tgz"), d.path().join("engine"));
        make_tar(&tp, &[("whisper-cli", b"x"), ("libwhisper.so.1", b"x"), ("libsub/x.so", b"x"), ("lib..so", b"x"), ("libc:x.so", b"x")], &[]);
        assert_eq!(extract_engine(&tp, &d.path().join("half"), &dest).unwrap(), 2);
        let mut got: Vec<String> = std::fs::read_dir(&dest).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        got.sort();
        assert_eq!(got, ["libwhisper.so.1", "whisper-cli"]);
    }

    #[test]
    fn linux_engine_with_a_huge_file_is_refused() {
        let d = tempfile::tempdir().unwrap();
        let (tp, dest) = (d.path().join("e.tgz"), d.path().join("engine"));
        let mut t = tar::Builder::new(flate2::write::GzEncoder::new(std::fs::File::create(&tp).unwrap(), flate2::Compression::fast()));
        let mut h = tar::Header::new_gnu();
        h.set_path("whisper-bin-ubuntu-x64/libbig.so").unwrap();
        h.set_size(64 * 1024 * 1024 + 1);
        h.set_cksum();
        t.append(&h, &b"x"[..]).unwrap();
        t.into_inner().unwrap().finish().unwrap();
        assert!(extract_engine(&tp, &d.path().join("half"), &dest).unwrap_err().contains("異常大"));
        assert!(!dest.exists() && !d.path().join("half").exists());
    }

    #[test]
    fn linux_engine_without_the_program_keeps_the_one_already_there() {
        let d = tempfile::tempdir().unwrap();
        let (tp, dest) = (d.path().join("e.tgz"), d.path().join("engine"));
        std::fs::create_dir_all(&dest).unwrap();
        std::fs::write(dest.join("whisper-cli"), b"old").unwrap();
        make_tar(&tp, &[("libwhisper.so.1", b"x")], &[]);
        assert!(extract_engine(&tp, &d.path().join("half"), &dest).unwrap_err().contains("找不到辨識引擎"));
        assert_eq!(std::fs::read(dest.join("whisper-cli")).unwrap(), b"old");
        assert!(!d.path().join("half").exists());
    }
}
