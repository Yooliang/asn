pub fn nt_crash(code: i32) -> bool {
    let c = code as u32;
    ((0xC000_0000..=0xCFFF_FFFF).contains(&c) && c != 0xC000_013A) || c == 0x4001_0004
}

const SIGNAL_CRASHES: [(i32, &str); 6] = [
    (132, "遇到不合法的指令"),
    (134, "程式自己中止了"),
    (135, "記憶體存取錯誤"),
    (136, "運算錯誤"),
    (137, "被強制結束，常見原因是記憶體不足"),
    (139, "記憶體存取違規"),
];

pub fn signal_crash(code: i32) -> bool {
    SIGNAL_CRASHES.iter().any(|(c, _)| *c == code)
}

pub fn crash_code_text(code: i32) -> String {
    match SIGNAL_CRASHES.iter().find(|(c, _)| *c == code) {
        Some((c, why)) => format!("{c}（{why}）"),
        None => format!("0x{:08X}", code as u32),
    }
}

pub fn is_crash(code: i32) -> bool {
    nt_crash(code) || (!cfg!(windows) && signal_crash(code))
}
