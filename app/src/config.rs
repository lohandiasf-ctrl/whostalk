//! Config schema, defaults, validation and atomic JSON persistence for the editor.

use serde::Serialize;
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

pub const LIMIT_USERS: usize = 50;
pub const LIMIT_PRESETS: usize = 20;
pub const LIMIT_PRESET_USERS: usize = 25;
pub const IMAGE_STATES: [&str; 4] = ["idle", "talking", "muted", "deafened"];
/// Talking animations (.anim-<id> in public/overlay/overlay.css).
const ANIMATIONS: &[&str] = &["bounce", "shake", "pulse", "breathe", "float", "glow", "none"];
/// OBS canvas the preset is designed for (editor preview and OBS size guidance; the overlay ignores it).
pub const CANVASES: &[&str] = &["1920x1080", "2560x1440", "1280x720", "1080x1920"];
/// Overlay themes (.theme-<id> in public/overlay/overlay.css). Additive only: old configs must stay valid.
pub const THEMES: &[&str] = &["compact", "pixel-cafe", "clean", "neon", "comic", "glass"];

#[derive(Clone, Copy)]
enum Kind {
    Enum(&'static [&'static str]),
    Int(i64, i64),
    Num(f64, f64),
    Bool,
    Color,
    OptColor,
    Str(usize, usize),
}

#[derive(Clone, Copy)]
enum Def {
    S(&'static str),
    I(i64),
    F(f64),
    B(bool),
}

impl Def {
    fn value(self) -> Value {
        match self {
            Def::S(s) => json!(s),
            Def::I(i) => json!(i),
            Def::F(f) => json!(f),
            Def::B(b) => json!(b),
        }
    }
}

type Field = (&'static str, Kind, Def);

const LAYOUT: &[Field] = &[
    ("direction", Kind::Enum(&["row", "column", "grid"]), Def::S("row")),
    ("columns", Kind::Int(1, 12), Def::I(4)),
    ("alignX", Kind::Enum(&["left", "center", "right"]), Def::S("left")),
    ("alignY", Kind::Enum(&["top", "center", "bottom"]), Def::S("top")),
    (
        "anchor",
        Kind::Enum(&["none", "top-left", "top-right", "bottom-left", "bottom-right"]),
        Def::S("none"),
    ),
    ("offsetX", Kind::Int(-4000, 4000), Def::I(0)),
    ("offsetY", Kind::Int(-4000, 4000), Def::I(0)),
    ("gap", Kind::Int(0, 400), Def::I(24)),
    ("padding", Kind::Int(0, 400), Def::I(24)),
    ("size", Kind::Int(32, 1024), Def::I(160)),
    // "canvas": the source covers the whole OBS canvas. "box": sized for `room` people, moved in OBS.
    ("placement", Kind::Enum(&["canvas", "box"]), Def::S("canvas")),
    ("room", Kind::Int(1, 25), Def::I(4)),
    // "right"/"left" put the name beside the image, in a column nameWidth wide.
    ("namePosition", Kind::Enum(&["below", "right", "left"]), Def::S("below")),
    ("nameGap", Kind::Int(0, 200), Def::I(12)),
    ("nameWidth", Kind::Int(40, 800), Def::I(200)),
    // Makes everything (images, names and the space between them) bigger or smaller at once.
    ("scale", Kind::Num(0.25, 4.0), Def::I(1)),
];

const STYLE: &[Field] = &[
    ("shape", Kind::Enum(&["square", "rounded", "circle"]), Def::S("square")),
    ("frame", Kind::Bool, Def::B(true)),
    ("showNames", Kind::Bool, Def::B(true)),
    ("showRoles", Kind::Bool, Def::B(true)),
    ("nameSize", Kind::Int(10, 96), Def::I(22)),
    ("talkAnimation", Kind::Enum(ANIMATIONS), Def::S("bounce")),
    ("talkGlow", Kind::Bool, Def::B(true)),
    ("talkColor", Kind::Color, Def::S("#6fc2b0")),
    ("idleDim", Kind::Num(0.0, 1.0), Def::F(0.65)),
    ("muteDim", Kind::Num(0.0, 1.0), Def::F(0.45)),
    // Discord only says "started" and "stopped": these two smooth that out (see talkingState in model.js).
    ("releaseMs", Kind::Int(0, 3000), Def::I(300)),
    ("minActiveMs", Kind::Int(0, 2000), Def::I(0)),
    ("hideWhenSilent", Kind::Bool, Def::B(false)),
    ("hideMuted", Kind::Bool, Def::B(false)),
    ("hideWhenAlone", Kind::Bool, Def::B(false)),
    ("showMuteIcon", Kind::Bool, Def::B(true)),
    ("offlineText", Kind::Str(0, 24), Def::S("OFFLINE")),
    // Theme colours: "" = the theme's own colour.
    ("frameColor", Kind::OptColor, Def::S("")),
    ("boxColor", Kind::OptColor, Def::S("")),
    ("nameColor", Kind::OptColor, Def::S("")),
    ("nameBg", Kind::OptColor, Def::S("")),
    ("nameBorder", Kind::OptColor, Def::S("")),
    ("accentColor", Kind::OptColor, Def::S("")),
    ("nameStripe", Kind::Bool, Def::B(true)),
    // Light. The multipliers are relative to the theme: 1 = as the theme draws it.
    ("idleOpacity", Kind::Num(0.1, 1.0), Def::I(1)),
    ("idleSat", Kind::Num(0.0, 2.0), Def::I(1)),
    ("activeBright", Kind::Num(0.5, 2.0), Def::I(1)),
    ("activeSat", Kind::Num(0.0, 3.0), Def::I(1)),
    ("glowSize", Kind::Num(0.0, 3.0), Def::I(1)),
    ("glowColor", Kind::OptColor, Def::S("")),
    ("ringScale", Kind::Num(0.0, 4.0), Def::I(1)),
    ("fadeMs", Kind::Int(0, 2000), Def::I(180)),
    // Motion.
    ("animStrength", Kind::Num(0.0, 3.0), Def::I(1)),
    ("animSpeed", Kind::Num(0.25, 3.0), Def::I(1)),
    ("joinAnimation", Kind::Enum(&["slide", "fade", "none"]), Def::S("slide")),
    ("gifOnlyTalking", Kind::Bool, Def::B(true)),
    // Text. nameFont: any font installed in Windows, "" = the theme's.
    ("nameFont", Kind::Str(0, 60), Def::S("")),
    ("nameWeight", Kind::Enum(&["theme", "300", "400", "600", "700", "900"]), Def::S("theme")),
    ("nameTalkColor", Kind::OptColor, Def::S("")),
];

/// What one person can have different from everyone else.
const LOOK: &[Field] = &[
    ("talkColor", Kind::OptColor, Def::S("")),
    ("animation", Kind::Enum(&["preset", "bounce", "shake", "pulse", "breathe", "float", "glow", "none"]), Def::S("preset")),
    ("fit", Kind::Enum(&["auto", "contain", "cover"]), Def::S("auto")),
    ("zoom", Kind::Num(0.25, 4.0), Def::I(1)),
    // Percent of the avatar size.
    ("moveX", Kind::Int(-100, 100), Def::I(0)),
    ("moveY", Kind::Int(-100, 100), Def::I(0)),
];

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ConfigError {
    pub path: String,
    pub message: String,
}

pub struct Validated {
    pub errors: Vec<ConfigError>,
    pub value: Option<Value>,
}

impl Validated {
    pub fn ok(&self) -> bool {
        self.errors.is_empty()
    }
}

// ---- small matchers (no regex engine) ----

pub fn is_user_id(s: &str) -> bool {
    (17..=20).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
}

fn is_preset_id(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 32
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

fn is_color(s: &str) -> bool {
    let b = s.as_bytes();
    (b.len() == 7 || b.len() == 9) && b[0] == b'#' && b[1..].iter().all(|c| c.is_ascii_hexdigit())
}

/// /^[a-z0-9][a-z0-9._-]{0,79}\.(png|gif|webp|jpe?g)$/i
pub fn is_image_name(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    ["png", "gif", "webp", "jpg", "jpeg"].iter().any(|ext| {
        let Some(stem) = lower.strip_suffix(ext).and_then(|r| r.strip_suffix('.')) else { return false };
        let b = stem.as_bytes();
        !b.is_empty()
            && b.len() <= 80
            && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
            && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'.' | b'_' | b'-'))
    })
}

/// JavaScript string length (UTF-16 code units), which is what the limits were written against.
fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn js_num(f: f64) -> String {
    if f.fract() == 0.0 { format!("{}", f as i64) } else { format!("{f}") }
}

/// `value ?? fallback`: a missing key or JSON null.
fn present(v: Option<&Value>) -> Option<&Value> {
    v.filter(|v| !v.is_null())
}

fn fill(schema: &[Field], input: Option<&Map<String, Value>>) -> Map<String, Value> {
    schema
        .iter()
        .map(|(key, _, def)| {
            let v = present(input.and_then(|i| i.get(*key))).cloned().unwrap_or_else(|| def.value());
            (key.to_string(), v)
        })
        .collect()
}

/// Checks one field; returns the normalized value (whole numbers stored as integers).
fn check_field(errors: &mut Vec<ConfigError>, path: &str, value: &Value, kind: Kind) -> Value {
    let mut fail = |message: String| errors.push(ConfigError { path: path.to_string(), message });
    match kind {
        Kind::Enum(options) => {
            if !value.as_str().is_some_and(|s| options.contains(&s)) {
                fail(format!("must be one of {}", options.join(", ")));
            }
        }
        Kind::Int(a, b) => match value.as_f64() {
            Some(f) if value.is_number() && f.fract() == 0.0 && f >= a as f64 && f <= b as f64 => return json!(f as i64),
            _ => fail(format!("must be an integer between {a} and {b}")),
        },
        Kind::Num(a, b) => match value.as_f64() {
            Some(f) if value.is_number() && f.is_finite() && f >= a && f <= b => {
                return if f.fract() == 0.0 { json!(f as i64) } else { json!(f) };
            }
            _ => fail(format!("must be a number between {} and {}", js_num(a), js_num(b))),
        },
        Kind::Bool => {
            if !value.is_boolean() {
                fail("must be true or false".into());
            }
        }
        Kind::Color => {
            if !value.as_str().is_some_and(is_color) {
                fail("must be a hex color like #6fc2b0".into());
            }
        }
        Kind::OptColor => {
            if !value.as_str().is_some_and(|s| s.is_empty() || is_color(s)) {
                fail("must be a hex color like #6fc2b0".into());
            }
        }
        Kind::Str(a, b) => {
            if !value.as_str().is_some_and(|s| (a..=b).contains(&js_len(s))) {
                fail(format!("must be text of {a}-{b} characters"));
            }
        }
    }
    value.clone()
}

fn check_group(errors: &mut Vec<ConfigError>, path: &str, input: Option<&Value>, schema: &[Field]) -> Value {
    let obj = match input {
        None => None,
        Some(Value::Object(o)) => Some(o),
        Some(_) => {
            errors.push(ConfigError { path: path.into(), message: "must be an object".into() });
            return Value::Object(fill(schema, None));
        }
    };
    let mut value = fill(schema, obj);
    for (key, kind, _) in schema {
        let v = check_field(errors, &format!("{path}.{key}"), &value[*key], *kind);
        value.insert(key.to_string(), v);
    }
    Value::Object(value)
}

fn check_text(errors: &mut Vec<ConfigError>, path: &str, value: Option<&Value>, max: usize, required: bool) -> Value {
    match value {
        None => {}
        Some(Value::String(s)) if s.is_empty() => {}
        Some(v) => {
            if !v.as_str().is_some_and(|s| js_len(s) <= max) {
                errors.push(ConfigError { path: path.into(), message: format!("must be text of at most {max} characters") });
            }
            return v.clone();
        }
    }
    if required {
        errors.push(ConfigError { path: path.into(), message: "is required".into() });
    }
    json!("")
}

fn check_user(errors: &mut Vec<ConfigError>, p: &str, u: &Value) -> Option<Value> {
    let Some(u) = u.as_object() else {
        errors.push(ConfigError { path: p.into(), message: "must be an object".into() });
        return None;
    };
    let id = u.get("id").cloned().unwrap_or(Value::Null);
    if !id.as_str().is_some_and(is_user_id) {
        errors.push(ConfigError { path: format!("{p}.id"), message: "must be a Discord user id (17-20 digits)".into() });
    }
    let raw_images = u.get("images");
    let images_obj = raw_images.and_then(Value::as_object);
    if raw_images.is_some() && images_obj.is_none() {
        errors.push(ConfigError { path: format!("{p}.images"), message: "must be an object".into() });
    }
    let mut images = Map::new();
    for state in IMAGE_STATES {
        let name = present(images_obj.and_then(|i| i.get(state))).cloned().unwrap_or(json!(""));
        if name != json!("") && !name.as_str().is_some_and(is_image_name) {
            errors.push(ConfigError { path: format!("{p}.images.{state}"), message: "must be an uploaded image file name".into() });
        }
        images.insert(state.into(), name);
    }
    let role_color = present(u.get("roleColor")).cloned().unwrap_or(json!(""));
    if role_color != json!("") && !role_color.as_str().is_some_and(is_color) {
        errors.push(ConfigError { path: format!("{p}.roleColor"), message: "must be a hex color like #6fc2b0".into() });
    }
    let display_name = check_text(errors, &format!("{p}.displayName"), u.get("displayName"), 40, false);
    let role = check_text(errors, &format!("{p}.role"), u.get("role"), 24, false);
    let flag = |errors: &mut Vec<ConfigError>, key: &str| {
        let v = present(u.get(key)).cloned().unwrap_or(json!(false));
        check_field(errors, &format!("{p}.{key}"), &v, Kind::Bool)
    };
    let hidden = flag(errors, "hidden"); // never drawn
    let locked = flag(errors, "locked"); // the editor asks to unlock before changing anything
    let look = check_group(errors, &format!("{p}.look"), present(u.get("look")), LOOK);
    Some(json!({
        "id": id, "displayName": display_name, "role": role, "roleColor": role_color, "images": images,
        "hidden": hidden, "locked": locked, "look": look,
    }))
}

fn check_preset(errors: &mut Vec<ConfigError>, p: &str, input: &Value, user_ids: &HashSet<String>) -> Option<Value> {
    let Some(input) = input.as_object() else {
        errors.push(ConfigError { path: p.into(), message: "must be an object".into() });
        return None;
    };
    let id = input.get("id").cloned().unwrap_or(Value::Null);
    if !id.as_str().is_some_and(is_preset_id) {
        errors.push(ConfigError { path: format!("{p}.id"), message: "must be lowercase letters, digits or dashes (max 32)".into() });
    }
    let or = |key: &str, def: Value| present(input.get(key)).cloned().unwrap_or(def);
    let name = check_text(errors, &format!("{p}.name"), input.get("name"), 40, true);
    let mode = or("mode", json!("reactive"));
    let theme = or("theme", json!("clean"));
    let canvas = or("canvas", json!(CANVASES[0]));
    let show_unlisted = or("showUnlisted", json!(true));
    let layout = check_group(errors, &format!("{p}.layout"), input.get("layout"), LAYOUT);
    let style = check_group(errors, &format!("{p}.style"), input.get("style"), STYLE);
    check_field(errors, &format!("{p}.mode"), &mode, Kind::Enum(&["reactive", "slots"]));
    check_field(errors, &format!("{p}.theme"), &theme, Kind::Enum(THEMES));
    check_field(errors, &format!("{p}.canvas"), &canvas, Kind::Enum(CANVASES));
    check_field(errors, &format!("{p}.showUnlisted"), &show_unlisted, Kind::Bool);
    // "users" go first, before everyone else in the call; "usersAfter" go after everyone else. One person can be
    // in only one of them, and the two together hold at most LIMIT_PRESET_USERS.
    let mut listed: Vec<Value> = Vec::new();
    let mut lists = [Vec::new(), Vec::new()];
    for (key, out) in ["users", "usersAfter"].into_iter().zip(lists.iter_mut()) {
        match present(input.get(key)) {
            None => {}
            Some(Value::Array(list)) if list.len() <= LIMIT_PRESET_USERS => {
                for (i, uid) in list.iter().enumerate() {
                    if !uid.as_str().is_some_and(|s| user_ids.contains(s)) {
                        errors.push(ConfigError { path: format!("{p}.{key}[{i}]"), message: "unknown user id".into() });
                    } else if listed.contains(uid) {
                        errors.push(ConfigError { path: format!("{p}.{key}[{i}]"), message: "listed twice".into() });
                    } else {
                        listed.push(uid.clone());
                        out.push(uid.clone());
                    }
                }
            }
            Some(_) => errors.push(ConfigError {
                path: format!("{p}.{key}"),
                message: format!("must be a list of at most {LIMIT_PRESET_USERS} user ids"),
            }),
        }
    }
    if listed.len() > LIMIT_PRESET_USERS {
        errors.push(ConfigError { path: format!("{p}.users"), message: format!("at most {LIMIT_PRESET_USERS} people per preset") });
    }
    let [users, users_after] = lists;
    Some(json!({
        "id": id, "name": name, "mode": mode, "theme": theme, "canvas": canvas, "users": users, "usersAfter": users_after,
        "showUnlisted": show_unlisted, "layout": layout, "style": style,
    }))
}

pub fn default_preset(id: &str, name: &str) -> Value {
    json!({
        "id": id, "name": name, "mode": "reactive", "theme": "clean", "canvas": CANVASES[0], "users": [], "usersAfter": [],
        "showUnlisted": true, "layout": Value::Object(fill(LAYOUT, None)), "style": Value::Object(fill(STYLE, None)),
    })
}

/// What a new installation starts with: a small Discord-like list, one person per row with the name beside
/// the avatar. Same values as the "lista" template in public/editor/logic.js (a test compares them).
pub fn compact_preset(id: &str, name: &str) -> Value {
    let mut p = default_preset(id, name);
    p["theme"] = json!("compact");
    for (group, values) in [
        ("layout", json!({ "direction": "column", "alignX": "left", "alignY": "top", "size": 44, "gap": 12, "padding": 24, "namePosition": "right" })),
        ("style", json!({ "shape": "circle", "frame": false, "showRoles": false, "nameSize": 18, "talkAnimation": "pulse", "talkColor": "#a970ff" })),
    ] {
        for (k, v) in values.as_object().into_iter().flatten() {
            p[group][k.as_str()] = v.clone();
        }
    }
    p
}

pub fn default_config() -> Value {
    json!({ "version": 1, "discord": { "clientId": "" }, "users": [], "presets": [compact_preset("main", "Principal")] })
}

/// Validate and normalize a config. Never panics.
pub fn validate_config(input: &Value) -> Validated {
    let fail = |message: &str| Validated { errors: vec![ConfigError { path: String::new(), message: message.into() }], value: None };
    let Some(obj) = input.as_object() else { return fail("config must be an object") };
    let (Some(in_users), Some(in_presets)) = (obj.get("users").and_then(Value::as_array), obj.get("presets").and_then(Value::as_array))
    else {
        return fail("config needs users and presets lists");
    };
    let mut errors = Vec::new();
    if in_users.len() > LIMIT_USERS {
        errors.push(ConfigError { path: "users".into(), message: format!("at most {LIMIT_USERS} users") });
    }
    if in_presets.is_empty() || in_presets.len() > LIMIT_PRESETS {
        errors.push(ConfigError { path: "presets".into(), message: format!("between 1 and {LIMIT_PRESETS} presets") });
    }
    let client_id = present(obj.get("discord").and_then(Value::as_object).and_then(|d| d.get("clientId"))).cloned().unwrap_or(json!(""));
    if client_id != json!("") && !client_id.as_str().is_some_and(is_user_id) {
        errors.push(ConfigError { path: "discord.clientId".into(), message: "must be a Discord application id (17-20 digits)".into() });
    }

    let mut seen_users = HashSet::new();
    let mut users = Vec::new();
    for (i, u) in in_users.iter().enumerate() {
        let user = check_user(&mut errors, &format!("users[{i}]"), u);
        if let Some(id) = user.as_ref().and_then(|u| u["id"].as_str()).filter(|id| is_user_id(id)) {
            if !seen_users.insert(id.to_string()) {
                errors.push(ConfigError { path: format!("users[{i}].id"), message: "duplicate user id".into() });
            }
        }
        users.push(user.unwrap_or(Value::Null));
    }

    let mut seen_presets = HashSet::new();
    let mut presets = Vec::new();
    for (i, pr) in in_presets.iter().enumerate() {
        let preset = check_preset(&mut errors, &format!("presets[{i}]"), pr, &seen_users);
        if let Some(id) = preset.as_ref().and_then(|p| p["id"].as_str()) {
            if !seen_presets.insert(id.to_string()) {
                errors.push(ConfigError { path: format!("presets[{i}].id"), message: "duplicate preset id".into() });
            }
        }
        presets.push(preset.unwrap_or(Value::Null));
    }

    let value = errors.is_empty().then(|| json!({ "version": 1, "discord": { "clientId": client_id }, "users": users, "presets": presets }));
    Validated { errors, value }
}

/// Writes `value` as pretty JSON through a temporary file, so a crash never leaves half a file.
/// Makes a damaged, hand-edited or older config usable, losing as little as possible: a wrong value goes back
/// to its default, and only an entry that still makes no sense is left out. Returns what was changed, or None
/// when the input isn't one of our configs at all.
pub fn repair_config(input: &Value) -> Option<(Value, Vec<String>)> {
    let mut v = input.clone();
    let obj = v.as_object_mut()?;
    if !obj.get("users").is_some_and(Value::is_array) && !obj.get("presets").is_some_and(Value::is_array) {
        return None;
    }
    let mut fixed = Vec::new();
    for (key, limit) in [("users", LIMIT_USERS), ("presets", LIMIT_PRESETS)] {
        match obj.get_mut(key).and_then(Value::as_array_mut) {
            Some(list) if list.len() > limit => list.truncate(limit),
            Some(_) => continue,
            None => {
                obj.insert(key.into(), json!([]));
            }
        }
        fixed.push(key.to_string());
    }
    // A preset can't do without a name and a free id, which have no default: give it some instead of losing it.
    // The good ids already there are taken first: OBS points at them.
    let mut ids: HashSet<String> = v["presets"].as_array().into_iter().flatten().filter_map(|p| p["id"].as_str()).filter(|s| is_preset_id(s)).map(str::to_string).collect();
    let mut kept = HashSet::new();
    for (i, p) in v["presets"].as_array_mut().into_iter().flatten().enumerate() {
        let Some(p) = p.as_object_mut() else { continue };
        let name = p.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        let mut good = name.clone();
        while js_len(&good) > 40 {
            good.pop();
        }
        if good.trim().is_empty() {
            good = format!("Preset {}", i + 1);
        }
        if good != name {
            p.insert("name".into(), json!(good));
            fixed.push(format!("presets[{i}].name"));
        }
        let id = p.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        if is_preset_id(&id) && kept.insert(id.clone()) {
            continue;
        }
        let slug: String = id.to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).take(28).collect();
        let base = if is_preset_id(&id) { id.clone() } else { Some(slug.trim_matches('-').to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| format!("preset-{}", i + 1)) };
        let short: String = base.chars().take(28).collect();
        let free = std::iter::once(base).chain((2..).map(|n| format!("{short}-{n}"))).find(|c| !ids.contains(c)).unwrap_or_default();
        p.insert("id".into(), json!(free));
        fixed.push(format!("presets[{i}].id"));
        ids.insert(free);
    }
    let mut tried = HashSet::new();
    // Every round removes something, so this ends well before the limit.
    for _ in 0..20_000 {
        if v["presets"].as_array().is_some_and(Vec::is_empty) {
            v["presets"] = default_config()["presets"].clone();
        }
        let r = validate_config(&v);
        if let Some(value) = r.value {
            return Some((value, fixed));
        }
        // Last one first, so what's removed never shifts the entries still to be looked at.
        let path = &r.errors.last()?.path;
        let mut keys = path_keys(path);
        if !tried.insert(path.clone()) {
            // Still wrong with its default: leave out the whole entry of the list.
            let n = keys.iter().rposition(|k| k.parse::<usize>().is_ok())?;
            keys.truncate(n + 1);
        }
        let (last, parents) = keys.split_last()?;
        let mut at = &mut v;
        for k in parents {
            at = match at {
                Value::Array(a) => a.get_mut(k.parse::<usize>().ok()?)?,
                other => other.get_mut(k.as_str())?,
            };
        }
        match at {
            Value::Array(a) => {
                let i = last.parse::<usize>().ok().filter(|i| *i < a.len())?;
                a.remove(i);
                tried.clear();
            }
            Value::Object(o) => {
                o.remove(last.as_str());
            }
            _ => return None,
        }
        if !fixed.contains(path) {
            fixed.push(path.clone());
        }
    }
    None
}

/// "users[3].look.zoom" -> ["users", "3", "look", "zoom"]
fn path_keys(path: &str) -> Vec<String> {
    path.split(['.', '[', ']']).filter(|k| !k.is_empty()).map(String::from).collect()
}

pub fn write_json_atomic(file: &Path, value: &Value) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    let mut text = serde_json::to_string_pretty(value).map_err(std::io::Error::other)?;
    text.push('\n');
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, file)
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

#[derive(Debug)]
pub enum SaveError {
    Invalid(Vec<ConfigError>),
    Io(std::io::Error),
}

impl std::fmt::Display for SaveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SaveError::Invalid(errors) => {
                let list: Vec<String> = errors.iter().map(|e| format!("{} {}", e.path, e.message)).collect();
                write!(f, "invalid config: {}", list.join("; "))
            }
            SaveError::Io(e) => write!(f, "{e}"),
        }
    }
}

/// Loads and saves config.json. Invalid input never reaches disk.
/// Automatic copies kept: one per save that changed something.
const KEEP_BACKUPS: usize = 30;

/// When an automatic copy was made, from its name; None for any other name.
fn backup_time(name: &str) -> Option<i64> {
    let digits = name.strip_prefix("config-")?.strip_suffix(".json")?;
    digits.bytes().all(|b| b.is_ascii_digit()).then(|| digits.parse().ok())?
}

pub struct ConfigStore {
    dir: PathBuf,
    file: PathBuf,
    current: Value,
}

impl ConfigStore {
    pub fn load(dir: &Path) -> std::io::Result<Self> {
        std::fs::create_dir_all(dir)?;
        let mut store = ConfigStore { dir: dir.to_path_buf(), file: dir.join("config.json"), current: Value::Null };
        let (raw, clean) = match std::fs::read(&store.file) {
            Ok(bytes) => match String::from_utf8(bytes) {
                Ok(raw) => (raw, true),
                // Saved by some other program as ANSI (one byte per letter), or damaged: go through the repair below.
                // Only the stray bytes are read as ANSI; the rest of the file may well be fine.
                Err(e) => (e.as_bytes().utf8_chunks().flat_map(|c| c.valid().chars().chain(c.invalid().iter().map(|b| *b as char))).collect(), false),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                store.save(default_config()).map_err(|e| std::io::Error::other(e.to_string()))?;
                return Ok(store);
            }
            Err(e) => return Err(e),
        };
        let parsed: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).unwrap_or(Value::Null);
        let result = validate_config(&parsed);
        match result.value {
            Some(v) if clean => store.current = v,
            _ => {
                // Keep the user's file for manual recovery instead of overwriting it silently.
                std::fs::rename(&store.file, store.dir.join(format!("config.broken-{}.json", now_ms())))?;
                // What can be saved of it, else the last good copy, else a fresh start.
                let next = match repair_config(&parsed) {
                    Some((v, fixed)) => {
                        crate::log::line(format!("config.json had problems, fixed: {}", fixed.join(", ")));
                        v
                    }
                    None => {
                        let copy = store.backups().iter().find_map(|b| store.backup(b["name"].as_str()?));
                        crate::log::line(format!("config.json was unreadable, using {}", if copy.is_some() { "the last backup" } else { "the defaults" }));
                        copy.unwrap_or_else(default_config)
                    }
                };
                store.save(next).map_err(|e| std::io::Error::other(e.to_string()))?;
            }
        }
        Ok(store)
    }

    /// Automatic copies, newest first: [{ name, at, users, presets }].
    pub fn backups(&self) -> Vec<Value> {
        let mut names: Vec<(i64, String)> = std::fs::read_dir(self.dir.join("backups"))
            .into_iter()
            .flatten()
            .filter_map(|e| Some(e.ok()?.file_name().to_string_lossy().into_owned()))
            .filter_map(|n| Some((backup_time(&n)?, n)))
            .collect();
        names.sort_by(|a, b| b.cmp(a));
        names
            .into_iter()
            .filter_map(|(at, name)| {
                let v = self.backup(&name)?;
                let count = |k: &str| v[k].as_array().map_or(0, Vec::len);
                Some(json!({ "name": name, "at": at, "users": count("users"), "presets": count("presets") }))
            })
            .collect()
    }

    /// The settings in one automatic copy.
    pub fn backup(&self, name: &str) -> Option<Value> {
        backup_time(name)?; // also keeps the name from reaching outside the folder
        let raw = std::fs::read_to_string(self.dir.join("backups").join(name)).ok()?;
        repair_config(&serde_json::from_str(&raw).ok()?).map(|(v, _)| v)
    }

    /// Copies the settings about to be replaced. A failure here never stops a save.
    fn keep_copy(&self) {
        let dir = self.dir.join("backups");
        let mut at = now_ms();
        while dir.join(format!("config-{at}.json")).exists() {
            at += 1;
        }
        if let Err(e) = write_json_atomic(&dir.join(format!("config-{at}.json")), &self.current) {
            return crate::log::line(format!("backup failed: {e}"));
        }
        let mut old: Vec<(i64, PathBuf)> =
            std::fs::read_dir(&dir).into_iter().flatten().filter_map(|e| e.ok()).filter_map(|e| Some((backup_time(&e.file_name().to_string_lossy())?, e.path()))).collect();
        old.sort();
        for (_, p) in old.iter().rev().skip(KEEP_BACKUPS) {
            let _ = std::fs::remove_file(p);
        }
    }

    pub fn current(&self) -> &Value {
        &self.current
    }

    pub fn save(&mut self, input: Value) -> Result<Value, SaveError> {
        let result = validate_config(&input);
        let Some(value) = result.value else { return Err(SaveError::Invalid(result.errors)) };
        if !self.current.is_null() && self.current != value {
            self.keep_copy();
        }
        write_json_atomic(&self.file, &value).map_err(SaveError::Io)?;
        self.current = value.clone();
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const USER: &str = "123456789012345678";

    fn paths(v: &Validated) -> Vec<&str> {
        v.errors.iter().map(|e| e.path.as_str()).collect()
    }

    #[test]
    fn default_config_is_valid_and_fills_preset_defaults() {
        let r = validate_config(&default_config());
        assert!(r.ok(), "{:?}", r.errors);
        let v = r.value.unwrap();
        assert_eq!(v["presets"][0]["theme"], "compact");
        assert_eq!(v["presets"][0]["layout"]["direction"], "column");
        assert_eq!(v["presets"][0]["layout"]["namePosition"], "right");
        assert_eq!(v["presets"][0]["layout"]["size"], 44);
        assert_eq!(v["presets"][0]["style"]["releaseMs"], 300);
        assert_eq!(v["presets"][0]["layout"]["placement"], "canvas");
        assert_eq!(v["presets"][0]["style"]["idleDim"], 0.65);
        assert_eq!(v["presets"][0]["canvas"], "1920x1080");
        assert_eq!(v["presets"][0]["style"]["nameStripe"], true);
    }

    #[test]
    fn partial_preset_gets_defaults_and_image_slots_are_optional() {
        let r = validate_config(&json!({
            "users": [{ "id": USER }],
            "presets": [{ "id": "p", "name": "P", "layout": { "size": 200 }, "users": [USER] }],
        }));
        assert!(r.ok(), "{:?}", r.errors);
        let v = r.value.unwrap();
        assert_eq!(v["presets"][0]["layout"]["size"], 200);
        assert_eq!(v["presets"][0]["layout"]["gap"], 24);
        assert_eq!(v["presets"][0]["layout"]["anchor"], "none");
        assert_eq!(v["users"][0]["images"], json!({ "idle": "", "talking": "", "muted": "", "deafened": "" }));
        assert_eq!(v["discord"]["clientId"], "");
    }

    #[test]
    fn rejects_invalid_values_with_a_path_per_error() {
        let r = validate_config(&json!({
            "discord": { "clientId": "abc" },
            "users": [{ "id": "12", "displayName": "x".repeat(41), "images": { "idle": "../evil.png" }, "roleColor": "red" }],
            "presets": [{
                "id": "Bad Id", "name": "", "mode": "weird", "theme": "nope", "canvas": "800x600", "showUnlisted": "yes",
                "layout": { "size": 5000, "columns": 2.5 }, "style": { "idleDim": 3, "talkColor": "green", "offlineText": "x".repeat(30), "frameColor": "#12" },
            }],
        }));
        assert!(!r.ok());
        assert!(r.value.is_none());
        let expected = [
            "discord.clientId", "users[0].id", "users[0].images.idle", "users[0].roleColor", "users[0].displayName",
            "presets[0].id", "presets[0].name", "presets[0].layout.columns", "presets[0].layout.size",
            "presets[0].style.talkColor", "presets[0].style.idleDim", "presets[0].style.offlineText", "presets[0].style.frameColor",
            "presets[0].mode", "presets[0].theme", "presets[0].canvas", "presets[0].showUnlisted",
        ];
        assert_eq!(paths(&r), expected);
        let msg = |p: &str| r.errors.iter().find(|e| e.path == p).unwrap().message.clone();
        assert_eq!(msg("presets[0].layout.size"), "must be an integer between 32 and 1024");
        assert_eq!(msg("presets[0].style.idleDim"), "must be a number between 0 and 1");
        assert_eq!(msg("presets[0].mode"), "must be one of reactive, slots");
        assert_eq!(msg("presets[0].name"), "is required");
        assert_eq!(msg("presets[0].style.offlineText"), "must be text of 0-24 characters");
        assert_eq!(msg("users[0].displayName"), "must be text of at most 40 characters");
    }

    #[test]
    fn rejects_duplicates_and_unknown_preset_users() {
        let r = validate_config(&json!({
            "users": [{ "id": USER }, { "id": USER }],
            "presets": [
                { "id": "a", "name": "A", "users": ["999999999999999999", USER, USER] },
                { "id": "a", "name": "B" },
            ],
        }));
        assert_eq!(paths(&r), ["users[1].id", "presets[0].users[0]", "presets[0].users[2]", "presets[1].id"]);
        assert_eq!(r.errors[1].message, "unknown user id");
        assert_eq!(r.errors[2].message, "listed twice");
    }

    #[test]
    fn people_after_everyone_else() {
        const OTHER: &str = "222222222222222222";
        let cfg = |users: Value, after: Value| {
            validate_config(&json!({
                "users": [{ "id": USER }, { "id": OTHER }],
                "presets": [{ "id": "a", "name": "A", "users": users, "usersAfter": after }],
            }))
        };
        let r = cfg(json!([OTHER]), json!([USER]));
        assert!(r.ok());
        let v = r.value.unwrap();
        assert_eq!((v["presets"][0]["users"].clone(), v["presets"][0]["usersAfter"].clone()), (json!([OTHER]), json!([USER])));
        // Older configs have no "usersAfter": it becomes an empty list.
        assert_eq!(validate_config(&json!({ "users": [], "presets": [{ "id": "a", "name": "A" }] })).value.unwrap()["presets"][0]["usersAfter"], json!([]));
        // Nobody sits at both ends, and the ids must be known.
        assert_eq!(paths(&cfg(json!([USER]), json!([USER]))), ["presets[0].usersAfter[0]"]);
        assert_eq!(paths(&cfg(json!([]), json!(["999999999999999999"]))), ["presets[0].usersAfter[0]"]);
        assert_eq!(paths(&cfg(json!([]), json!("x"))), ["presets[0].usersAfter"]);
    }

    #[test]
    fn rejects_unknown_top_level_shape() {
        assert_eq!(validate_config(&json!(null)).errors[0].message, "config must be an object");
        assert_eq!(validate_config(&json!({ "users": [] })).errors[0].message, "config needs users and presets lists");
        assert_eq!(paths(&validate_config(&json!({ "users": [], "presets": [] }))), ["presets"]);
        assert_eq!(paths(&validate_config(&json!({ "users": [], "presets": [{ "id": "a", "name": "A", "layout": null }] }))), ["presets[0].layout"]);
    }

    #[test]
    fn theme_canvas_and_box_placement_are_checked() {
        for theme in THEMES {
            let r = validate_config(&json!({ "users": [], "presets": [{ "id": "a", "name": "A", "theme": theme }] }));
            assert!(r.ok(), "{theme}");
        }
        for canvas in CANVASES {
            assert!(validate_config(&json!({ "users": [], "presets": [{ "id": "a", "name": "A", "canvas": canvas }] })).ok());
        }
        let r = validate_config(&json!({ "users": [], "presets": [{ "id": "a", "name": "A", "layout": { "placement": "box", "room": 26 } }] }));
        assert_eq!(paths(&r), ["presets[0].layout.room"]);
        let r = validate_config(&json!({ "users": [], "presets": [{ "id": "a", "name": "A", "style": { "boxColor": "#00000000", "nameStripe": false } }] }));
        assert!(r.ok());
    }

    #[test]
    fn image_names_match_the_uploaded_pattern() {
        for ok in ["a.png", "me-talking.GIF", "x.y_z.jpeg", "0.webp", "a.JPG"] {
            assert!(is_image_name(ok), "{ok}");
        }
        for bad in ["", ".png", "-a.png", "a.bmp", "../a.png", "a b.png", "Ñ.png", &format!("{}.png", "a".repeat(81))] {
            assert!(!is_image_name(bad), "{bad}");
        }
    }

    #[test]
    fn store_creates_defaults_saves_atomically_and_keeps_broken_files() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = ConfigStore::load(dir.path()).unwrap();
        assert!(dir.path().join("config.json").exists());
        assert_eq!(store.current()["presets"][0]["id"], "main");

        let mut next = store.current().clone();
        next["presets"][0]["name"] = json!("Renamed");
        store.save(next).unwrap();
        let on_disk: Value = serde_json::from_str(&std::fs::read_to_string(dir.path().join("config.json")).unwrap()).unwrap();
        assert_eq!(on_disk["presets"][0]["name"], "Renamed");

        let before = std::fs::read_to_string(dir.path().join("config.json")).unwrap();
        assert!(matches!(store.save(json!({ "users": [], "presets": [] })), Err(SaveError::Invalid(_))));
        assert_eq!(std::fs::read_to_string(dir.path().join("config.json")).unwrap(), before);

        std::fs::write(dir.path().join("config.json"), "{ not json").unwrap();
        let store = ConfigStore::load(dir.path()).unwrap();
        assert_eq!(store.current()["presets"][0]["name"], "Principal");
        let broken = std::fs::read_dir(dir.path()).unwrap().filter_map(|e| e.ok()).any(|e| e.file_name().to_string_lossy().starts_with("config.broken-"));
        assert!(broken);
        assert_eq!(store.backups().len(), 1, "the good settings before the damage are still there");
    }

    #[test]
    fn a_damaged_file_loses_only_what_is_wrong() {
        let dir = tempfile::tempdir().unwrap();
        let mut good = default_config();
        good["users"] = json!([{ "id": "123456789012345678", "displayName": "Ana" }, { "id": "223456789012345678", "displayName": "Bia", "look": { "zoom": 99, "moveX": 5 } }, { "displayName": "nobody" }, 7]);
        good["presets"][0]["layout"]["size"] = json!("huge");
        good["presets"][0]["style"]["talkColor"] = json!("#ff0000");
        good["presets"][0]["users"] = json!(["123456789012345678", "999999999999999999"]);
        let copy = good["presets"][0].clone();
        good["presets"].as_array_mut().unwrap().push(copy);
        std::fs::write(dir.path().join("config.json"), good.to_string()).unwrap();
        let store = ConfigStore::load(dir.path()).unwrap();
        let c = store.current();
        assert_eq!(c["users"].as_array().unwrap().iter().map(|u| u["displayName"].as_str().unwrap()).collect::<Vec<_>>(), ["Ana", "Bia"]);
        assert_eq!((&c["users"][1]["look"]["zoom"], &c["users"][1]["look"]["moveX"]), (&json!(1), &json!(5)));
        assert_eq!(c["presets"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap()).collect::<Vec<_>>(), ["main", "main-2"]);
        assert_eq!(c["presets"][0]["style"]["talkColor"], "#ff0000");
        assert_eq!(c["presets"][0]["users"], json!(["123456789012345678"]));
        assert!(validate_config(c).ok());
        assert!(std::fs::read_dir(dir.path()).unwrap().filter_map(|e| e.ok()).any(|e| e.file_name().to_string_lossy().starts_with("config.broken-")));

        let mut renamed = good.clone();
        renamed["presets"] = json!([
            { "id": "Minha Live", "name": "é".repeat(60), "theme": "neon" },
            { "theme": "comic" },
            { "id": "a".repeat(32), "name": "x" },
            { "id": "a".repeat(32), "name": "y" },
            5
        ]);
        let (v, _) = repair_config(&renamed).unwrap();
        let got: Vec<_> = v["presets"].as_array().unwrap().iter().map(|p| (p["id"].as_str().unwrap(), p["theme"].as_str().unwrap())).collect();
        let (long, short) = ("a".repeat(32), format!("{}-2", "a".repeat(28)));
        assert_eq!(got, [("minha-live", "neon"), ("preset-2", "comic"), (long.as_str(), "clean"), (short.as_str(), "clean")]);
        assert_eq!(v["presets"][0]["name"], "é".repeat(40));

        // Saved as ANSI by another program: letters and all, and the app still starts.
        let mut ansi = default_config();
        ansi["presets"][0]["name"] = json!("João");
        let bytes: Vec<u8> = ansi.to_string().chars().map(|c| c as u8).collect();
        std::fs::write(dir.path().join("config.json"), bytes).unwrap();
        assert_eq!(ConfigStore::load(dir.path()).unwrap().current()["presets"][0]["name"], "João");

        let mut mixed = ansi.to_string().into_bytes();
        let at = mixed.windows(5).position(|w| w == "João".as_bytes()).unwrap();
        mixed.insert(at, 0xE7);
        std::fs::write(dir.path().join("config.json"), mixed).unwrap();
        assert_eq!(ConfigStore::load(dir.path()).unwrap().current()["presets"][0]["name"], "çJoão");

        // Ids that were fine stay with their own preset.
        let named = |ids: &[&str]| {
            let list: Vec<Value> = ids.iter().enumerate().map(|(i, id)| json!({ "id": id, "name": i.to_string() })).collect();
            let mut c = good.clone();
            c["presets"] = json!(list);
            let (v, _) = repair_config(&c).unwrap();
            v["presets"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap().to_string()).collect::<Vec<_>>()
        };
        assert_eq!(named(&["main", "main", "main-2"]), ["main", "main-3", "main-2"]);
        assert_eq!(named(&["Main", "main"]), ["main-2", "main"]);

        assert!(repair_config(&json!({ "name": "package.json" })).is_none());
        assert!(repair_config(&json!([])).is_none());
        let (v, fixed) = repair_config(&json!({ "users": [], "presets": [] })).unwrap();
        assert_eq!((v["presets"][0]["id"].as_str(), fixed.len()), (Some("main"), 0));
        let many: Vec<Value> = (0..60).map(|i| json!({ "id": format!("1234567890123456{i:02}") })).collect();
        assert_eq!(repair_config(&json!({ "users": many })).unwrap().0["users"].as_array().unwrap().len(), LIMIT_USERS);
        assert_eq!(repair_config(&default_config()).unwrap(), (default_config(), vec![]));
    }

    #[test]
    fn every_change_keeps_a_copy_of_the_settings_before() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = ConfigStore::load(dir.path()).unwrap();
        let first = store.current().clone();
        assert!(store.backups().is_empty());
        store.save(first.clone()).unwrap();
        assert!(store.backups().is_empty(), "saving the same thing copies nothing");
        for i in 0..KEEP_BACKUPS + 3 {
            let mut next = first.clone();
            next["presets"][0]["name"] = json!(format!("n{i}"));
            store.save(next).unwrap();
        }
        let list = store.backups();
        assert_eq!(list.len(), KEEP_BACKUPS);
        let newest = store.backup(list[0]["name"].as_str().unwrap()).unwrap();
        assert_eq!(newest["presets"][0]["name"], format!("n{}", KEEP_BACKUPS + 1), "newest first");
        for bad in ["../config.json", "config-.json", "config-1.json", "config-1/../../config.json", "secrets.json"] {
            assert!(store.backup(bad).is_none(), "{bad}");
        }
        // An unreadable file: back to the last copy.
        std::fs::write(dir.path().join("config.json"), "{").unwrap();
        assert_eq!(ConfigStore::load(dir.path()).unwrap().current(), &newest);
    }
}
