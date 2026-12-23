//! OAuth for Discord local RPC. The streamer's own Discord application is used; as its owner
//! they are an allowed RPC tester. Order: saved token -> refresh -> interactive AUTHORIZE.
//! Only a login Discord really refused leads to AUTHORIZE: a network failure is just tried again.

use crate::ipc::{DiscordError, IpcClient};
use crate::secrets::{SecretStore, str_field, truthy};
use serde_json::{Map, Value, json};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

/// The least that works: talk to the local client, and read who is in the voice channel.
pub const SCOPES: [&str; 2] = ["rpc", "rpc.voice.read"];
pub const TOKEN_URL: &str = "https://discord.com/api/oauth2/token";
const DEFAULT_REDIRECT: &str = "http://127.0.0.1";

pub type Form = Vec<(&'static str, String)>;
/// POSTs a form to the token endpoint; returns (HTTP status, JSON body or null).
pub type TokenFetch = Arc<dyn Fn(Form) -> Pin<Box<dyn Future<Output = Result<(u16, Value), String>> + Send>> + Send + Sync>;

pub fn http_token_fetch(client: reqwest::Client) -> TokenFetch {
    Arc::new(move |form: Form| {
        let client = client.clone();
        Box::pin(async move {
            let res = client.post(TOKEN_URL).form(&form).send().await.map_err(|e| e.without_url().to_string())?;
            let status = res.status().as_u16();
            // An answer cut half-way is a network failure, not a "no".
            let body = res.bytes().await.map_err(|e| e.without_url().to_string())?;
            Ok((status, serde_json::from_slice(&body).unwrap_or(Value::Null)))
        })
    })
}

#[cfg(not(test))]
const RETRY_WAITS: [std::time::Duration; 3] = [std::time::Duration::from_secs(1), std::time::Duration::from_secs(3), std::time::Duration::from_secs(6)];
#[cfg(test)]
const RETRY_WAITS: [std::time::Duration; 3] = [std::time::Duration::from_millis(5); 3];

async fn token_request(fetch: &TokenFetch, form: Form) -> Result<Value, DiscordError> {
    let (status, body) = fetch(form).await.map_err(DiscordError::Other)?;
    // Discord having trouble (or asking to slow down) says nothing about the login itself.
    if status >= 500 || status == 429 {
        return Err(DiscordError::Other(format!("Discord's login service answered HTTP {status}")));
    }
    let ok = (200..300).contains(&status) && body.get("access_token").is_some_and(truthy);
    if !ok {
        // Only an OAuth error code is Discord refusing; anything else (a proxy's page, for example) is trouble on the way.
        let Some(code) = body.get("error").and_then(Value::as_str).filter(|c| !c.is_empty()) else {
            return Err(DiscordError::Other(format!("Discord's login service answered HTTP {status}")));
        };
        let reason = [body.get("error_description"), body.get("error")]
            .into_iter()
            .flatten()
            .find(|v| truthy(v))
            .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))
            .unwrap_or_else(|| format!("HTTP {status}"));
        // The code always goes along: it is what decides what to do next.
        let code = if reason.contains(code) { String::new() } else { format!(" ({code})") };
        return Err(DiscordError::Token(format!("Discord token request failed: {reason}{code}")));
    }
    Ok(body)
}

fn to_token(body: &Value, now: i64) -> Value {
    let expires_in = match &body["expires_in"] {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => s.trim().parse().unwrap_or(0.0),
        _ => 0.0,
    };
    json!({
        "accessToken": body["access_token"],
        "refreshToken": if body["refresh_token"].is_null() { json!("") } else { body["refresh_token"].clone() },
        "expiresAt": now + (expires_in * 1000.0) as i64,
    })
}

fn access_token(token: &Value) -> Option<String> {
    token.get("accessToken").filter(|v| truthy(v)).and_then(Value::as_str).map(str::to_string)
}

/// Discord says this access token is no good (revoked, or its permissions changed).
fn token_refused(e: &DiscordError) -> bool {
    match e {
        DiscordError::Rpc { code, message } => matches!(code, Some(4006 | 4009)) || message.to_lowercase().contains("access token"),
        DiscordError::Closed(reason) => reason.contains("(4009)"),
        _ => false,
    }
}

/// Authenticates the IPC connection. A refused saved token is dropped and reported as Rejected: the caller
/// connects again (Discord won't take a second AUTHENTICATE on the same connection), which refreshes the
/// login or, when that was refused as well, asks for consent once.
pub async fn authenticate(
    ipc: &IpcClient,
    client_id: &str,
    store: &SecretStore,
    fetch: &TokenFetch,
    now: impl Fn() -> i64,
) -> Result<Value, DiscordError> {
    let secrets = store.read();
    if secrets.get("loggedOut").is_some_and(truthy) {
        return Err(DiscordError::LoggedOut);
    }
    let Some(secret) = str_field(&secrets, "clientSecret").map(str::to_string) else {
        return Err(DiscordError::Setup("Missing Discord client secret: paste it in the editor (Discord tab).".into()));
    };
    let redirect = str_field(&secrets, "redirectUri").unwrap_or(DEFAULT_REDIRECT).to_string();
    let base = |grant: &str| -> Form { vec![("client_id", client_id.to_string()), ("client_secret", secret.clone()), ("grant_type", grant.to_string())] };

    let save_token = |token: Value| -> Result<Value, DiscordError> {
        store
            .update(|s: &mut Map<String, Value>| {
                s.insert("token".into(), token.clone());
            })
            .map_err(|e| DiscordError::Other(format!("could not save the Discord token: {e}")))?;
        Ok(token)
    };

    // AUTHORIZE must NOT carry redirect_uri ("Redirect URI cannot be used in the RPC OAuth2
    // Authorization flow"), but the app needs one registered under OAuth2 > Redirects or Discord
    // answers "Missing redirect_uri". The token exchange sends that registered value.
    let interactive = || async {
        let res = ipc.request("AUTHORIZE", json!({ "client_id": client_id, "scopes": SCOPES }), None).await;
        let res = res.map_err(|err| {
            let lower = err.message().to_lowercase();
            if lower.contains("missing \"redirect_uri") || lower.contains("missing redirect_uri") {
                DiscordError::Consent(format!(
                    "{} Add {redirect} under OAuth2 > Redirects in the Discord Developer Portal, save, then connect again.",
                    err.message()
                ))
            } else {
                DiscordError::Consent(err.message().to_string())
            }
        })?;
        let code = res["code"].as_str().unwrap_or("").to_string();
        let mut form = base("authorization_code");
        form.push(("code", code));
        form.push(("redirect_uri", redirect.clone()));
        // Discord's login service has short hiccups. The permission was just given: try a few times before giving up.
        let mut answer = token_request(fetch, form.clone()).await;
        for wait in RETRY_WAITS {
            if !matches!(answer, Err(DiscordError::Other(_))) {
                break;
            }
            tokio::time::sleep(wait).await;
            answer = token_request(fetch, form.clone()).await;
        }
        let body = answer.map_err(|e| match e {
            // The code works only once: trying again means another popup.
            DiscordError::Other(m) => DiscordError::Consent(format!("Could not finish the login: {m}")),
            e => e,
        })?;
        // Not saved (disk full, for example): connecting again would only show the popup again.
        save_token(to_token(&body, now())).map_err(|e| DiscordError::Consent(e.message().to_string()))
    };

    let saved = secrets.get("token").cloned().unwrap_or(Value::Null);
    let refresh = saved.get("refreshToken").filter(|v| truthy(v)).and_then(Value::as_str);
    let expired = saved.get("expiresAt").and_then(Value::as_f64).is_some_and(|at| at - 60_000.0 <= now() as f64);
    let mut token = access_token(&saved).filter(|_| !expired);
    let (mut asked, mut refreshed) = (false, false);
    if let (None, Some(refresh)) = (&token, refresh) {
        let mut form = base("refresh_token");
        form.push(("refresh_token", refresh.to_string()));
        match token_request(fetch, form).await {
            Ok(body) => {
                refreshed = true;
                token = access_token(&save_token(to_token(&body, now()))?);
            }
            // The app's own credentials are wrong: consent wouldn't fix that.
            Err(e @ DiscordError::Token(_)) if e.message().contains("invalid_client") => return Err(e),
            Err(DiscordError::Token(_)) => {} // the refresh token itself is no longer valid
            Err(e) => return Err(e),
        }
    }
    let token = match token {
        Some(t) => t,
        None => {
            asked = true;
            access_token(&interactive().await?).unwrap_or_default()
        }
    };

    match ipc.request("AUTHENTICATE", json!({ "access_token": token }), None).await {
        // A login obtained this very moment isn't retried: show the error.
        Err(e) if asked => Err(DiscordError::Consent(e.message().to_string())),
        Err(e) if token_refused(&e) => {
            // One step back each time: first the access token (the refresh token may still work), then everything.
            store
                .update(|s| {
                    let left = s.get("token").and_then(|t| t.get("refreshToken")).filter(|r| truthy(r) && !refreshed).cloned();
                    match left {
                        Some(r) => drop(s.insert("token".into(), json!({ "refreshToken": r }))),
                        None => drop(s.remove("token")),
                    }
                })
                .map_err(|e| DiscordError::Other(format!("could not update the saved login: {e}")))?;
            Err(DiscordError::Rejected(e.message().to_string()))
        }
        r => r,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::fake::{self, Handlers};
    use std::sync::Mutex;
    use std::time::Duration;

    const CLIENT: &str = "123456789012345678";

    struct Mock {
        fetch: TokenFetch,
        calls: Arc<Mutex<Vec<Map<String, Value>>>>,
    }

    fn mock(replies: Vec<(u16, Value)>) -> Mock {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let replies = Arc::new(Mutex::new(replies.into_iter()));
        let c = calls.clone();
        let fetch: TokenFetch = Arc::new(move |form: Form| {
            c.lock().unwrap().push(form.into_iter().map(|(k, v)| (k.to_string(), json!(v))).collect());
            let next = replies.lock().unwrap().next();
            Box::pin(async move { next.ok_or_else(|| "no more replies".to_string()) })
        });
        Mock { fetch, calls }
    }

    fn token_response(token: &str) -> Value {
        json!({ "access_token": token, "refresh_token": format!("r-{token}"), "expires_in": 604800 })
    }

    async fn setup(handlers: Handlers, secrets: Option<Value>) -> (tempfile::TempDir, fake::FakeDiscord, IpcClient, SecretStore) {
        let dir = tempfile::tempdir().unwrap();
        if let Some(s) = secrets {
            std::fs::write(dir.path().join("secrets.json"), s.to_string()).unwrap();
        }
        let f = fake::start(handlers);
        let c = IpcClient::connect(CLIENT, &[f.pipe.clone()], Duration::from_secs(2)).await.unwrap();
        let store = SecretStore::new(dir.path());
        (dir, f, c.client, store)
    }

    fn saved(dir: &tempfile::TempDir) -> Value {
        Value::Object(SecretStore::new(dir.path()).read())
    }

    fn cmds(f: &fake::FakeDiscord) -> Vec<Value> {
        f.commands().iter().map(|c| c["cmd"].clone()).collect()
    }

    #[tokio::test]
    async fn first_run_authorizes_exchanges_and_saves_the_token() {
        let (dir, f, ipc, store) = setup(
            Handlers::default()
                .on("AUTHORIZE", |m, p| p.reply(m, json!({ "code": "code-1" })))
                .on("AUTHENTICATE", |m, p| p.reply(m, json!({ "user": { "id": "1" }, "access_token": m["args"]["access_token"] }))),
            Some(json!({ "clientSecret": "s3cret" })),
        )
        .await;
        let m = mock(vec![(200, token_response("tok-1"))]);
        let res = authenticate(&ipc, CLIENT, &store, &m.fetch, || 1000).await.unwrap();
        assert_eq!(res["user"]["id"], "1");
        let authz = f.commands().into_iter().find(|c| c["cmd"] == "AUTHORIZE").unwrap();
        assert_eq!(authz["args"], json!({ "client_id": CLIENT, "scopes": ["rpc", "rpc.voice.read"] }));
        let call = Value::Object(m.calls.lock().unwrap()[0].clone());
        assert_eq!(
            call,
            json!({ "client_id": CLIENT, "client_secret": "s3cret", "grant_type": "authorization_code", "code": "code-1", "redirect_uri": "http://127.0.0.1" })
        );
        let s = saved(&dir);
        assert_eq!(s["clientSecret"], "s3cret");
        assert_eq!(s["token"]["accessToken"], "tok-1");
        assert_eq!(s["token"]["expiresAt"], 1000 + 604800 * 1000);
    }

    #[tokio::test]
    async fn valid_saved_token_authenticates_without_authorize_or_network() {
        let (_dir, f, ipc, store) = setup(
            Handlers::default().on("AUTHENTICATE", |m, p| p.reply(m, json!({ "user": { "id": "1" } }))),
            Some(json!({ "clientSecret": "s", "token": { "accessToken": "saved", "refreshToken": "r", "expiresAt": 10_000_000 } })),
        )
        .await;
        let m = mock(vec![]);
        authenticate(&ipc, CLIENT, &store, &m.fetch, || 1000).await.unwrap();
        let cmds: Vec<(Value, Value)> = f.commands().iter().map(|c| (c["cmd"].clone(), c["args"]["access_token"].clone())).collect();
        assert_eq!(cmds, vec![(json!("AUTHENTICATE"), json!("saved"))]);
        assert!(m.calls.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_refused_login_steps_back_to_refresh_and_only_then_to_consent() {
        let good = Arc::new(Mutex::new("fresh"));
        let g = good.clone();
        let (dir, f, ipc, store) = setup(
            Handlers::default().on("AUTHORIZE", |m, p| p.reply(m, json!({ "code": "code-2" }))).on("AUTHENTICATE", move |m, p| {
                if m["args"]["access_token"] == *g.lock().unwrap() { p.reply(m, json!({ "user": { "id": "1" } })) } else { p.fail(m, 4009, "Invalid OAuth2 access token") }
            }),
            Some(json!({ "clientSecret": "s", "token": { "accessToken": "old", "refreshToken": "r-old", "expiresAt": 10_000_000 } })),
        )
        .await;
        let m = mock(vec![(200, token_response("refreshed")), (200, token_response("fresh"))]);
        let go = || authenticate(&ipc, CLIENT, &store, &m.fetch, || 1000);
        assert!(matches!(go().await, Err(DiscordError::Rejected(_))), "the saved access token");
        assert_eq!(saved(&dir)["token"], json!({ "refreshToken": "r-old" }));
        assert!(matches!(go().await, Err(DiscordError::Rejected(_))), "the refreshed one");
        assert!(saved(&dir).get("token").is_none());
        assert_eq!(f.count("AUTHORIZE"), 0, "no popup so far");
        go().await.unwrap();
        let grants: Vec<Value> = m.calls.lock().unwrap().iter().map(|c| c["grant_type"].clone()).collect();
        assert_eq!(grants, vec![json!("refresh_token"), json!("authorization_code")]);
        assert_eq!(cmds(&f), ["AUTHENTICATE", "AUTHENTICATE", "AUTHORIZE", "AUTHENTICATE"]);
        assert_eq!(saved(&dir)["token"]["accessToken"], "fresh");
    }

    #[tokio::test]
    async fn passing_trouble_never_opens_the_consent_popup_or_loses_the_login() {
        let token = json!({ "accessToken": "old", "refreshToken": "r-old", "expiresAt": 500 });
        let (dir, f, ipc, store) = setup(
            Handlers::default().on("AUTHENTICATE", |m, p| p.fail(m, 1000, "Unknown Error")),
            Some(json!({ "clientSecret": "s", "token": token })),
        )
        .await;
        // No network, Discord down, too many requests: all "try again later".
        for m in [mock(vec![]), mock(vec![(503, Value::Null)]), mock(vec![(429, json!({ "message": "slow down" }))])] {
            let e = authenticate(&ipc, CLIENT, &store, &m.fetch, || 1000).await.unwrap_err();
            assert!(matches!(e, DiscordError::Other(_)), "{e:?}");
            assert_eq!(saved(&dir)["token"], token);
        }
        // Wrong app credentials: consent wouldn't help either.
        let m = mock(vec![(401, json!({ "error": "invalid_client" }))]);
        assert!(matches!(authenticate(&ipc, CLIENT, &store, &m.fetch, || 1000).await, Err(DiscordError::Token(_))));
        assert!(f.commands().is_empty());
        // The login is fine but Discord stumbled.
        let e = authenticate(&ipc, CLIENT, &store, &mock(vec![]).fetch, || -1_000_000).await.unwrap_err();
        assert!(matches!(e, DiscordError::Rpc { code: Some(1000), .. }), "{e:?}");
        assert_eq!(saved(&dir)["token"], token);
        assert_eq!(f.count("AUTHORIZE"), 0);
    }

    #[tokio::test]
    async fn a_revoked_refresh_token_asks_for_consent_and_logging_out_never_does() {
        let (dir, f, ipc, store) = setup(
            Handlers::default().on("AUTHORIZE", |m, p| p.reply(m, json!({ "code": "c" }))),
            Some(json!({ "clientSecret": "s", "token": { "accessToken": "old", "refreshToken": "r-old", "expiresAt": 500 } })),
        )
        .await;
        let m = mock(vec![(400, json!({ "error": "invalid_grant" })), (200, token_response("fresh"))]);
        authenticate(&ipc, CLIENT, &store, &m.fetch, || 1000).await.unwrap();
        assert_eq!(saved(&dir)["token"]["accessToken"], "fresh");
        assert_eq!(cmds(&f), ["AUTHORIZE", "AUTHENTICATE"]);
        store
            .update(|s| {
                s.remove("token");
                s.insert("loggedOut".into(), json!(true));
            })
            .unwrap();
        assert_eq!(authenticate(&ipc, CLIENT, &store, &m.fetch, || 1000).await.unwrap_err(), DiscordError::LoggedOut);
        assert_eq!(f.count("AUTHORIZE"), 1);
    }

    #[tokio::test]
    async fn only_a_real_refusal_of_the_login_opens_the_popup() {
        let token = json!({ "accessToken": "old", "refreshToken": "r-old", "expiresAt": 500 });
        let (dir, f, ipc, store) = setup(Handlers::default(), Some(json!({ "clientSecret": "s", "token": token }))).await;
        let m = mock(vec![
            (200, Value::Null),
            (403, Value::Null),
            (401, json!({ "error": "invalid_client", "error_description": "Bad credentials" })),
        ]);
        let go = || authenticate(&ipc, CLIENT, &store, &m.fetch, || 1000);
        for _ in 0..2 {
            assert!(matches!(go().await, Err(DiscordError::Other(_))));
        }
        assert!(matches!(go().await, Err(DiscordError::Token(m)) if m.contains("Bad credentials (invalid_client)")));
        assert_eq!(f.count("AUTHORIZE"), 0);
        assert_eq!(saved(&dir)["token"], token);
    }

    #[tokio::test]
    async fn a_hiccup_of_the_login_service_is_retried_with_the_same_permission() {
        let (dir, f, ipc, store) = setup(
            Handlers::default().on("AUTHORIZE", |m, p| p.reply(m, json!({ "code": "c" }))).on("AUTHENTICATE", |m, p| p.reply(m, json!({ "user": { "id": "1" } }))),
            Some(json!({ "clientSecret": "s" })),
        )
        .await;
        let m = mock(vec![(503, Value::Null), (503, Value::Null), (200, token_response("fresh"))]);
        authenticate(&ipc, CLIENT, &store, &m.fetch, || 1000).await.unwrap();
        assert_eq!(saved(&dir)["token"]["accessToken"], "fresh");
        assert_eq!(f.count("AUTHORIZE"), 1, "one popup only");
    }

    #[tokio::test]
    async fn a_login_that_cannot_be_saved_does_not_ask_again_by_itself() {
        let (dir, f, ipc, store) = setup(
            Handlers::default().on("AUTHORIZE", |m, p| p.reply(m, json!({ "code": "c" }))),
            Some(json!({ "clientSecret": "s" })),
        )
        .await;
        let file = dir.path().join("secrets.json");
        let m = mock(vec![(200, token_response("fresh"))]);
        let readonly = |on: bool| {
            let mut p = std::fs::metadata(&file).unwrap().permissions();
            p.set_readonly(on);
            std::fs::set_permissions(&file, p).unwrap();
        };
        readonly(true);
        let fetch = m.fetch.clone();
        let r = authenticate(&ipc, CLIENT, &store, &fetch, || 1000).await;
        readonly(false);
        assert!(matches!(r, Err(DiscordError::Consent(_))), "{r:?}");
        assert_eq!(f.count("AUTHORIZE"), 1);
    }

    #[tokio::test]
    async fn missing_client_secret_fails_with_a_setup_hint_and_never_calls_discord() {
        let (_dir, f, ipc, store) = setup(Handlers::default(), None).await;
        let m = mock(vec![]);
        let err = authenticate(&ipc, CLIENT, &store, &m.fetch, || 0).await.unwrap_err();
        assert!(matches!(&err, DiscordError::Setup(msg) if msg.contains("client secret")), "{err:?}");
        assert!(f.commands().is_empty());
    }

    #[tokio::test]
    async fn token_endpoint_error_surfaces_discords_message_without_the_secret() {
        let (_dir, _f, ipc, store) =
            setup(Handlers::default().on("AUTHORIZE", |m, p| p.reply(m, json!({ "code": "c" }))), Some(json!({ "clientSecret": "TOPSECRET" }))).await;
        let m = mock(vec![(401, json!({ "error": "invalid_client" }))]);
        let err = authenticate(&ipc, CLIENT, &store, &m.fetch, || 0).await.unwrap_err();
        assert!(matches!(err, DiscordError::Token(_)));
        assert!(err.message().contains("invalid_client"));
        assert!(!err.message().contains("TOPSECRET"));
    }
}
