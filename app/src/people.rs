// What Discord last called the people on your list, and their picture then: so a profile is still recognisable
// when that person is not in the call. Only people you added yourself are remembered, only on this PC.
use crate::config::write_json_atomic;
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// "Last seen" is not worth a write on every voice change.
const SEEN_EVERY_MS: i64 = 10 * 60 * 1000;

pub struct People {
    file: PathBuf,
    map: Mutex<Map<String, Value>>,
}

impl People {
    pub fn load(dir: &Path) -> Self {
        let file = dir.join("people.json");
        let map = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        People { file, map: Mutex::new(map) }
    }

    pub fn view(&self) -> Value {
        Value::Object(self.map.lock().unwrap_or_else(|e| e.into_inner()).clone())
    }

    /// Takes note of who is in the call, and forgets whoever left the list. True when something changed.
    pub fn note(&self, config: &Value, voice: &Value, now: i64) -> bool {
        let mut map = self.map.lock().unwrap_or_else(|e| e.into_inner());
        let ids: std::collections::HashSet<&str> = config["users"].as_array().into_iter().flatten().filter_map(|u| u["id"].as_str()).collect();
        let before = map.len();
        map.retain(|id, _| ids.contains(id.as_str()));
        let mut changed = map.len() != before;
        for m in voice["members"].as_array().into_iter().flatten() {
            let Some(id) = m["id"].as_str().filter(|id| ids.contains(id)) else { continue };
            let old = map.get(id);
            let same = old.is_some_and(|o| o["name"] == m["name"] && o["avatarUrl"] == m["avatarUrl"]);
            if same && old.and_then(|o| o["seenAt"].as_i64()).is_some_and(|at| now - at < SEEN_EVERY_MS) {
                continue;
            }
            map.insert(id.to_string(), json!({ "name": m["name"], "avatarUrl": m["avatarUrl"], "seenAt": now }));
            changed = true;
        }
        if changed {
            if let Err(e) = write_json_atomic(&self.file, &Value::Object(map.clone())) {
                crate::log::line(format!("people.json: {e}"));
            }
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_only_people_on_the_list_and_forgets_removed_ones() {
        let dir = tempfile::tempdir().unwrap();
        let config = json!({ "users": [{ "id": "1" }, { "id": "2" }] });
        let voice = |name: &str| json!({ "members": [{ "id": "1", "name": name, "avatarUrl": "a.png" }, { "id": "9", "name": "stranger", "avatarUrl": "" }] });
        let p = People::load(dir.path());
        assert!(!p.note(&config, &json!({ "members": [] }), 5));
        assert!(!dir.path().join("people.json").exists(), "nothing to remember, nothing written");
        assert!(p.note(&config, &voice("Ana"), 10));
        assert!(!p.note(&config, &voice("Ana"), 20), "nothing new");
        assert!(p.note(&config, &voice("Ana B"), 30), "a new name");
        assert!(p.note(&config, &voice("Ana B"), 30 + SEEN_EVERY_MS), "seen again later");

        let again = People::load(dir.path());
        assert_eq!(again.view(), json!({ "1": { "name": "Ana B", "avatarUrl": "a.png", "seenAt": 30 + SEEN_EVERY_MS } }));
        assert!(again.note(&json!({ "users": [{ "id": "2" }] }), &Value::Null, 99));
        assert_eq!(People::load(dir.path()).view(), json!({}));
        std::fs::write(dir.path().join("people.json"), "nope").unwrap();
        assert_eq!(People::load(dir.path()).view(), json!({}));
    }
}
