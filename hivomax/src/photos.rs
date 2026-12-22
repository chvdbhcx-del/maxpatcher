//! Фото обычными файлами: takes the pictures that src/photos.js hands over and writes them into
//! `Downloads\Hivo Max` (one photo) or `Downloads\Hivo Max\<чат дата>` («Выгрузить фото» of a chat).
//!
//! The page sends `hivomax:photo:{json}` through `chrome.webview.postMessage`: `start` (name, folder,
//! size), base64 `piece`s, `end`; the answer goes back through `__hvPhotos.done(id, ok)`. Only jpg, png
//! and gif bytes are written, the extension follows the bytes, names are cleaned and nothing is
//! overwritten, so a page can neither choose a path nor save a program or a web page this way.
//! `finish` opens the folder of an export that has just written files.

use base64::Engine;
use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// The biggest picture taken, and how many may be on their way at once.
const MAX_BYTES: usize = 64 * 1024 * 1024;
const MAX_PENDING: usize = 8;

#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
enum Msg {
    Start {
        id: String,
        name: String,
        #[serde(default)]
        dir: String,
        size: usize,
    },
    Piece {
        id: String,
        data: String,
    },
    End {
        id: String,
    },
    Finish {
        dir: String,
    },
}

struct Pending {
    name: String,
    dir: String,
    size: usize,
    bytes: Vec<u8>,
}

/// Pictures on their way, by account and the page's id.
#[derive(Default)]
pub struct Photos {
    pending: HashMap<(String, String), Pending>,
}

/// What the app does after a message.
#[derive(Debug, PartialEq)]
pub enum Step {
    Nothing,
    /// all bytes are here (`None`: broken or too big): write the file, then answer the page
    Write(String, Option<File>),
    /// the export is over: open its folder
    Open(String),
}

#[derive(Debug, PartialEq)]
pub struct File {
    pub name: String,
    pub dir: String,
    pub bytes: Vec<u8>,
}

/// The ids go back into a script: only what photos.js makes.
fn good_id(id: &str) -> bool {
    (1..=16).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

impl Photos {
    pub fn on_message(&mut self, account: &str, json: &str) -> Step {
        let Ok(msg) = serde_json::from_str::<Msg>(json) else {
            return Step::Nothing;
        };
        match msg {
            Msg::Start {
                id,
                name,
                dir,
                size,
            } => {
                if !good_id(&id) {
                    return Step::Nothing;
                }
                if size == 0 || size > MAX_BYTES {
                    return Step::Write(id, None);
                }
                // a page that was reloaded half-way leaves its pieces behind
                // (only this account's: another one may be exporting right now)
                if self.pending.keys().filter(|(a, _)| a == account).count() >= MAX_PENDING {
                    self.pending.retain(|(a, _), _| a != account);
                }
                self.pending.insert(
                    (account.into(), id),
                    Pending {
                        name,
                        dir,
                        size,
                        bytes: Vec::new(),
                    },
                );
                Step::Nothing
            }
            Msg::Piece { id, data } => {
                let key = (account.to_string(), id);
                let Some(p) = self.pending.get_mut(&key) else {
                    return Step::Nothing;
                };
                match base64::engine::general_purpose::STANDARD.decode(data) {
                    Ok(b) if p.bytes.len() + b.len() <= p.size => {
                        p.bytes.extend(b);
                        Step::Nothing
                    }
                    _ => {
                        self.pending.remove(&key);
                        Step::Write(key.1, None)
                    }
                }
            }
            Msg::End { id } => match self.pending.remove(&(account.to_string(), id.clone())) {
                Some(p) => {
                    let whole = p.bytes.len() == p.size;
                    Step::Write(
                        id,
                        whole.then_some(File {
                            name: p.name,
                            dir: p.dir,
                            bytes: p.bytes,
                        }),
                    )
                }
                None => Step::Nothing,
            },
            Msg::Finish { dir } => Step::Open(dir),
        }
    }
}

/// The extension the bytes ask for; `None`: not a picture (an error page, a program).
pub fn extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("jpg")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(b"GIF8") {
        Some("gif")
    } else {
        None
    }
}

/// The export's folder inside `base`: one plain folder name, or `base` itself without one.
pub fn folder(base: &Path, dir: &str) -> PathBuf {
    if dir.trim().is_empty() {
        base.to_path_buf()
    } else {
        base.join(crate::guard::safe_file_name(dir))
    }
}

/// Writes the picture, never over an existing file; returns its path.
pub fn write(base: &Path, file: &File) -> Option<PathBuf> {
    use std::io::Write;
    let ext = extension(&file.bytes)?;
    let dir = folder(base, &file.dir);
    std::fs::create_dir_all(&dir).ok()?;
    let name = crate::guard::safe_file_name(&file.name);
    let stem = Path::new(&name).file_stem()?.to_string_lossy().into_owned();
    for i in 0..1000 {
        let path = dir.join(match i {
            0 => format!("{stem}.{ext}"),
            _ => format!("{stem} ({i}).{ext}"),
        });
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut f) => {
                if f.write_all(&file.bytes).is_ok() {
                    return Some(path);
                }
                drop(f);
                let _ = std::fs::remove_file(&path);
                return None;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return None,
        }
    }
    None
}

/// A photo of Max that is about to be saved in a format other programs do not open («Сохранить
/// изображение как…» gives webp) or as a web page: photos.js saves it as jpg instead.
pub fn wants_normal(url: &url::Url, file_name: &str) -> bool {
    let photo = url.scheme() == "https"
        && url
            .host_str()
            .is_some_and(|h| h == "i.oneme.ru" || h.ends_with(".oneme.ru"))
        && url.query_pairs().any(|(k, _)| k == "r");
    let ext = Path::new(file_name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    photo && matches!(ext.as_str(), "webp" | "avif" | "htm" | "html" | "")
}

#[cfg(test)]
mod tests {
    use super::*;

    const JPG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];

    fn send(p: &mut Photos, bytes: &[u8], size: usize) -> Step {
        let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
        let start =
            format!(r#"{{"t":"start","id":"a1","name":"001.jpg","dir":"Чат","size":{size}}}"#);
        assert_eq!(p.on_message("acc", &start), Step::Nothing);
        for c in bytes.chunks(3) {
            let m = format!(r#"{{"t":"piece","id":"a1","data":"{}"}}"#, b64(c));
            let s = p.on_message("acc", &m);
            if s != Step::Nothing {
                return s;
            }
        }
        p.on_message("acc", r#"{"t":"end","id":"a1"}"#)
    }

    #[test]
    fn pieces() {
        let mut p = Photos::default();
        let Step::Write(id, Some(f)) = send(&mut p, JPG, JPG.len()) else {
            panic!("no file");
        };
        assert_eq!(
            (id.as_str(), f.bytes.as_slice(), f.dir.as_str()),
            ("a1", JPG, "Чат")
        );
        // fewer or more bytes than promised: no file
        assert_eq!(send(&mut p, JPG, 100), Step::Write("a1".into(), None));
        assert_eq!(send(&mut p, JPG, 4), Step::Write("a1".into(), None));
        assert!(p.pending.is_empty());
        let huge = r#"{"t":"start","id":"b","name":"x","size":999999999}"#;
        assert_eq!(p.on_message("acc", huge), Step::Write("b".into(), None));
        // an id that is not ours never reaches a script
        let bad = r#"{"t":"start","id":"');x('","name":"x","size":0}"#;
        assert_eq!(p.on_message("acc", bad), Step::Nothing);
        assert_eq!(p.on_message("acc", "nonsense"), Step::Nothing);
    }

    #[test]
    fn files() {
        let base = std::env::temp_dir().join(format!("hivomax-photos-{}", std::process::id()));
        let file = |name: &str, dir: &str, bytes: &[u8]| File {
            name: name.into(),
            dir: dir.into(),
            bytes: bytes.into(),
        };
        let a = write(&base, &file("001.jpg", "Чат: опт", JPG)).unwrap();
        assert_eq!(a, base.join("Чат_ опт").join("001.jpg"));
        // nothing is overwritten
        let b = write(&base, &file("001.jpg", "Чат: опт", JPG)).unwrap();
        assert_eq!(b, base.join("Чат_ опт").join("001 (1).jpg"));
        // the bytes decide, not the name; no way out of the folder
        let c = write(&base, &file("..\\..\\run.exe", "../..", JPG)).unwrap();
        assert!(c.starts_with(&base) && c.extension().unwrap() == "jpg");
        assert_eq!(c.parent().unwrap().parent().unwrap(), base);
        // an error page is not a photo
        assert!(write(&base, &file("002.jpg", "", b"<html>404</html>")).is_none());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn save_as() {
        let u = |s: &str| url::Url::parse(s).unwrap();
        let photo = u("https://i.oneme.ru/i?r=abc&fn=w_720");
        assert!(wants_normal(&photo, "i.webp"));
        assert!(wants_normal(&photo, "i.htm"));
        assert!(!wants_normal(&photo, "i.jpg"));
        assert!(!wants_normal(
            &u("https://st.max.ru/emojis/1_96.webp"),
            "1.webp"
        ));
        assert!(!wants_normal(&u("blob:https://web.max.ru/1-2"), "1.webp"));
    }
}
