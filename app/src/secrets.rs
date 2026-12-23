//! secrets.json: the Discord client secret and tokens. Never sent to the browser, and encrypted on disk
//! with the Windows data protection API (DPAPI): only this Windows user, on this PC, can read them back.

use crate::config::write_json_atomic;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Marks a file whose "data" is DPAPI-encrypted. Files without it are from before encryption.
const FORMAT: &str = "dpapi-1";

/// What the file on disk turned out to be.
enum Stored {
    Missing,
    /// Encrypted, but not for this user or PC (or damaged).
    Unreadable,
    Plain(Map<String, Value>),
    Encrypted(Map<String, Value>),
}

/// Runs CryptProtectData (or CryptUnprotectData) for the current Windows user, without any dialog.
fn dpapi(input: &[u8], protect: bool) -> std::io::Result<Vec<u8>> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData};
    let len = u32::try_from(input.len()).map_err(std::io::Error::other)?;
    let source = CRYPT_INTEGER_BLOB { cbData: len, pbData: input.as_ptr().cast_mut() };
    let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    let null = std::ptr::null();
    // SAFETY: source points at input for the whole call; on success out holds cbData bytes that we copy and free.
    unsafe {
        let ok = if protect {
            CryptProtectData(&source, null, null.cast(), null.cast(), null.cast(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        } else {
            CryptUnprotectData(&source, std::ptr::null_mut(), null.cast(), null.cast(), null.cast(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error());
        }
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        std::ptr::write_bytes(out.pbData, 0, out.cbData as usize);
        LocalFree(out.pbData.cast());
        Ok(bytes)
    }
}

pub struct SecretStore {
    file: PathBuf,
    lock: Mutex<()>,
}

impl SecretStore {
    pub fn new(dir: &Path) -> Self {
        SecretStore { file: dir.join("secrets.json"), lock: Mutex::new(()) }
    }

    pub fn read(&self) -> Map<String, Value> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        self.read_unlocked()
    }

    fn load(&self) -> Stored {
        let raw = match std::fs::read_to_string(&self.file) {
            Ok(raw) => raw,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Stored::Missing,
            Err(_) => return Stored::Unreadable,
        };
        let Ok(Value::Object(file)) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else { return Stored::Unreadable };
        if file.get("format").is_none() {
            return Stored::Plain(file);
        }
        let opened = (file.get("format") == Some(&json!(FORMAT)))
            .then(|| file.get("data").and_then(Value::as_str))
            .flatten()
            .and_then(|d| BASE64.decode(d).ok())
            .and_then(|d| dpapi(&d, false).ok())
            .and_then(|d| serde_json::from_slice::<Value>(&d).ok());
        match opened {
            Some(Value::Object(m)) => Stored::Encrypted(m),
            _ => Stored::Unreadable,
        }
    }

    fn read_unlocked(&self) -> Map<String, Value> {
        match self.load() {
            Stored::Encrypted(m) => m,
            // Written before encryption existed: use it, and encrypt it right away.
            Stored::Plain(m) => {
                if let Err(e) = self.store(&m) {
                    crate::log::line(format!("could not encrypt secrets.json: {e}"));
                }
                m
            }
            Stored::Missing | Stored::Unreadable => Map::new(),
        }
    }

    fn store(&self, data: &Map<String, Value>) -> std::io::Result<()> {
        // Keep what this user can't read (another PC's copy?) instead of overwriting it silently.
        if matches!(self.load(), Stored::Unreadable) && self.file.exists() {
            std::fs::rename(&self.file, self.file.with_file_name("secrets.unreadable.json"))?;
        }
        let plain = serde_json::to_vec(data).map_err(std::io::Error::other)?;
        write_json_atomic(&self.file, &json!({ "format": FORMAT, "data": BASE64.encode(dpapi(&plain, true)?) }))
    }

    pub fn write(&self, data: &Map<String, Value>) -> std::io::Result<()> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        self.store(data)
    }

    /// Read, change and write under one lock.
    pub fn update(&self, f: impl FnOnce(&mut Map<String, Value>)) -> std::io::Result<Map<String, Value>> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut data = self.read_unlocked();
        f(&mut data);
        self.store(&data)?;
        Ok(data)
    }

    /// Public view: never returns the secret or the tokens themselves.
    pub fn status(&self) -> Value {
        let s = self.read();
        let has_secret = s.get("clientSecret").is_some_and(truthy);
        let has_token = s.get("token").and_then(|t| t.get("accessToken")).is_some_and(truthy);
        json!({ "hasClientSecret": has_secret, "hasToken": has_token })
    }
}

/// JavaScript truthiness for JSON values.
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// A string field that is set and non-empty.
pub fn str_field<'a>(m: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    m.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn secrets_are_encrypted_on_disk_and_read_back() {
        let dir = tempfile::tempdir().unwrap();
        let store = SecretStore::new(dir.path());
        let data = map(json!({ "clientSecret": "TOPSECRET", "token": { "accessToken": "TOKEN123" } }));
        store.write(&data).unwrap();
        let raw = std::fs::read_to_string(dir.path().join("secrets.json")).unwrap();
        assert!(!raw.contains("TOPSECRET") && !raw.contains("TOKEN123") && !raw.contains("clientSecret"), "{raw}");
        assert_eq!(SecretStore::new(dir.path()).read(), data);
        assert_eq!(store.status(), json!({ "hasClientSecret": true, "hasToken": true }));
    }

    #[test]
    fn a_file_from_before_encryption_is_encrypted_on_the_first_read() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("secrets.json");
        std::fs::write(&file, r#"{ "clientSecret": "OLDSECRET" }"#).unwrap();
        let store = SecretStore::new(dir.path());
        assert_eq!(store.read()["clientSecret"], "OLDSECRET");
        assert!(!std::fs::read_to_string(&file).unwrap().contains("OLDSECRET"));
        assert_eq!(store.read()["clientSecret"], "OLDSECRET");
        let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, ["secrets.json"], "no clear-text leftovers");
    }

    #[test]
    fn a_file_this_user_cannot_read_counts_as_empty_and_is_kept_aside() {
        let dir = tempfile::tempdir().unwrap();
        let foreign = json!({ "format": FORMAT, "data": BASE64.encode(b"someone else's") }).to_string();
        std::fs::write(dir.path().join("secrets.json"), &foreign).unwrap();
        let store = SecretStore::new(dir.path());
        assert_eq!(store.status(), json!({ "hasClientSecret": false, "hasToken": false }));
        store.update(|s| drop(s.insert("clientSecret".into(), json!("NEW")))).unwrap();
        assert_eq!(store.read()["clientSecret"], "NEW");
        assert_eq!(std::fs::read_to_string(dir.path().join("secrets.unreadable.json")).unwrap(), foreign);
    }
}
