//! Cloud updates, the same scheme as Hivogram (src-tauri/src/update.rs): releases are published
//! in the public repo chvdbhcx-del/maxpatcher by its workflow `hivomax.yml` with the tag
//! `hivomax-vX.Y.Z-build.N`, an NSIS installer and `SHA256SUMS-hivomax.txt` signed with minisign
//! (secret UPDATE_SIGNING_KEY there, public key below; the signature's trusted comment names the
//! tag). Since 0.2.0 the same page also has the Android APK with its own checksums, which this app
//! never reads. The app checks the release list 20 s after start and every hour, shows a button on
//! the rail, and on a click downloads the signed checksums, checks the signature, downloads the
//! installer, checks its SHA-256 in memory, writes it to a fresh temp folder, starts it in passive
//! mode (/P, /R = start the app again, /UPDATE = over the old one) and quits. The page never
//! sees a URL: everything comes from the release found here.

use std::io::Read;

use serde::{Deserialize, Serialize};

const RELEASES: &str = "https://api.github.com/repos/chvdbhcx-del/maxpatcher/releases?per_page=100";
const RELEASE_PREFIX: &str = "https://github.com/chvdbhcx-del/maxpatcher/releases/download/";
const TAG_PREFIX: &str = "hivomax-v";
const SUMS_NAME: &str = "SHA256SUMS-hivomax.txt";
const MAX_INSTALLER: u64 = 200 * 1024 * 1024;
const MAX_SMALL: u64 = 2 * 1024 * 1024;

/// The update signing key of Hivo Max (minisign, key id D6022E365AB58E35). The secret half is the
/// maxpatcher secret UPDATE_SIGNING_KEY (.github/scripts/minisign.mjs signs with it).
const UPDATE_PUBLIC_KEY: &str = "RWQ1jrVaNi4C1t+8CrboABU47ay/EUXl8w2LYFiTLyGnofg1QKRDlF9Y";

#[derive(Clone, Debug, Serialize)]
pub struct Update {
    pub tag: String,
    pub version: String,
    pub build: u64,
    #[serde(skip)]
    installer_url: String,
    #[serde(skip)]
    installer_name: String,
    #[serde(skip)]
    sums_url: String,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
}

pub fn current_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// This build's number: `HIVOMAX_BUILD` at compile time (the CI run), 0 for a build made by hand.
pub fn current_build() -> u64 {
    option_env!("HIVOMAX_BUILD")
        .and_then(|s| s.parse().ok())
        .unwrap_or(0)
}

fn parse_version(v: &str) -> Option<(u64, u64, u64)> {
    let mut it = v.split('.').map(|p| p.parse::<u64>().ok());
    let triple = (it.next()??, it.next()??, it.next()??);
    it.next().is_none().then_some(triple)
}

fn parse_tag(tag: &str) -> Option<((u64, u64, u64), u64)> {
    let (version, build) = tag.strip_prefix(TAG_PREFIX)?.split_once("-build.")?;
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(build) || !version.split('.').all(digits) {
        return None;
    }
    Some((parse_version(version)?, build.parse().ok()?))
}

/// Newer version, or the same version with a newer build (a hand-made build 0 only takes a newer version).
fn is_newer(tag: &str, current: &str, build: u64) -> bool {
    let (Some((tv, tb)), Some(cur)) = (parse_tag(tag), parse_version(current)) else {
        return false;
    };
    if tv != cur {
        return tv > cur;
    }
    build > 0 && tb > build
}

fn plain(s: &str) -> bool {
    !s.is_empty()
        && !s.contains("..")
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

fn pick(releases: Vec<Release>, current: &str, build: u64) -> Option<Update> {
    type Key = ((u64, u64, u64), u64);
    let mut best: Option<(Key, Update)> = None;
    for r in releases {
        if r.draft || r.prerelease || !plain(&r.tag_name) || !is_newer(&r.tag_name, current, build)
        {
            continue;
        }
        let key = parse_tag(&r.tag_name)?;
        let base = format!("{RELEASE_PREFIX}{}/", r.tag_name);
        let installer = r.assets.iter().find(|a| {
            a.name.ends_with("-setup.exe")
                && plain(&a.name)
                && a.browser_download_url == format!("{base}{}", a.name)
        });
        let sums = r.assets.iter().find(|a| {
            a.name == SUMS_NAME && a.browser_download_url == format!("{base}{SUMS_NAME}")
        });
        let (Some(installer), Some(sums)) = (installer, sums) else {
            continue;
        };
        if best.as_ref().is_some_and(|(k, _)| *k >= key) {
            continue;
        }
        let ((a, b, c), n) = key;
        best = Some((
            key,
            Update {
                tag: r.tag_name.clone(),
                version: format!("{a}.{b}.{c}"),
                build: n,
                installer_url: installer.browser_download_url.clone(),
                installer_name: installer.name.clone(),
                sums_url: sums.browser_download_url.clone(),
            },
        ));
    }
    best.map(|(_, u)| u)
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(20))
        .timeout_read(std::time::Duration::from_secs(60))
        .user_agent("HivoMax-updater")
        .build()
}

/// Bytes of the installer so far and in all (`total` 0: the server did not say).
#[derive(Clone, Copy, serde::Serialize)]
pub struct Progress {
    pub done: u64,
    pub total: u64,
}

/// Reads `from` to its end (at most `max` bytes) and calls `progress` at the start, at the end and about once per percent.
fn read_all(
    from: impl Read,
    max: u64,
    total: u64,
    progress: &dyn Fn(Progress),
) -> std::io::Result<Vec<u8>> {
    let step = (total / 100).max(256 * 1024);
    let mut from = from.take(max);
    let mut body = Vec::new();
    let mut told = 0;
    progress(Progress { done: 0, total });
    while (&mut from).take(64 * 1024).read_to_end(&mut body)? > 0 {
        let done = body.len() as u64;
        if done - told >= step {
            told = done;
            progress(Progress { done, total });
        }
    }
    let done = body.len() as u64;
    if done != told {
        progress(Progress { done, total });
    }
    Ok(body)
}

fn get(url: &str, max: u64) -> Result<Vec<u8>, String> {
    get_with(url, max, &|_| {})
}

fn get_with(url: &str, max: u64, progress: &dyn Fn(Progress)) -> Result<Vec<u8>, String> {
    let res = agent().get(url).call().map_err(|e| e.to_string())?;
    let total = res
        .header("Content-Length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    read_all(res.into_reader(), max, total, progress).map_err(|e| e.to_string())
}

/// The newest release newer than this app, if any.
pub fn check() -> Result<Option<Update>, String> {
    let body = get(RELEASES, 8 * 1024 * 1024)?;
    let releases: Vec<Release> = serde_json::from_slice(&body).map_err(|e| e.to_string())?;
    Ok(pick(releases, current_version(), current_build()))
}

fn expected_sum(sums: &str, name: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let (hex, file) = line.trim().split_once(char::is_whitespace)?;
        let file = file.trim_start().trim_start_matches('*');
        (file == name && hex.len() == 64 && hex.chars().all(|c| c.is_ascii_hexdigit()))
            .then(|| hex.to_ascii_lowercase())
    })
}

fn check_signature(sums: &[u8], sig: &str, tag: &str) -> Result<(), String> {
    let key =
        minisign_verify::PublicKey::from_base64(UPDATE_PUBLIC_KEY).map_err(|e| e.to_string())?;
    let sig = minisign_verify::Signature::decode(sig).map_err(|_| "подпись повреждена")?;
    key.verify(sums, &sig, false)
        .map_err(|_| "контрольные суммы не совпадают с подписью")?;
    let field = format!("tag:{tag}");
    if !sig.trusted_comment().split(['\t', ' ']).any(|f| f == field) {
        return Err("подпись от другого выпуска".into());
    }
    Ok(())
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Downloads and checks the installer, returns the path of the checked file.
pub fn download(
    update: &Update,
    progress: &dyn Fn(Progress),
) -> Result<std::path::PathBuf, String> {
    use std::io::Write;
    let sums = get(&update.sums_url, MAX_SMALL)?;
    let sig = get(&format!("{}.minisig", update.sums_url), MAX_SMALL)
        .map_err(|_| "выпуск не подписан".to_string())?;
    check_signature(&sums, &String::from_utf8_lossy(&sig), &update.tag)?;
    let expected = expected_sum(&String::from_utf8_lossy(&sums), &update.installer_name)
        .ok_or("установщика нет в списке контрольных сумм")?;
    let installer = get_with(&update.installer_url, MAX_INSTALLER, progress)?;
    if sha256_hex(&installer) != expected {
        return Err("скачанный установщик повреждён".into());
    }
    let tmp = std::env::temp_dir();
    if let Ok(entries) = std::fs::read_dir(&tmp) {
        for e in entries.flatten() {
            if e.file_name()
                .to_string_lossy()
                .starts_with("HivoMax-update-")
            {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
    let mut rnd = [0u8; 16];
    getrandom::getrandom(&mut rnd).map_err(|e| e.to_string())?;
    let suffix: String = rnd.iter().map(|b| format!("{b:02x}")).collect();
    let dir = tmp.join(format!("HivoMax-update-{suffix}"));
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&update.installer_name);
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    f.write_all(&installer).map_err(|e| e.to_string())?;
    f.sync_all().map_err(|e| e.to_string())?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rel(tag: &str, pre: bool) -> Release {
        let base = format!("{RELEASE_PREFIX}{tag}/");
        Release {
            tag_name: tag.into(),
            draft: false,
            prerelease: pre,
            assets: vec![
                Asset {
                    name: "HivoMax-0.2.0-windows-x64-setup.exe".into(),
                    browser_download_url: format!("{base}HivoMax-0.2.0-windows-x64-setup.exe"),
                },
                Asset {
                    name: SUMS_NAME.into(),
                    browser_download_url: format!("{base}{SUMS_NAME}"),
                },
            ],
        }
    }

    #[test]
    fn download_reports_its_progress() {
        let bytes = vec![7u8; 1_000_000];
        let seen = std::cell::RefCell::new(Vec::new());
        let got = read_all(&bytes[..], u64::MAX, 1_000_000, &|p| {
            seen.borrow_mut().push(p.done)
        })
        .unwrap();
        assert!(got == bytes);
        let seen = seen.into_inner();
        assert_eq!((seen[0], seen[seen.len() - 1]), (0, 1_000_000));
        assert!(seen.len() > 3 && seen.windows(2).all(|w| w[0] < w[1]));
    }

    #[test]
    fn tags() {
        assert!(is_newer("hivomax-v0.2.0-build.3", "0.1.0", 9));
        assert!(is_newer("hivomax-v0.1.0-build.10", "0.1.0", 9));
        assert!(!is_newer("hivomax-v0.1.0-build.9", "0.1.0", 9));
        assert!(!is_newer("hivomax-v0.1.0-build.10", "0.1.0", 0));
        assert!(!is_newer("lite-v9.0.0-build.1", "0.1.0", 1));
        assert!(!is_newer("hivogram-v9.0.0-build.1", "0.1.0", 1));
    }

    #[test]
    fn picks_newest_stable() {
        let u = pick(
            vec![
                rel("hivomax-v0.1.0-build.5", false),
                rel("hivomax-v0.3.0-build.7", true),
                rel("hivomax-v0.2.0-build.6", false),
            ],
            "0.1.0",
            4,
        )
        .unwrap();
        assert_eq!(u.tag, "hivomax-v0.2.0-build.6");
        assert_eq!(u.build, 6);
    }

    #[test]
    fn foreign_urls_refused() {
        let mut r = rel("hivomax-v0.2.0-build.6", false);
        r.assets[0].browser_download_url = "https://evil.example/x-setup.exe".into();
        assert!(pick(vec![r], "0.1.0", 1).is_none());
    }

    #[test]
    fn sums() {
        let s = format!("{}  HivoMax-setup.exe\n", "a".repeat(64));
        assert_eq!(expected_sum(&s, "HivoMax-setup.exe"), Some("a".repeat(64)));
        assert_eq!(expected_sum(&s, "other.exe"), None);
    }

    /// Signed by .github/scripts/minisign.mjs with the real Hivo Max key.
    const SIGNED_SUMS: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  HivoMax-9.9.9-windows-x64-setup.exe\n";
    const SIGNED_SIG: &str = "untrusted comment: signature from Hivo Max update key D6022E365AB58E35\nRUQ1jrVaNi4C1hgBy9UwK6E1SDf12IQ1D+7NWRV5e4e/K61wHnf2pmlFOYf7rcfpRC78bM+KI5irLXtEW6qna5k2CduSEw/a6gU=\ntrusted comment: timestamp:1796311816\tfile:SHA256SUMS-hivomax.txt\ttag:hivomax-v9.9.9-build.1\nnW9kdUHa8ljVxgcHrORydsJlUibZFKfMhtuz3nG0scZmeZdHbqa5NN9jlAAeMbsE1jVss8hk5ENqfkUR9lEiBQ==\n";

    #[test]
    fn real_signature() {
        assert!(
            check_signature(SIGNED_SUMS.as_bytes(), SIGNED_SIG, "hivomax-v9.9.9-build.1").is_ok()
        );
        // another release's tag
        assert!(
            check_signature(SIGNED_SUMS.as_bytes(), SIGNED_SIG, "hivomax-v9.9.9-build.2").is_err()
        );
        // tampered list
        let bad = SIGNED_SUMS.replace('a', "b");
        assert!(check_signature(bad.as_bytes(), SIGNED_SIG, "hivomax-v9.9.9-build.1").is_err());
    }
}
