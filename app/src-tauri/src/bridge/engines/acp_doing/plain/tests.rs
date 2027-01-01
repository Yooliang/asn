use super::*;

fn short(line: &str) -> String {
    command(line, 160)
}

#[test]
fn 指令_9256_看得出在跑什麼() {
    for (line, want) in [
        ("python 檢查金額.py", "python 檢查金額.py"),
        ("cargo test --locked", "cargo test --locked"),
        ("npm run build", "npm run build"),
        ("cd /home/me/案子 && /usr/bin/python3 -u ./tools/a.py 2>&1", "python3 -u a.py"),
        ("python a.py > out.csv 2>/dev/null", "python a.py out.csv"),
        ("cd C:\\Users\\me\\案子 && node \"C:\\Users\\me\\我的 檔案\\b.mjs\"", "node b.mjs"),
        ("bash -lc \"python -m pytest -q tests/test_a.py | tail\"", "python -m pytest -q test_a.py | tail"),
        ("git add -A && git commit -m '改運費' && git push && ls", "git add -A && git commit -m … && git push && …"),
        ("rm -rf /home/me/案子/out", "rm -rf …"),
        ("powershell.exe -Command \"Get-Content a.txt; dir\"", "Get-Content a.txt; dir"),
    ] {
        assert_eq!(short(line), want, "{line}");
    }
    assert_eq!(command_words(&["cargo", "test"], 160), "cargo test");
    assert_eq!(command_words(&["bash", "-lc", "python 檢查金額.py"], 160), "python 檢查金額.py");
    assert_eq!(command(&"a.py ".repeat(200), 20).chars().count(), 21);
}

#[test]
fn 指令_9256_密碼金鑰代碼與完整路徑_哪種寫法都不出現() {
    const S: &str = "hunter2";
    for line in [
        "mysql --password hunter2 -h db", "mysql -phunter2 db", "mysql -p hunter2", "sshpass -p hunter2 ssh a", "curl -u admin:hunter2 http://x", "curl -uadmin:hunter2 x",
        "curl --user=admin:hunter2 x.test", "curl https://admin:hunter2@x.test/a", "curl https://x.test/reset/hunter2", "curl 'https://x.test/a?code=hunter2'", "curl -d '{\"password\": \"hunter2\"}' x.test",
        "curl -d password=hunter2 x.test", "curl -H 'X-Api: hunter2' x.test", "PGPASSWORD=hunter2 psql", "env TOKEN=hunter2 node a.mjs", "export TOKEN=hunter2", "set TOKEN hunter2", "$env:TOKEN='hunter2'; node a.mjs",
        "echo hunter2 | sudo -S ls", "printf 'hunter2' | passwd", "cat <<EOF\nhunter2\nEOF", "read x\nhunter2", "passphrase: correct horse hunter2", "gh auth login --with-token hunter2", "npm config set //r/:_authToken hunter2",
        "openssl enc -k hunter2", "net use z: \\\\h\\s /user:me hunter2", "smbclient -U me%hunter2", "zip -P hunter2 a.zip b.txt", "redis-cli -a hunter2 get", "x --code hunter2", "bash -c 'mysql -p hunter2'",
        "bash -c \"bash -c 'mysql -p hunter2'\"", "cmd /c mysql --password hunter2", "$(echo hunter2)", "`echo hunter2`", "node -e 'login(\"hunter2\")'", "hunter2", "a && hunter2", "mysql -p hunter2.txt", "x --token hunter2.json",
        "ls /home/me/hunter2", "type C:\\Users\\hunter2\\a.txt", "git clone https://x.test/hunter2/b.git", "docker login -u me -p hunter2", "kubectl create secret generic a --from-literal=p=hunter2",
    ] {
        assert!(!short(line).contains(S), "{line} → {}", short(line));
    }
    for line in ["輸入 WDJB-MJHT", "gh auth login WDJB-MJHT", "x --pin 1234", "enter 4821"] {
        let said = short(line);
        assert!(!["WDJB", "1234", "4821"].iter().any(|s| said.contains(s)), "{line} → {said}");
    }
    for line in ["cat /home/me/案子/a.md", "cat C:\\Users\\me\\a.md", "cat \"/home/me/我的/a.md\""] {
        assert_eq!(short(line), "cat a.md");
    }
}

#[test]
fn 查的字與網址_9256_留得住意思_藏得住代碼() {
    for (said, want) in [
        ("12 月 運費 價目", "12 月 運費 價目"), ("fn send_mail", "fn send_mail"), ("我的密碼是 correct horse", ""), ("password reset hunter2", ""), ("Your code 4821", "Your code …"),
        ("WDJB-MJHT 怎麼用", "… 怎麼用"), ("看 https://me:pw@x.test/a/b?t=1#c 的說明", "看 x.test 的說明"), ("me@example.com 是誰", "… 是誰"), ("/home/me/案子/a.md", ""), ("a1B2c3D4e5", ""),
    ] {
        assert_eq!(query(said, 160), want, "{said}");
    }
    for (url, want) in [("https://me:pw@example.com/a/b?code=1#t", "example.com"), ("example.com/a?x=1", "example.com"), ("http://localhost:3000/a", "localhost:3000"), ("data:text/html,hi there", "…"), ("", "…")] {
        assert_eq!(site(url), want, "{url}");
    }
}

#[test]
fn 指令_9256_換行跳脫註解與接在旗標後面的值_都不出現() {
    const S: &str = "hunter";
    for line in [
        "mysql --password --hunter", "x --token -hunter=1", "mysql --password hunt\\ hunter.md", "curl -d \"{\\\"password\\\":\\\"x; hunter y\\\"}\" x.test", "echo 'a'\\''; hunter y'",
        "ls # x; hunter y", "curl https://x.test/?a=1&hunter", "curl https://x.test/?a=1;hunter", "PASS=a|hunter ls", "cargo login hunter", "docker login hunter", "npm token hunter",
        "git commit -m \"fix hunter.md\"", "echo \"my password is hunter.md\"", "curl -d hunter.txt x.test", "python -c \"x hunter.py\"", "gh pr create -b hunter.md", "x --pw hunter.md", "x --recovery-code hunter.md",
    ] {
        assert!(!short(line).contains(S), "{line} → {}", short(line));
    }
    for (line, want) in [("npm run build", "npm run build"), ("gh pr view 12", "gh pr view …"), ("tar -xf a.tar.gz", "tar -xf a.tar.gz"), ("git status; ls", "git status; ls"), ("A=1 cargo test && ls", "cargo test && ls")] {
        assert_eq!(short(line), want, "{line}");
    }
}

#[test]
fn 查的字與網址_9256_更多私密字樣與長代碼() {
    for said in ["pass word hunter", "device code hunter", "my pw is hunter", "通行碼 hunter", "恢复码 hunter", "seed phrase hunter", "cvv 123", "hunterHunterHunterHunterH"] {
        assert_eq!(query(said, 160), "", "{said}");
    }
    for (url, want) in [("hunter", "…"), ("https://me:123/4@x.test/a", "…"), ("https://jane.doe:12345/6@x.test", "…"), ("https://a1b2c3d4e5f6g7.hooks.x.test/a", "….hooks.x.test")] {
        assert_eq!(site(url), want, "{url}");
    }
}

#[test]
fn 檔名_9256_只收像檔名的() {
    for (path, want) in [("/w/報價單.xlsx", "報價單.xlsx"), ("C:\\案子\\", "案子"), ("/w/src2", "src2"), ("https://x.test/hunter", ""), ("a\nhunter", ""), ("/run/a1B2c3D4e5F6g7", "")] {
        assert_eq!(name(path, 60), want, "{path}");
    }
}

#[test]
fn 指令_9256_只顯示清單上認得的字() {
    const S: &str = "hunter";
    for line in [
        "hunter", "Hunter --all", "x --hunter", "ls --hunter", "ls -hunter=1", "npm hunter", "npm run hunter", "make hunter", "python -m hunter", "mysql --password correct horse hunter.md", "vault token hunter.md", "ls password hunter.md", "node login hunter",
    ] {
        assert!(!short(line).to_lowercase().contains(S), "{line} → {}", short(line));
    }
    for (line, want) in [("npm run build -- --watch", "npm run build … --watch"), ("不認得的程式 a.md", ""), ("git log --oneline -5", "git log --oneline …"), ("Get-ChildItem -Path C:\\a -Recurse", "Get-ChildItem -Path … -Recurse")] {
        assert_eq!(short(line), want, "{line}");
    }
    let known = &looks().known;
    assert!(known.programs.len() > 100 && known.words.iter().all(|w| !w.contains(' ')));
}

#[test]
fn 指令_9256_選項只留認得的_帶不帶等號都一樣() {
    for line in ["x -hunter=1", "x -phunter=1", "x -passwordhunter=x", "docker login -hunter=1", "docker login -hunter", "mysql -phunter", "docker login --hunter=1", "docker login --passwordhunter=1", "mysql -phunter=1 a", "ls -hunter=1"] {
        assert!(!short(line).contains("hunter"), "{line} → {}", short(line));
    }
    assert!(!short("mysql -pq a").contains("-pq"));
    assert_eq!(short("cargo test --package=asn -v"), "cargo test --package … -v");
    for url in ["https://me:p#ss@x.test/a", "https://jane.doe:12#ss@x.test/a", "file:///home/me/a.md", "https://x.test/hook/T000/B000/XXXX"] {
        assert!(["…", "x.test"].contains(&site(url).as_str()), "{url} → {}", site(url));
    }
}
