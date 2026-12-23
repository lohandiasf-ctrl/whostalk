//! Keeps a live connection to the local Discord client and publishes voice snapshots.
//! States: setup_required | discord_closed | connecting | authorizing | auth_failed | logged_out | ready | error.
//! auth_failed and logged_out don't retry on their own: that would open a new Discord consent popup every time.
//! Everything else reconnects by itself, waiting longer after each failure in a row.

use crate::auth::{TokenFetch, authenticate};
use crate::config::now_ms;
use crate::ipc::{Connected, DiscordError, IpcClient, IpcEvent};
use crate::secrets::SecretStore;
use crate::voice::VoiceRoom;
use futures_util::future::join_all;
use std::collections::VecDeque;
use serde::Serialize;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::sync::{Notify, broadcast, mpsc, watch};

const CHANNEL_EVENTS: [&str; 5] = ["VOICE_STATE_CREATE", "VOICE_STATE_UPDATE", "VOICE_STATE_DELETE", "SPEAKING_START", "SPEAKING_STOP"];
/// Longest wait between tries, in units of ServiceOptions::retry (5 s -> 1 minute).
const MAX_BACKOFF: u32 = 12;
/// After dropping a refused login, how soon to connect again (Discord dislikes hurried reconnections).
const RELOGIN: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Status {
    pub state: String,
    pub message: String,
}

impl Status {
    fn new(state: &str, message: &str) -> Self {
        Status { state: state.into(), message: message.into() }
    }
}

#[derive(Debug, Clone)]
pub enum ServiceEvent {
    Status(Status),
    Voice(Value),
}

enum Cmd {
    Restart(Option<String>),
    Stop,
}

/// Cuts the wait between connection tries short (Discord was just seen starting).
#[derive(Default)]
struct Wake {
    notify: Notify,
    /// True only while waiting out the retry delay: a nudge never interrupts a try in progress.
    between_tries: AtomicBool,
}

/// The server's view of the Discord service: current values, change events and restart.
#[derive(Clone)]
pub struct DiscordHandle {
    status: watch::Receiver<Status>,
    voice: watch::Receiver<Value>,
    events: broadcast::Sender<ServiceEvent>,
    cmd: mpsc::UnboundedSender<Cmd>,
    wake: Arc<Wake>,
}

impl DiscordHandle {
    pub fn status(&self) -> Status {
        self.status.borrow().clone()
    }
    pub fn snapshot(&self) -> Value {
        self.voice.borrow().clone()
    }
    pub fn subscribe(&self) -> broadcast::Receiver<ServiceEvent> {
        self.events.subscribe()
    }
    pub fn status_watch(&self) -> watch::Receiver<Status> {
        self.status.clone()
    }
    /// Reconnect, with a new application id when given (after the editor saved credentials).
    pub fn restart(&self, client_id: Option<String>) {
        let _ = self.cmd.send(Cmd::Restart(client_id));
    }
    pub fn stop(&self) {
        let _ = self.cmd.send(Cmd::Stop);
    }
    /// Discord is running but we aren't connected: try now instead of after the retry delay.
    /// Only while it was "closed", so an error or a refused authorization is never retried faster.
    pub fn nudge(&self) {
        if self.status.borrow().state == "discord_closed" && self.wake.between_tries.load(Ordering::SeqCst) {
            self.wake.notify.notify_one();
        }
    }
}

pub struct ServiceOptions {
    pub client_id: String,
    pub secrets: Arc<SecretStore>,
    pub pipe_paths: Vec<String>,
    pub retry: Duration,
    pub timeout: Duration,
    /// How often to read the whole channel again, in case an event got lost.
    pub resync: Duration,
    /// How long the last known people stay on screen (silent) after losing Discord.
    pub grace: Duration,
    pub fetch: TokenFetch,
}

#[derive(Clone)]
struct Publisher {
    status: watch::Sender<Status>,
    voice: watch::Sender<Value>,
    events: broadcast::Sender<ServiceEvent>,
    /// Counts published snapshots, so a late "clear" never wipes a newer one.
    turn: Arc<Mutex<u64>>,
}

impl Publisher {
    fn status(&self, state: &str, message: &str) {
        let s = Status::new(state, message);
        self.status.send_replace(s.clone());
        let _ = self.events.send(ServiceEvent::Status(s));
    }
    fn current(&self) -> String {
        self.status.borrow().state.clone()
    }
    fn voice(&self, room: &VoiceRoom) {
        let mut turn = self.turn.lock().unwrap_or_else(|e| e.into_inner());
        *turn += 1;
        self.send(room.snapshot());
    }
    fn send(&self, snap: Value) {
        self.voice.send_replace(snap.clone());
        let _ = self.events.send(ServiceEvent::Voice(snap));
    }
    /// Empties the room after `delay`, unless something newer was published by then.
    fn clear_later(&self, delay: Duration) {
        let (out, seen) = (self.clone(), *self.turn.lock().unwrap_or_else(|e| e.into_inner()));
        tokio::spawn(async move {
            tokio::time::sleep(delay).await;
            let mut turn = out.turn.lock().unwrap_or_else(|e| e.into_inner());
            if *turn == seen {
                *turn += 1;
                out.send(VoiceRoom::default().snapshot());
            }
        });
    }
}

/// What ended a session.
enum End {
    /// Discord isn't there: look again soon, or as soon as it shows up.
    Closed,
    /// Something failed or broke: wait longer each time in a row.
    Retry,
    /// The saved login was refused and dropped: connect again for a new one.
    Relogin,
    /// Stop until the editor asks again (auth failed, setup required).
    Halt,
}

struct Service {
    opts: ServiceOptions,
    out: Publisher,
    room: VoiceRoom,
    subscribed: Option<String>,
    /// Events already taken from the connection but still to be handled.
    backlog: VecDeque<IpcEvent>,
    /// Failures in a row.
    failures: u32,
    wake: Arc<Wake>,
}

/// A handle that is never connected: for tests of the server and for headless checks.
pub fn detached(status: Status, voice: Value) -> (DiscordHandle, DetachedControls) {
    let (status_tx, status_rx) = watch::channel(status);
    let (voice_tx, voice_rx) = watch::channel(voice);
    let (events, _) = broadcast::channel(256);
    let (cmd, cmd_rx) = mpsc::unbounded_channel();
    let handle = DiscordHandle { status: status_rx, voice: voice_rx, events: events.clone(), cmd, wake: Arc::new(Wake::default()) };
    (handle, DetachedControls { out: Publisher { status: status_tx, voice: voice_tx, events, turn: Arc::default() }, cmd: cmd_rx })
}

pub struct DetachedControls {
    out: Publisher,
    cmd: mpsc::UnboundedReceiver<Cmd>,
}

impl DetachedControls {
    pub fn set_status(&self, state: &str, message: &str) {
        self.out.status(state, message);
    }
    pub fn set_voice(&self, snap: Value) {
        self.out.send(snap);
    }
    /// Restart requests received so far (the client id each one carried).
    pub fn restarts(&mut self) -> Vec<Option<String>> {
        let mut out = Vec::new();
        while let Ok(c) = self.cmd.try_recv() {
            if let Cmd::Restart(id) = c {
                out.push(id);
            }
        }
        out
    }
}

pub fn spawn(opts: ServiceOptions) -> DiscordHandle {
    let (status_tx, status_rx) = watch::channel(Status::new("connecting", ""));
    let (voice_tx, voice_rx) = watch::channel(VoiceRoom::default().snapshot());
    let (events, _) = broadcast::channel(256);
    let (cmd, cmd_rx) = mpsc::unbounded_channel();
    let wake = Arc::new(Wake::default());
    let handle = DiscordHandle { status: status_rx, voice: voice_rx, events: events.clone(), cmd, wake: wake.clone() };
    let out = Publisher { status: status_tx, voice: voice_tx, events, turn: Arc::default() };
    let svc = Service { opts, out, room: VoiceRoom::default(), subscribed: None, backlog: VecDeque::new(), failures: 0, wake };
    tokio::spawn(svc.run(cmd_rx));
    handle
}

impl Service {
    async fn run(mut self, mut cmds: mpsc::UnboundedReceiver<Cmd>) {
        let mut running = true;
        loop {
            if !running {
                match cmds.recv().await {
                    Some(Cmd::Restart(id)) => {
                        if let Some(id) = id {
                            self.opts.client_id = id;
                        }
                        running = true;
                    }
                    Some(Cmd::Stop) => {}
                    None => return,
                }
                continue;
            }
            if self.opts.client_id.is_empty() {
                self.out.status("setup_required", "Set your Discord application id in the editor.");
                running = false;
                continue;
            }
            let end = tokio::select! {
                end = self.session() => Some(end),
                cmd = cmds.recv() => {
                    self.reset_room();
                    self.failures = 0;
                    match cmd {
                        Some(Cmd::Restart(id)) => {
                            if let Some(id) = id { self.opts.client_id = id; }
                            None
                        }
                        Some(Cmd::Stop) => { running = false; None }
                        None => return,
                    }
                }
            };
            match end {
                None => {}
                Some(End::Halt) => running = false,
                Some(end) => {
                    let delay = match end {
                        End::Relogin => self.opts.retry.min(RELOGIN),
                        End::Closed => {
                            self.failures = 0;
                            self.opts.retry
                        }
                        _ => {
                            self.failures += 1;
                            self.opts.retry * (1u32 << (self.failures - 1).min(8)).min(MAX_BACKOFF)
                        }
                    };
                    // Discord showing up cuts the wait short, but never the wait after a failure: hurried
                    // reconnections make Discord stop answering for a while.
                    self.wake.between_tries.store(matches!(end, End::Closed), Ordering::SeqCst);
                    let wake = self.wake.clone();
                    tokio::select! {
                        _ = tokio::time::sleep(delay) => {}
                        _ = wake.notify.notified() => {}
                        cmd = cmds.recv() => {
                            self.failures = 0;
                            self.reset_room();
                            match cmd {
                                Some(Cmd::Restart(id)) => if let Some(id) = id { self.opts.client_id = id; },
                                Some(Cmd::Stop) => running = false,
                                None => {
                                    self.wake.between_tries.store(false, Ordering::SeqCst);
                                    return;
                                }
                            }
                        }
                    }
                    self.wake.between_tries.store(false, Ordering::SeqCst);
                }
            }
        }
    }

    /// Forgets the call and clears the overlay at once.
    fn reset_room(&mut self) {
        self.subscribed = None;
        self.backlog.clear();
        self.room.set_channel(&Value::Null);
        if *self.out.voice.borrow() != self.room.snapshot() {
            self.out.voice(&self.room);
        }
    }

    /// The connection is gone, maybe for a moment: people stay on screen, silent, for a short while.
    fn drop_room(&mut self) {
        self.subscribed = None;
        self.backlog.clear();
        if self.room.has_channel() {
            self.room.silence();
            self.out.voice(&self.room);
            self.out.clear_later(self.opts.grace);
            self.room.set_channel(&Value::Null);
        }
    }

    /// Reports what went wrong and decides what comes next.
    fn failed(&mut self, e: DiscordError) -> End {
        let (state, end) = match &e {
            DiscordError::NotRunning(_) => ("discord_closed", End::Closed),
            DiscordError::Setup(_) => ("setup_required", End::Halt),
            DiscordError::LoggedOut => ("logged_out", End::Halt),
            DiscordError::Token(_) | DiscordError::Consent(_) => ("auth_failed", End::Halt),
            DiscordError::Rejected(_) => ("connecting", End::Relogin),
            DiscordError::Closed(_) => ("discord_closed", End::Retry),
            DiscordError::Rpc { .. } | DiscordError::Other(_) => ("error", End::Retry),
        };
        self.drop_room();
        let message = match &e {
            DiscordError::Closed(reason) => format!("Lost connection to Discord: {reason}"),
            DiscordError::LoggedOut => String::new(),
            e => e.message().to_string(),
        };
        self.out.status(state, &message);
        end
    }

    async fn session(&mut self) -> End {
        match self.connected().await {
            Ok(never) => match never {},
            Err(e) => self.failed(e),
        }
    }

    /// Connects, logs in and follows the call until something ends it.
    async fn connected(&mut self) -> Result<std::convert::Infallible, DiscordError> {
        // While Discord is closed, retries keep saying so instead of flickering through "connecting".
        if self.out.current() != "discord_closed" {
            self.out.status("connecting", "");
        }
        let mut conn = IpcClient::connect(&self.opts.client_id, &self.opts.pipe_paths, self.opts.timeout).await?;
        self.out.status("authorizing", "Approve the request in Discord if it asks.");
        authenticate(&conn.client, &self.opts.client_id, &self.opts.secrets, &self.opts.fetch, now_ms).await?;
        conn.client.subscribe("VOICE_CHANNEL_SELECT", json!({})).await?;
        // Only used to notice that the call dropped: fine without it.
        if let Err(e @ DiscordError::Closed(_)) = conn.client.subscribe("VOICE_CONNECTION_STATUS", json!({})).await {
            return Err(e);
        }
        let channel = conn.client.request("GET_SELECTED_VOICE_CHANNEL", json!({}), None).await?;
        self.follow(&mut conn, channel["id"].as_str().map(str::to_string)).await?;
        self.out.status("ready", "");

        let since = tokio::time::Instant::now();
        let mut resync = tokio::time::interval_at(since + self.opts.resync, self.opts.resync);
        resync.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            let event = match self.backlog.pop_front() {
                Some(e) => e,
                None => tokio::select! {
                    e = conn.events.recv() => e.unwrap_or_else(|| IpcEvent::Close("connection closed".into())),
                    _ = resync.tick() => {
                        self.failures = 0; // it has been working for a while
                        self.resync(&mut conn).await?;
                        continue;
                    }
                },
            };
            match event {
                IpcEvent::Close(reason) => return Err(DiscordError::Closed(reason)),
                IpcEvent::Dispatch(evt, data) => match evt.as_str() {
                    "VOICE_CHANNEL_SELECT" => {
                        // Handled one at a time, so fast channel hops never interleave subscriptions.
                        self.follow(&mut conn, data["channel_id"].as_str().filter(|id| !id.is_empty()).map(str::to_string)).await?;
                    }
                    "VOICE_CONNECTION_STATUS" => {
                        let live = matches!(data["state"].as_str(), None | Some("VOICE_CONNECTED" | "CONNECTED"));
                        if !live && self.room.silence() {
                            self.out.voice(&self.room);
                        }
                    }
                    _ => {
                        if self.room.apply(&evt, &data) {
                            self.out.voice(&self.room);
                        }
                    }
                },
            }
        }
    }

    /// Reads the whole channel again: catches lost events, and moves done by a moderator.
    async fn resync(&mut self, conn: &mut Connected) -> Result<(), DiscordError> {
        let channel = match conn.client.request("GET_SELECTED_VOICE_CHANNEL", json!({}), None).await {
            Ok(c) => c,
            Err(DiscordError::Rpc { .. }) => return Ok(()), // not now: the events still arrive
            Err(e) => return Err(e),
        };
        let id = channel["id"].as_str();
        if id != self.subscribed.as_deref() {
            let id = id.map(str::to_string);
            return self.follow(conn, id).await;
        }
        let before = self.room.snapshot();
        self.room.set_channel(&channel);
        if self.room.snapshot() != before {
            self.out.voice(&self.room);
        }
        Ok(())
    }

    /// Moves to a voice channel (None = left the call). Order matters: subscribe first and read the channel
    /// afterwards, so nobody who joins or leaves in between is missed. VOICE_STATE_* events don't say which
    /// channel they are about, so the ones received before the old subscriptions ended are thrown away.
    async fn follow(&mut self, conn: &mut Connected, mut target: Option<String>) -> Result<(), DiscordError> {
        // Hopping between channels can outrun the readings: each round goes after the latest one.
        for round in 0..10 {
            if self.subscribed != target {
                if let Some(id) = &target {
                    for r in join_all(CHANNEL_EVENTS.iter().map(|e| conn.client.subscribe(e, json!({ "channel_id": id })))).await {
                        r?;
                    }
                }
                let old = std::mem::replace(&mut self.subscribed, target.clone());
                if let Some(old) = old {
                    for r in join_all(CHANNEL_EVENTS.iter().map(|e| conn.client.unsubscribe(e, json!({ "channel_id": old })))).await {
                        // Discord forgetting the channel first is fine; a dead connection isn't.
                        if let Err(e @ (DiscordError::Closed(_) | DiscordError::Other(_))) = r {
                            return Err(e);
                        }
                    }
                }
                let mut moved = false;
                while let Ok(e) = conn.events.try_recv() {
                    self.backlog.push_back(e);
                }
                self.backlog.retain(|e| match e {
                    IpcEvent::Close(_) => true,
                    IpcEvent::Dispatch(evt, _) if evt.starts_with("VOICE_STATE_") => false,
                    IpcEvent::Dispatch(evt, data) if evt == "VOICE_CHANNEL_SELECT" => {
                        target = data["channel_id"].as_str().filter(|id| !id.is_empty()).map(str::to_string);
                        moved = true;
                        false
                    }
                    // Someone already talking in the new channel stays lit.
                    IpcEvent::Dispatch(evt, data) => !evt.starts_with("SPEAKING_") || data["channel_id"].as_str() == target.as_deref(),
                });
                if moved && target != self.subscribed {
                    continue;
                }
            }
            let Some(id) = &target else {
                self.room.set_channel(&Value::Null);
                self.out.voice(&self.room);
                return Ok(());
            };
            let channel = conn.client.request("GET_SELECTED_VOICE_CHANNEL", json!({}), None).await?;
            match channel["id"].as_str() {
                Some(got) if got == id => {
                    self.room.set_channel(&channel);
                    self.out.voice(&self.room);
                    return Ok(());
                }
                // Not there yet (Discord is still joining): give it a moment before believing it.
                None if round < 5 => tokio::time::sleep(Duration::from_millis(200)).await,
                got => target = got.map(str::to_string),
            }
        }
        Err(DiscordError::Other("the voice channel kept changing".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::fake::{self, Handlers, wait_for};
    use std::sync::Mutex;

    const CLIENT: &str = "123456789012345678";
    const A: &str = "111111111111111111";
    const B: &str = "222222222222222222";

    fn member(id: &str) -> Value {
        json!({ "nick": null, "mute": false, "voice_state": { "mute": false, "deaf": false, "self_mute": false, "self_deaf": false }, "user": { "id": id, "username": "u", "avatar": null } })
    }

    fn no_fetch() -> TokenFetch {
        Arc::new(|_| Box::pin(async { Err("no network in tests".to_string()) }))
    }

    fn opts(dir: &tempfile::TempDir, pipes: Vec<String>, retry_ms: u64) -> ServiceOptions {
        ServiceOptions {
            client_id: CLIENT.into(),
            secrets: Arc::new(SecretStore::new(dir.path())),
            pipe_paths: pipes,
            retry: Duration::from_millis(retry_ms),
            timeout: Duration::from_secs(2),
            resync: Duration::from_secs(60),
            grace: Duration::from_millis(150),
            fetch: no_fetch(),
        }
    }

    fn login(dir: &tempfile::TempDir) {
        let secrets = json!({ "clientSecret": "s", "token": { "accessToken": "t", "refreshToken": "r", "expiresAt": now_ms() + 1_000_000_000 } });
        std::fs::write(dir.path().join("secrets.json"), secrets.to_string()).unwrap();
    }

    /// A Discord whose selected channel the test decides.
    fn discord(selected: &Arc<Mutex<Value>>) -> Handlers {
        let sel = selected.clone();
        Handlers::default()
            .on("AUTHENTICATE", |m, p| p.reply(m, json!({ "user": { "id": A } })))
            .on("GET_SELECTED_VOICE_CHANNEL", move |m, p| p.reply(m, sel.lock().unwrap().clone()))
    }

    fn people(snap: &Value) -> Vec<String> {
        snap["members"].as_array().into_iter().flatten().map(|m| m["id"].as_str().unwrap().to_string()).collect()
    }

    /// Collects every status and snapshot the service publishes.
    fn record(h: &DiscordHandle) -> (Arc<Mutex<Vec<Status>>>, Arc<Mutex<Vec<Value>>>) {
        let (statuses, snaps) = (Arc::new(Mutex::new(Vec::new())), Arc::new(Mutex::new(Vec::new())));
        let mut rx = h.subscribe();
        let (s, v) = (statuses.clone(), snaps.clone());
        tokio::spawn(async move {
            while let Ok(ev) = rx.recv().await {
                match ev {
                    ServiceEvent::Status(st) => s.lock().unwrap().push(st),
                    ServiceEvent::Voice(snap) => v.lock().unwrap().push(snap),
                }
            }
        });
        (statuses, snaps)
    }

    #[tokio::test]
    async fn follows_the_selected_channel_tracks_speaking_and_resubscribes_on_switch() {
        let selected = Arc::new(Mutex::new(json!({ "id": "c1", "name": "General", "guild_id": "g", "voice_states": [member(A)] })));
        let sel = selected.clone();
        let f = fake::start(
            Handlers::default()
                .on("AUTHENTICATE", |m, p| p.reply(m, json!({ "user": { "id": A } })))
                .on("GET_SELECTED_VOICE_CHANNEL", move |m, p| p.reply(m, sel.lock().unwrap().clone())),
        );
        let dir = tempfile::tempdir().unwrap();
        let secrets = json!({ "clientSecret": "s", "token": { "accessToken": "t", "refreshToken": "r", "expiresAt": now_ms() + 1_000_000_000 } });
        std::fs::write(dir.path().join("secrets.json"), secrets.to_string()).unwrap();
        let h = spawn(opts(&dir, vec![f.pipe.clone()], 50));
        let (_st, snaps) = record(&h);
        let last = || snaps.lock().unwrap().last().cloned().unwrap_or(Value::Null);

        wait_for(|| h.status().state == "ready" && last()["channel"]["id"] == "c1").await;
        let mut subs: Vec<String> = f
            .commands()
            .iter()
            .filter(|c| c["cmd"] == "SUBSCRIBE")
            .map(|c| format!("{}:{}", c["evt"].as_str().unwrap(), c["args"]["channel_id"].as_str().unwrap_or("-")))
            .collect();
        subs.sort();
        assert_eq!(
            subs,
            ["SPEAKING_START:c1", "SPEAKING_STOP:c1", "VOICE_CHANNEL_SELECT:-", "VOICE_CONNECTION_STATUS:-", "VOICE_STATE_CREATE:c1", "VOICE_STATE_DELETE:c1", "VOICE_STATE_UPDATE:c1"]
        );

        let peer = f.peer();
        peer.dispatch("SPEAKING_START", json!({ "user_id": A, "channel_id": "c1" }));
        wait_for(|| last()["members"][0]["speaking"] == true).await;

        *selected.lock().unwrap() = json!({ "id": "c2", "name": "Squad", "voice_states": [member(B)] });
        peer.dispatch("VOICE_CHANNEL_SELECT", json!({ "channel_id": "c2" }));
        wait_for(|| last()["channel"]["id"] == "c2").await;
        assert_eq!(last()["members"].as_array().unwrap().iter().map(|m| m["id"].clone()).collect::<Vec<_>>(), vec![json!(B)]);
        let unsubs: Vec<Value> = f.commands().iter().filter(|c| c["cmd"] == "UNSUBSCRIBE").map(|c| c["args"]["channel_id"].clone()).collect();
        assert_eq!(unsubs.len(), 5);
        assert!(unsubs.iter().all(|id| id == "c1"));

        *selected.lock().unwrap() = Value::Null;
        peer.dispatch("VOICE_CHANNEL_SELECT", json!({ "channel_id": null }));
        wait_for(|| last()["channel"].is_null()).await;
        h.stop();
    }

    #[tokio::test]
    async fn setup_required_without_a_client_id_and_retries_while_discord_is_closed() {
        let dir = tempfile::tempdir().unwrap();
        let mut o = opts(&dir, vec![], 50);
        o.client_id = String::new();
        let none = spawn(o);
        wait_for(|| none.status().state == "setup_required").await;

        let h = spawn(opts(&dir, vec![fake::pipe_name()], 30));
        let (statuses, _) = record(&h);
        wait_for(|| statuses.lock().unwrap().iter().filter(|s| s.state == "discord_closed").count() >= 2).await;
        h.stop();
    }

    #[tokio::test]
    async fn a_nudge_connects_as_soon_as_discord_appears_and_retries_stay_quiet() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("secrets.json"), json!({ "clientSecret": "s" }).to_string()).unwrap();
        let pipe = fake::pipe_name();
        let h = spawn(opts(&dir, vec![pipe.clone()], 60_000)); // next try only a minute away
        let (statuses, _) = record(&h);
        wait_for(|| h.status().state == "discord_closed").await;
        statuses.lock().unwrap().clear(); // the first try says "connecting"; later ones shouldn't
        h.nudge(); // Discord still closed: one quick try, still "discord_closed", no "connecting"
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(statuses.lock().unwrap().iter().all(|s| s.state == "discord_closed"), "{:?}", statuses.lock().unwrap());
        let f = fake::start_on(pipe, Handlers::default()); // Discord opens
        h.nudge();
        wait_for(|| f.handshakes() == 1).await;
        h.stop();
    }

    #[tokio::test]
    async fn an_authorization_failure_stops_instead_of_prompting_again() {
        let f = fake::start(Handlers::default().on("AUTHORIZE", |m, p| p.fail(m, 5000, "OAuth2 Error: invalid_request: Missing \"redirect_uri\" in request.")));
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("secrets.json"), json!({ "clientSecret": "s" }).to_string()).unwrap();
        let h = spawn(opts(&dir, vec![f.pipe.clone()], 20));
        wait_for(|| h.status().state == "auth_failed").await;
        let msg = h.status().message;
        assert!(msg.contains("Missing \"redirect_uri\" in request. Add http://127.0.0.1 under OAuth2 > Redirects"), "{msg}");
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(f.handshakes(), 1, "no automatic reconnect after an auth failure");
        assert_eq!(f.count("AUTHORIZE"), 1);
        h.restart(None);
        wait_for(|| f.count("AUTHORIZE") == 2).await;
        h.stop();
    }

    #[tokio::test]
    async fn when_discord_closes_the_pipe_its_code_and_message_reach_the_status() {
        let slot: Arc<Mutex<Option<fake::Peer>>> = Arc::new(Mutex::new(None));
        let s = slot.clone();
        let f = fake::start(Handlers::default().on("AUTHORIZE", move |_, p| {
            *s.lock().unwrap() = Some(p.clone());
            p.send(crate::ipc::OP_CLOSE, json!({ "code": 4006, "message": "Not authenticated or invalid scope" }));
        }));
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("secrets.json"), json!({ "clientSecret": "s" }).to_string()).unwrap();
        let h = spawn(opts(&dir, vec![f.pipe.clone()], 5000));
        let (statuses, _) = record(&h);
        wait_for(|| h.status().state == "auth_failed").await;
        let all = statuses.lock().unwrap().clone();
        assert!(all.iter().any(|s| s.message.contains("4006") && s.message.contains("Not authenticated or invalid scope")), "{all:?}");
        h.stop();
    }

    #[tokio::test]
    async fn people_who_come_and_go_while_switching_are_never_lost_nor_invented() {
        let selected = Arc::new(Mutex::new(json!({ "id": "c1", "name": "One", "voice_states": [member(A)] })));
        const C: &str = "333333333333333333";
        // While moving to c2, Discord still reports someone joining the old channel, and B joins the new one
        // between the subscription and the reading.
        let sel = selected.clone();
        let handlers = discord(&selected).on("SUBSCRIBE", move |m, p| {
            if m["args"]["channel_id"] == "c2" && m["evt"] == "VOICE_STATE_CREATE" {
                p.dispatch("VOICE_STATE_CREATE", member(C));
                p.dispatch("SPEAKING_START", json!({ "user_id": A, "channel_id": "c2" }));
                *sel.lock().unwrap() = json!({ "id": "c2", "name": "Two", "voice_states": [member(A), member(B)] });
            }
            p.reply(m, json!({ "evt": m["evt"] }));
        });
        let f = fake::start(handlers);
        let dir = tempfile::tempdir().unwrap();
        login(&dir);
        let h = spawn(opts(&dir, vec![f.pipe.clone()], 50));
        wait_for(|| h.status().state == "ready").await;
        f.peer().dispatch("VOICE_CHANNEL_SELECT", json!({ "channel_id": "c2" }));
        wait_for(|| h.snapshot()["channel"]["id"] == "c2").await;
        assert_eq!(people(&h.snapshot()), [A, B]);
        wait_for(|| h.snapshot()["members"][0]["speaking"] == true).await; // already talking on arrival
        // Every subscription to the new channel comes before the reading.
        let order: Vec<String> = f.commands().iter().map(|c| format!("{} {}", c["cmd"].as_str().unwrap(), c["args"]["channel_id"].as_str().unwrap_or("-"))).collect();
        let last_sub = order.iter().rposition(|c| c == "SUBSCRIBE c2").unwrap();
        let read = order.iter().rposition(|c| c.starts_with("GET_SELECTED")).unwrap();
        assert!(last_sub < read, "{order:?}");
        f.peer().dispatch("VOICE_STATE_CREATE", member(C));
        wait_for(|| people(&h.snapshot()) == [A, B, C]).await;
        h.stop();
    }

    #[tokio::test]
    async fn hopping_through_channels_ends_in_the_last_one() {
        let selected = Arc::new(Mutex::new(json!({ "id": "c1", "voice_states": [member(A)] })));
        let f = fake::start(discord(&selected));
        let dir = tempfile::tempdir().unwrap();
        login(&dir);
        let h = spawn(opts(&dir, vec![f.pipe.clone()], 50));
        wait_for(|| h.status().state == "ready").await;
        for id in ["c2", "c3", "c4", "c5"] {
            *selected.lock().unwrap() = json!({ "id": id, "voice_states": [member(B)] });
            f.peer().dispatch("VOICE_CHANNEL_SELECT", json!({ "channel_id": id }));
        }
        wait_for(|| h.snapshot()["channel"]["id"] == "c5").await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!((h.snapshot()["channel"]["id"].clone(), h.status().state), (json!("c5"), "ready".to_string()));
        let live: std::collections::HashSet<String> = f.commands().iter().fold(Default::default(), |mut live, c| {
            let ch = c["args"]["channel_id"].as_str().unwrap_or("").to_string();
            match c["cmd"].as_str().unwrap() {
                "SUBSCRIBE" if !ch.is_empty() => drop(live.insert(ch)),
                "UNSUBSCRIBE" => drop(live.remove(&ch)),
                _ => {}
            }
            live
        });
        assert_eq!(live, ["c5".to_string()].into(), "no subscription left behind");
        h.stop();
    }

    #[tokio::test]
    async fn a_failed_switch_reconnects_and_recovers_by_itself() {
        let selected = Arc::new(Mutex::new(json!({ "id": "c1", "voice_states": [member(A)] })));
        let failures = Arc::new(Mutex::new(1));
        let left = failures.clone();
        let f = fake::start(discord(&selected).on("SUBSCRIBE", move |m, p| {
            let mut left = left.lock().unwrap();
            if m["args"]["channel_id"] == "c2" && *left > 0 {
                *left -= 1;
                return p.fail(m, 1000, "Unknown Error");
            }
            p.reply(m, json!({}));
        }));
        let dir = tempfile::tempdir().unwrap();
        login(&dir);
        let h = spawn(opts(&dir, vec![f.pipe.clone()], 50));
        let (statuses, _) = record(&h);
        wait_for(|| h.status().state == "ready").await;
        *selected.lock().unwrap() = json!({ "id": "c2", "voice_states": [member(B)] });
        f.peer().dispatch("VOICE_CHANNEL_SELECT", json!({ "channel_id": "c2" }));
        wait_for(|| h.status().state == "ready" && h.snapshot()["channel"]["id"] == "c2").await;
        assert_eq!(people(&h.snapshot()), [B]);
        assert_eq!(f.handshakes(), 2);
        assert!(statuses.lock().unwrap().iter().any(|s| s.state == "error"));
        assert_eq!(f.count("AUTHORIZE"), 0);
        h.stop();
    }

    #[tokio::test]
    async fn lost_events_are_caught_up_and_a_dropped_call_silences_everyone() {
        let selected = Arc::new(Mutex::new(json!({ "id": "c1", "voice_states": [member(A)] })));
        let f = fake::start(discord(&selected));
        let dir = tempfile::tempdir().unwrap();
        login(&dir);
        let mut o = opts(&dir, vec![f.pipe.clone()], 50);
        o.resync = Duration::from_millis(60);
        let h = spawn(o);
        wait_for(|| h.status().state == "ready").await;
        f.peer().dispatch("SPEAKING_START", json!({ "user_id": A, "channel_id": "c1" }));
        wait_for(|| h.snapshot()["members"][0]["speaking"] == true).await;
        *selected.lock().unwrap() = json!({ "id": "c1", "voice_states": [member(A), member(B)] }); // no event
        wait_for(|| people(&h.snapshot()) == [A, B]).await;
        assert_eq!(h.snapshot()["members"][0]["speaking"], true, "a reading doesn't interrupt who talks");
        f.peer().dispatch("VOICE_CONNECTION_STATUS", json!({ "state": "VOICE_CONNECTED" }));
        f.peer().dispatch("VOICE_CONNECTION_STATUS", json!({ "state": "DISCONNECTED" }));
        wait_for(|| h.snapshot()["members"][0]["speaking"] == false).await;
        *selected.lock().unwrap() = json!({ "id": "c9", "voice_states": [member(B)] }); // moved, no event
        wait_for(|| h.snapshot()["channel"]["id"] == "c9").await;
        h.stop();
    }

    #[tokio::test]
    async fn losing_discord_keeps_people_for_a_moment_then_clears_and_comes_back() {
        let selected = Arc::new(Mutex::new(json!({ "id": "c1", "voice_states": [member(A)] })));
        let f = fake::start(discord(&selected));
        let dir = tempfile::tempdir().unwrap();
        login(&dir);
        let h = spawn(opts(&dir, vec![f.pipe.clone()], 400));
        wait_for(|| h.status().state == "ready").await;
        f.peer().dispatch("SPEAKING_START", json!({ "user_id": A, "channel_id": "c1" }));
        wait_for(|| h.snapshot()["members"][0]["speaking"] == true).await;
        f.peer().close();
        wait_for(|| h.status().state == "discord_closed").await;
        assert_eq!((people(&h.snapshot()), h.snapshot()["members"][0]["speaking"].clone()), (vec![A.to_string()], json!(false)));
        wait_for(|| h.snapshot()["channel"].is_null()).await;
        wait_for(|| h.status().state == "ready").await;
        assert_eq!(people(&h.snapshot()), [A]);
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(people(&h.snapshot()), [A], "an old clear never wipes the new call");
        h.stop();
    }

    #[tokio::test]
    async fn discord_refusing_the_client_id_is_not_reported_as_discord_closed() {
        let mut handlers = Handlers::default();
        handlers.handshake = Some(Arc::new(|_, p| p.send(2, json!({ "code": 4000, "message": "Invalid Client ID" }))));
        let f = fake::start(handlers);
        let dir = tempfile::tempdir().unwrap();
        login(&dir);
        let h = spawn(opts(&dir, vec![f.pipe.clone()], 40));
        wait_for(|| h.status().state == "error").await;
        assert!(h.status().message.contains("(4000): Invalid Client ID"), "{}", h.status().message);
        h.stop();
    }

    #[tokio::test]
    async fn repeated_failures_wait_longer_and_a_nudge_does_not_hurry_them() {
        let mut handlers = Handlers::default();
        handlers.handshake = Some(Arc::new(|_, p| p.close()));
        let f = fake::start(handlers);
        let dir = tempfile::tempdir().unwrap();
        login(&dir);
        let h = spawn(opts(&dir, vec![f.pipe.clone()], 40)); // waits 40, 80, 160, 320...
        let until = tokio::time::Instant::now() + Duration::from_millis(500);
        while tokio::time::Instant::now() < until {
            h.nudge();
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!((2..=5).contains(&f.handshakes()), "{} connections", f.handshakes());
        h.stop();
    }

    #[tokio::test]
    async fn a_refused_login_is_renewed_on_a_new_connection_without_a_popup() {
        let f = fake::start(
            Handlers::default()
                .on("AUTHENTICATE", |m, p| if m["args"]["access_token"] == "new" { p.reply(m, json!({})) } else { p.fail(m, 4009, "Invalid OAuth2 access token") })
                .on("GET_SELECTED_VOICE_CHANNEL", |m, p| p.reply(m, Value::Null)),
        );
        let dir = tempfile::tempdir().unwrap();
        login(&dir);
        let mut o = opts(&dir, vec![f.pipe.clone()], 50);
        o.fetch = Arc::new(|_| Box::pin(async { Ok((200, json!({ "access_token": "new", "refresh_token": "r2", "expires_in": 1000 }))) }));
        let h = spawn(o);
        wait_for(|| h.status().state == "ready").await;
        assert_eq!((f.handshakes(), f.count("AUTHENTICATE"), f.count("AUTHORIZE")), (2, 2, 0));
        h.stop();
    }

    #[tokio::test]
    async fn logging_out_stays_out_until_asked_to_connect() {
        let f = fake::start(Handlers::default().on("GET_SELECTED_VOICE_CHANNEL", |m, p| p.reply(m, Value::Null)));
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("secrets.json"), json!({ "clientSecret": "s", "loggedOut": true }).to_string()).unwrap();
        let h = spawn(opts(&dir, vec![f.pipe.clone()], 20));
        wait_for(|| h.status().state == "logged_out").await;
        h.nudge();
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!((f.handshakes(), f.count("AUTHORIZE")), (1, 0));
        SecretStore::new(dir.path()).update(|s| drop(s.remove("loggedOut"))).unwrap();
        h.restart(None);
        wait_for(|| f.count("AUTHORIZE") == 1).await;
        h.stop();
    }

    #[tokio::test]
    async fn restart_with_a_new_client_id_reconnects_with_it() {
        let f = fake::start(Handlers::default().on("AUTHENTICATE", |m, p| p.reply(m, json!({}))).on("GET_SELECTED_VOICE_CHANNEL", |m, p| p.reply(m, Value::Null)));
        let dir = tempfile::tempdir().unwrap();
        let secrets = json!({ "clientSecret": "s", "token": { "accessToken": "t", "expiresAt": now_ms() + 1_000_000_000 } });
        std::fs::write(dir.path().join("secrets.json"), secrets.to_string()).unwrap();
        let h = spawn(opts(&dir, vec![f.pipe.clone()], 50));
        wait_for(|| h.status().state == "ready").await;
        h.restart(Some("999999999999999999".into()));
        wait_for(|| f.handshakes() == 2 && h.status().state == "ready").await;
        let ids: Vec<Value> = f.received.lock().unwrap().iter().filter(|(op, _)| *op == 0).map(|(_, m)| m["client_id"].clone()).collect();
        assert_eq!(ids, vec![json!(CLIENT), json!("999999999999999999")]);
        h.stop();
    }
}
