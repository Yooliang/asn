use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

pub const GOOD_CODE: &str = "GOOD#CODE-9f3a";
pub const URL: &str = "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key%20user%3Aprofile%20user%3Ainference&code_challenge=abcDEF123_-abcDEF123_-abcDEF123_-abcDEF1234&code_challenge_method=S256&state=stateSTATEstate123_-stateSTATEstate123_-xy";

const SCRIPT: &str = r##"#!/bin/sh
here=$(dirname "$0")
mode=$(cat "$here/mode" 2>/dev/null)
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  echo "$HOME|$CLAUDE_CONFIG_DIR" >> "$here/status_env.log"
  n=$(cat "$here/status_n" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$here/status_n"
  need=$(cat "$here/status_after" 2>/dev/null || echo 1)
  if [ -f "$here/authorized" ] && [ "$n" -ge "$need" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi
  echo '{"loggedIn":false}'; exit 1
fi
echo "$@" >> "$here/spawns.log"
env > "$here/login_env"
tr '\0' ' ' < /proc/$$/cmdline > "$here/login_cmdline"
case "$mode" in
  nourl) echo "Opening browser to sign in…"; printf 'Paste code here if prompted > '; sleep 31340.5; exit 0 ;;
  longurl) printf 'Opening browser to sign in…\nIf the browser didn'"'"'t open, visit:\n%s\nPaste code here if prompted > ' "$(cat "$here/long_url")" ;;
  *) printf 'Opening browser to sign in…\nIf the browser didn'"'"'t open, visit:\n%s\nPaste code here if prompted > ' "$(cat "$here/url")" ;;
esac
IFS= read -r code
printf '%s' "$code" > "$here/got_code"
tr '\0' ' ' < /proc/$$/cmdline > "$here/after_cmdline"
cat /proc/$$/environ | tr '\0' '\n' > "$here/after_environ"
for f in /proc/[0-9]*/cmdline; do tr '\0' ' ' < "$f" 2>/dev/null; echo; done > "$here/all_cmdlines"
if [ "$mode" = "offline" ]; then echo "Couldn't log in: getaddrinfo ENOTFOUND platform.claude.com" >&2; exit 1; fi
if [ "$code" = "GOOD#CODE-9f3a" ]; then
  touch "$here/authorized"
  if [ "$mode" = "wronghome" ]; then mkdir -p "$here/elsewhere"; echo '{"oauthAccount":{"emailAddress":"a@example.com"}}' > "$here/elsewhere/.claude.json"
  else
    email=$(cat "$here/email" 2>/dev/null || echo a@example.com)
    mkdir -p "$HOME/.claude"
    printf '{"claudeAiOauth":{"accessToken":"FAKE-ACCESS-%s","refreshToken":"FAKE-REFRESH-%s"}}' "$email" "$email" > "$HOME/.claude/.credentials.json"
    printf '{"oauthAccount":{"accountUuid":"u-%s","emailAddress":"%s"}}' "$email" "$email" > "$HOME/.claude.json"
  fi
  exit 0
fi
echo "Login failed: Request failed with status code 400" >&2
exit 1
"##;

pub struct Fake {
    pub dir: PathBuf,
    pub exe: PathBuf,
    pub home: PathBuf,
}

pub fn install(root: &Path) -> Fake {
    let dir = root.join("bin");
    let home = root.join("partner-home");
    for d in [&dir, &home] {
        std::fs::create_dir_all(d).unwrap();
        std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o755)).unwrap();
    let exe = dir.join("claude");
    std::fs::write(&exe, SCRIPT).unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(dir.join("url"), URL).unwrap();
    Fake { dir, exe, home }
}

impl Fake {
    pub fn set(&self, file: &str, text: &str) {
        std::fs::write(self.dir.join(file), text).unwrap();
    }

    pub fn read(&self, file: &str) -> String {
        std::fs::read_to_string(self.dir.join(file)).unwrap_or_default()
    }

    pub fn spawns(&self) -> usize {
        self.read("spawns.log").lines().count()
    }
}
