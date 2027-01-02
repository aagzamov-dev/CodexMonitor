use crate::session_views::{session_label, target_label, SessionViews};
use std::{
    collections::HashMap,
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use futures_util::future::{select, Either};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{mpsc, oneshot, Mutex, RwLock, RwLockReadGuard},
    time::timeout,
};

const BROKER_VERSION: u64 = 1;
const BROKER_FRAME_LIMIT: usize = 16 * 1024;
const CHAT_FRAME_LIMIT: usize = 1024 * 1024;
const CONNECTION_TIMEOUT: Duration = Duration::from_secs(30);
const PAIRING_TIMEOUT: Duration = CONNECTION_TIMEOUT;
// rcodex waits up to 10 minutes for the browser, then closes its listener.
const AUTHORIZATION_TIMEOUT: Duration = Duration::from_secs(11 * 60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(90);
const PIPE_TIMEOUT: Duration = Duration::from_secs(10);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);
const DISCONNECTED: &str = "Codex Remote disconnected. Reconnect to continue.";
const AUTHORIZE_FIRST: &str = "Authorize this Mac in your browser before pairing.";
const AUTHORIZATION_TIMEOUT_MESSAGE: &str =
    "Codex Remote authorization timed out. Try again and complete the browser prompt.";
const AUTHORIZATION_FAILED: &str =
    "Codex Remote authorization failed. Check the browser for details before retrying.";

#[derive(Default)]
pub(crate) struct PairedSessions {
    sessions: Mutex<HashMap<String, Arc<Mutex<Option<Client>>>>>,
    authorization: Mutex<()>,
    resolve: Mutex<()>,
    restart_gate: Arc<RwLock<()>>,
    transfers: files::Transfers,
    profiles: Mutex<HashMap<String, RemoteProfile>>,
}

impl PairedSessions {
    pub(crate) fn begin_work(&self) -> Result<RwLockReadGuard<'_, ()>, String> {
        self.restart_gate
            .try_read()
            .map_err(|_| "Monitor is preparing to restart.".into())
    }

    #[cfg(desktop)]
    pub(crate) fn try_prepare_restart(&self) -> Result<tokio::sync::OwnedRwLockWriteGuard<()>, String> {
        self.restart_gate
            .clone()
            .try_write_owned()
            .map_err(|_| "Wait for remote connections, transfers or actions to finish before restarting.".into())
    }

    #[cfg(desktop)]
    pub(crate) fn is_paired_window(label: &str) -> bool {
        label.starts_with("paired-")
    }

    async fn host(&self, environment_id: &str) -> Arc<Mutex<Option<Client>>> {
        self.sessions
            .lock()
            .await
            .entry(environment_id.into())
            .or_default()
            .clone()
    }
}

#[derive(Deserialize, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PairedHost {
    #[serde(alias = "id")]
    environment_id: String,
    #[serde(alias = "label")]
    name: String,
    online: bool,
}

#[cfg(desktop)]
#[derive(Deserialize, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PairedRestartHost {
    scope: String,
    #[serde(flatten)]
    host: PairedHost,
}

#[cfg(desktop)]
impl PairedRestartHost {
    pub(crate) fn matches_label(&self, label: &str) -> bool {
        let environment_id = &self.host.environment_id;
        profile::valid_scope(&self.scope)
            && validate_environment_id(environment_id).is_ok()
            && window_label(&self.scope, environment_id) == target_label(label)
    }
}

pub(crate) mod profile;
use profile::{RemoteProfile, checked_profile};


#[tauri::command]
pub(crate) async fn paired_is_authorized(
    window: tauri::Webview,
    state: State<'_, PairedSessions>,
    scope: String,
) -> Result<bool, String> {
    Ok(checked_profile(&window, &state, &scope).await?.enrolled())
}

#[tauri::command]
pub(crate) async fn paired_authorize(
    window: tauri::Webview,
    state: State<'_, PairedSessions>,
    scope: String,
) -> Result<(), String> {
    let _authorization = state.authorization.try_lock().map_err(|_| "A Remote authorization is already in progress.")?;
    let profile = checked_profile(&window, &state, &scope).await?;
    if !profile.enrolled() {
        run_authorization(profile.command("monitor-enroll")?, AUTHORIZATION_TIMEOUT).await?;
    }
    if !profile.enrolled() {
        return Err("The Codex Remote helper did not save its authorization.".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn paired_hosts(
    window: tauri::Webview,
    state: State<'_, PairedSessions>,
    scope: String,
) -> Result<Vec<PairedHost>, String> {
    let profile = checked_profile(&window, &state, &scope).await?;
    if !profile.enrolled() {
        return Ok(Vec::new());
    }
    Broker::start(profile.command("monitor-broker")?).await?.hosts("list_hosts", None).await
}

#[tauri::command]
pub(crate) async fn paired_pair(
    window: tauri::Webview,
    state: State<'_, PairedSessions>,
    scope: String,
    code: String,
) -> Result<Vec<PairedHost>, String> {
    let code = normalize_pairing_code(&code)?;
    let profile = checked_profile(&window, &state, &scope).await?;
    if !profile.enrolled() {
        return Err(AUTHORIZE_FIRST.into());
    }
    Broker::start(profile.command("monitor-broker")?).await?.hosts("pair", Some(code)).await
}

fn window_label(scope: &str, host: &str) -> String {
    use std::fmt::Write;
    let mut label = format!("paired-{scope}-");
    for byte in host.bytes() {
        let _ = write!(label, "{byte:02x}");
    }
    label
}

#[tauri::command]
pub(crate) async fn paired_window(
    app: AppHandle,
    window: tauri::Webview,
    host: PairedHost,
    scope: String,
    keep_current: bool,
    hidden: Option<bool>,
) -> Result<(), String> {
    // Include opening the broker, excluding time spent in the main window.
    let startup_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_millis());
    validate_environment_id(&host.environment_id)?;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, window, scope, keep_current, hidden, startup_ms);
        Err("Codex Remote requires macOS.".into())
    }
    #[cfg(target_os = "macos")]
    {
        let sessions = app.state::<PairedSessions>();
        let _active = sessions.begin_work()?;
        let views = app.state::<SessionViews>();
        let _creating = views.switching.lock().await;
        let profile = checked_profile(&window, &sessions, &scope).await?;
        let account = crate::session_views::account_for(&window)?;
        let label = session_label(
            &window_label(&scope, &host.environment_id),
            window.window().label(),
            keep_current,
        );
        let fresh = app.get_webview(&label).is_none();
        open_host(
            app.clone(),
            &sessions,
            &profile,
            host.environment_id.clone(),
            label.clone(),
        )
        .await?;
        if fresh {
            sessions
                .profiles
                .lock()
                .await
                .insert(label.clone(), profile);
        }
        let result = async {
            if fresh {
                checked_profile(&window, &sessions, &scope).await?;
                window_client(&sessions, &label, &host.environment_id).await?.prefetch_indexes().await;
            }
            let connected_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                .ok().map(|duration| duration.as_millis());
            let data = json!({"owner": if keep_current { label.clone() } else { window.window().label().to_string() }, "startupMs": startup_ms, "connectedMs": connected_ms, "scope": scope, "environmentId": host.environment_id, "name": host.name, "online": host.online});
            let settings = app.state::<crate::state::AppState>().app_settings.lock().await.clone();
            crate::session_views::present(&window, label.clone(), settings, account, &host.name,
                format!("window.__PAIRED_HOST__ = {data};"), keep_current, hidden).await
        }.await;
        if result.is_err() && fresh && app.get_webview(&label).is_none() {
            release_view(&sessions, &label).await;
        }
        result
    }
}

pub(crate) async fn release_view(sessions: &PairedSessions, label: &str) {
    sessions.profiles.lock().await.remove(label);
    sessions.transfers.remove(label).await;
    close_host(sessions, label).await;
}

#[tauri::command]
pub(crate) async fn paired_return(window: tauri::Webview, disconnect: bool) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, disconnect);
        Err("Codex Remote requires macOS.".into())
    }
    #[cfg(target_os = "macos")]
    {
        if !window.label().starts_with("paired-") {
            return Err(DISCONNECTED.into());
        }
        let sessions = window.state::<PairedSessions>();
        let _active = sessions.begin_work()?;
        if disconnect
            && window.window().label() == window.label()
            && window.window().webviews().len() == 1
        {
            return window.window().close().map_err(|e| e.to_string());
        }
        crate::session_views::show_machine(&window, None, None, false).await?;
        if disconnect {
            if window.window().label() != window.label() {
                window.close().map_err(|e| e.to_string())?;
                window.state::<SessionViews>().forget(window.label());
                release_view(&sessions, window.label()).await;
            } else {
                close_host(&sessions, window.label()).await;
            }
        }
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn paired_open(
    app: AppHandle,
    window: tauri::Webview,
    state: State<'_, PairedSessions>,
    environment_id: String,
    scope: String,
    new_window: Option<bool>,
) -> Result<(), String> {
    let _active = state.begin_work()?;
    let profile = checked_profile(&window, &state, &scope).await?;
    let target = window_label(&scope, &environment_id);
    let label = session_label(
        &target,
        window.window().label(),
        new_window.unwrap_or(false),
    );
    open_host(app.clone(), &state, &profile, environment_id, label.clone()).await?;
    if let Err(error) = checked_profile(&window, &state, &scope).await {
        close_unclaimed(&app, &state, &label).await;
        return Err(error);
    }
    Ok(())
}

async fn open_host(
    app: AppHandle,
    state: &PairedSessions,
    profile: &RemoteProfile,
    environment_id: String,
    target: String,
) -> Result<(), String> {
    validate_environment_id(&environment_id)?;
    let slot = state.host(&target).await;
    let mut client = slot.lock().await;
    if client.as_ref().is_some_and(|client| !client.tx.is_closed()) {
        return Ok(());
    }

    if !profile.enrolled() {
        return Err("Pair this Mac with the remote computer first.".into());
    }

    let host = environment_id.clone();

    *client = Some(
        Broker::start(profile.command("monitor-broker")?)
            .await?
            .open(&environment_id, move |method, params| {
                let _ = app.emit_to(
                    target.as_str(),
                    "paired-event",
                    json!({ "environmentId": host, "method": method, "params": params }),
                );
            })
            .await?,
    );
    Ok(())
}

#[tauri::command]
pub(crate) async fn paired_request(
    window: tauri::Webview,
    state: State<'_, PairedSessions>,
    environment_id: String,
    method: String,
    params: Value,
) -> Result<Value, String> {
    validate_environment_id(&environment_id)?;
    validate_method(&method)?;
    if !params.is_object() {
        return Err("Expected a Codex request with object parameters.".into());
    }
    let _active = if matches!(
        method.as_str(),
        "turn/start"
            | "turn/steer"
            | "thread/start"
            | "thread/compact/start"
            | "thread/archive"
            | "thread/name/set"
            | "thread/fork"
    ) {
        Some(state.begin_work()?)
    } else {
        None
    };
    let client = window_client(&state, window.label(), &environment_id).await?;
    let _priority = if method.starts_with("thread/") || method.starts_with("turn/") {
        Some(state.transfers.chat(window.label()).await)
    } else {
        None
    };
    if matches!(method.as_str(), "project/list" | "thread/list") {
        if let Some(result) = client.take_index(&method, &params).await {
            return result;
        }
    }
    client.request(&method, params).await
}

#[tauri::command]
pub(crate) async fn paired_close(
    window: tauri::Webview,
    state: State<'_, PairedSessions>,
    environment_id: String,
    scope: String,
    new_window: Option<bool>,
) -> Result<(), String> {
    validate_environment_id(&environment_id)?;
    let target = window_label(&scope, &environment_id);
    let label = session_label(
        &target,
        window.window().label(),
        new_window.unwrap_or(false),
    );
    if window.label() == label {
        close_host(&state, &label).await;
    } else if profile::valid_scope(&scope) {
        close_unclaimed(window.app_handle(), &state, &label).await;
    }
    Ok(())
}

async fn close_unclaimed(app: &AppHandle, state: &PairedSessions, label: &str) {
    let views = app.state::<SessionViews>();
    let _creating = views.switching.lock().await;
    #[cfg(target_os = "macos")]
    if app.get_webview(label).is_some() {
        return;
    }
    close_host(state, label).await;
}

async fn close_host(state: &PairedSessions, label: &str) {
    let slot = state.sessions.lock().await.remove(label);
    if let Some(slot) = slot {
        if let Some(client) = slot.lock().await.take() {
            client.close().await;
        }
    }
}

async fn window_client(state: &PairedSessions, label: &str, environment_id: &str) -> Result<Client, String> {
    let profiles = state.profiles.lock().await;
    let profile = profiles.get(label).ok_or(DISCONNECTED)?;
    if target_label(label) != window_label(&profile.scope, environment_id) {
        return Err(DISCONNECTED.into());
    }
    drop(profiles);
    let slot = state.host(label).await;
    let client = slot.lock().await.clone().ok_or(DISCONNECTED)?;
    Ok(client)
}

mod git;
pub(crate) mod files;
#[tauri::command]
pub(crate) async fn paired_git(
    window: tauri::Webview,
    state: State<'_, PairedSessions>,
    environment_id: String,
    cwd: String,
    operation: String,
    value: Option<String>,
    exact_root: Option<bool>,
) -> Result<String, String> {
    validate_environment_id(&environment_id)?;
    let _active = if matches!(
        operation.as_str(),
        "create" | "openRemote" | "checkout" | "fetch" | "pull" | "worktree"
            | "stage" | "unstage" | "unstageAll" | "stageAll" | "commit" | "push"
    ) {
        Some(state.begin_work()?)
    } else {
        None
    };
    let client = window_client(&state, window.label(), &environment_id).await?;
    // Don't queue a branch switch behind a slow network operation or vice versa.
    let _guard = if matches!(operation.as_str(), "checkout" | "create" | "openRemote" | "pull" | "push") {
        Some(client.branch_operation.try_lock().map_err(|_| "A branch operation is already in progress on this computer.")?)
    } else { None };
    git::run(&client, &cwd, &operation, value.as_deref(), exact_root.unwrap_or(false)).await
}

fn validate_environment_id(environment_id: &str) -> Result<(), String> {
    if environment_id.is_empty()
        || environment_id.len() > 128
        || environment_id
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("Invalid Codex Remote computer ID.".into());
    }
    Ok(())
}

fn validate_method(method: &str) -> Result<(), String> {
    match method {
        "thread/unsubscribe" | "thread/archive" | "thread/name/set" | "thread/fork"
        | "turn/steer" | "thread/compact/start" | "collaborationMode/list" | "skills/list"
        | "account/rateLimits/read" | "account/read" | "config/read" | "experimentalFeature/list"
        | "project/list" | "fs/readFile" | "fs/getMetadata" | "thread/list" | "thread/read" | "thread/resume" | "thread/start" | "thread/turns/list"
        | "thread/items/list" | "turn/start" | "turn/interrupt" | "model/list" => Ok(()),
        _ => Err("That operation is unavailable with Codex Remote pairing.".into()),
    }
}

fn normalize_pairing_code(code: &str) -> Result<String, String> {
    let compact: String = code
        .chars()
        .filter(|c| !c.is_ascii_whitespace() && *c != '-')
        .collect();
    if compact.len() != 8 || !compact.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("Enter the eight-character pairing code from the remote computer.".into());
    }
    Ok(format!("{}-{}", &compact[..4], &compact[4..]).to_ascii_uppercase())
}

fn helper_command(operation: &str) -> Result<Command, String> {
    if !cfg!(target_os = "macos") {
        return Err("Codex Remote pairing is currently available on macOS.".into());
    }

    let current_exe =
        std::env::current_exe().map_err(|_| "Could not find the Codex Monitor executable.")?;
    let executable_dir = current_exe
        .parent()
        .ok_or("Could not find the Codex Monitor executable directory.")?;
    let mut candidates = vec![executable_dir.join("rcodex")];
    if let Some(contents) = executable_dir.parent() {
        candidates.push(contents.join("Resources/rcodex"));
    }
    let path = candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or("Codex Remote helper is missing. Use a Codex Monitor build that includes rcodex.")?;
    let mut command = Command::new(path);
    command.arg(operation);
    if let Some(path) = crate::backend::app_server::build_codex_path_env(None) {
        command.env("PATH", path);
    }
    Ok(command)
}

async fn run_authorization(mut command: Command, deadline: Duration) -> Result<(), String> {
    let mut child = command
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "Could not start the Codex Remote helper.")?;
    let stderr = child.stderr.take().ok_or(AUTHORIZATION_FAILED)?;
    let result = timeout(deadline, async {
        let mut details = Vec::new();
        stderr
            .take(BROKER_FRAME_LIMIT as u64 + 1)
            .read_to_end(&mut details)
            .await
            .map_err(|_| AUTHORIZATION_FAILED)?;
        if details.len() > BROKER_FRAME_LIMIT {
            return Err(AUTHORIZATION_FAILED);
        }
        let status = child.wait().await.map_err(|_| AUTHORIZATION_FAILED)?;
        if status.success() {
            Ok(())
        } else {
            Err(authorization_error(&String::from_utf8_lossy(&details)))
        }
    })
    .await
    .map_err(|_| AUTHORIZATION_TIMEOUT_MESSAGE)?;
    result.map_err(String::from)
}

fn authorization_error(details: &str) -> &'static str {
    // Diagnostics can contain local paths or sensitive data. Only send fixed messages to the UI.
    if details.contains("timed out waiting for remote-control authorization") {
        AUTHORIZATION_TIMEOUT_MESSAGE
    } else if details.contains("authorization failed: access_denied")
        || details.contains("remote-control request failed (403")
        || details.contains("authorization exchange failed (403")
    {
        "OpenAI denied Codex Remote authorization. Confirm your account and workspace in the browser. If OpenAI says the account is ineligible, check with your workspace admin or OpenAI support."
    } else if details.contains("belongs to a different account")
        || details.contains("does not match the current ChatGPT account")
        || details.contains("auth account ID does not match")
    {
        "The ChatGPT account or workspace differs from the Codex CLI sign-in. Use the same account and workspace, then retry authorization."
    } else if details.contains("Codex auth file")
        || details.contains("Codex CLI ChatGPT subscription authentication")
        || details.contains("remote-control request failed (401")
    {
        "Check that Codex CLI is signed in with ChatGPT and can read its local authentication file."
    } else if details.contains("callback ports 1455 and 1457 are both in use") {
        "The Codex sign-in ports are busy. Finish other Codex sign-in attempts and try again."
    } else {
        AUTHORIZATION_FAILED
    }
}

struct Broker {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    frame: Vec<u8>,
}

impl Broker {
    async fn start(mut command: Command) -> Result<Self, String> {
        let mut child = command
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Could not start the Codex Remote helper.")?;
        let input = child.stdin.take().ok_or(DISCONNECTED)?;
        let output = BufReader::new(child.stdout.take().ok_or(DISCONNECTED)?);
        let mut broker = Self {
            child,
            input,
            output,
            frame: Vec::new(),
        };
        let handshake = broker
            .exchange(
                json!({
                    "version": BROKER_VERSION, "id": 1, "type": "handshake",
                    "minimumVersion": BROKER_VERSION, "maximumVersion": BROKER_VERSION,
                }),
                CONNECTION_TIMEOUT,
            )
            .await?;
        let compatible = ["list_hosts", "pair", "open_app_server"]
            .iter()
            .all(|name| {
                handshake["capabilities"]
                    .as_array()
                    .is_some_and(|entries| entries.iter().any(|entry| entry == name))
            });
        if handshake["type"] != "handshake" || !compatible {
            return Err("The installed Codex Remote helper is incompatible.".into());
        }
        Ok(broker)
    }

    async fn exchange(&mut self, request: Value, deadline: Duration) -> Result<Value, String> {
        let response = timeout(deadline, async {
            self.write(&request, BROKER_FRAME_LIMIT).await?;
            self.read(BROKER_FRAME_LIMIT).await
        })
        .await
        .map_err(|_| "Codex Remote did not respond before the connection timed out.")??;
        if response["id"] != request["id"] || response["version"] != BROKER_VERSION {
            return Err("Unexpected reply from the Codex Remote helper.".into());
        }
        if response["type"] == "error" {
            return Err(broker_error(response["code"].as_str(), request["type"] == "pair").into());
        }
        Ok(response)
    }

    async fn hosts(
        &mut self,
        operation: &str,
        code: Option<String>,
    ) -> Result<Vec<PairedHost>, String> {
        let mut request = json!({ "version": BROKER_VERSION, "id": 2, "type": operation });
        let (expected, deadline) = if let Some(code) = code {
            request["pairingCode"] = Value::String(code);
            ("paired", PAIRING_TIMEOUT)
        } else {
            ("hosts", CONNECTION_TIMEOUT)
        };
        let response = self.exchange(request, deadline).await?;
        if response["type"] != expected {
            return Err("Unexpected reply from the Codex Remote helper.".into());
        }
        serde_json::from_value(response["hosts"].clone())
            .map_err(|_| "The Codex Remote helper returned an invalid computer list.".into())
    }

    async fn open(
        mut self,
        environment_id: &str,
        emit: impl Fn(String, Value) + Send + 'static,
    ) -> Result<Client, String> {
        let response = self.exchange(
            json!({ "version": BROKER_VERSION, "id": 2, "type": "open_app_server", "environmentId": environment_id }),
            CONNECTION_TIMEOUT,
        ).await?;
        if response["type"] != "ready" || response["environmentId"] != environment_id {
            return Err("The Codex Remote helper did not open the requested computer.".into());
        }

        let (tx, rx) = mpsc::channel(32);
        let (retire, retired) = mpsc::channel(1);
        let client = Client {
            tx,
            retire,
            branch_operation: Arc::default(),
            startup: Default::default(),
        };
        tauri::async_runtime::spawn(self.serve(rx, retired, emit));
        let initialized = client
            .request(
                "initialize",
                json!({
                    "clientInfo": {
                        "name": "codex_monitor",
                        "title": "Codex Monitor",
                        "version": env!("CARGO_PKG_VERSION"),
                    },
                    "capabilities": { "experimentalApi": true },
                }),
            )
            .await;
        if let Err(error) = initialized {
            client.close().await;
            return Err(error);
        }
        client.notify("initialized").await?;
        Ok(client)
    }

    async fn read(&mut self, limit: usize) -> Result<Value, String> {
        // read_until retains partial data in the buffer if select cancels the read.
        let remaining = (limit + 1).saturating_sub(self.frame.len());
        let size = (&mut self.output)
            .take(remaining as u64)
            .read_until(b'\n', &mut self.frame)
            .await
            .map_err(|_| DISCONNECTED)?;
        if size == 0 {
            return Err(DISCONNECTED.into());
        }
        if !self.frame.ends_with(b"\n") {
            return Err(
                "The Codex Remote message exceeded the size limit or was incomplete.".into(),
            );
        }
        let parsed = serde_json::from_slice(&self.frame);
        self.frame.clear();
        parsed.map_err(|_| "The Codex Remote helper sent an invalid message.".into())
    }

    async fn write(&mut self, value: &Value, limit: usize) -> Result<(), String> {
        let mut frame =
            serde_json::to_vec(value).map_err(|_| "Could not encode the Codex Remote request.")?;
        if frame.len() > limit {
            return Err("The Codex Remote request is too large.".into());
        }
        frame.push(b'\n');
        timeout(PIPE_TIMEOUT, self.input.write_all(&frame))
            .await
            .map_err(|_| DISCONNECTED)?
            .map_err(|_| DISCONNECTED.into())
    }

    async fn serve(
        mut self,
        mut requests: mpsc::Receiver<Operation>,
        mut retired: mpsc::Receiver<()>,
        emit: impl Fn(String, Value),
    ) {
        let mut next_id = 1;
        let mut pending: HashMap<u64, Reply> = HashMap::new();
        let close_reply = loop {
            let next = {
                // A stalled session must stop accepting work before recovery opens its replacement.
                let stop = std::pin::pin!(retired.recv());
                let frame = std::pin::pin!(self.read(CHAT_FRAME_LIMIT));
                let operation = std::pin::pin!(requests.recv());
                match select(stop, select(frame, operation)).await {
                    Either::Left(_) => break None,
                    Either::Right((Either::Left((frame, _)), _)) => Either::Left(frame),
                    Either::Right((Either::Right((operation, _)), _)) => Either::Right(operation),
                }
            };
            match next {
                Either::Right(operation) => match operation {
                    Some(Operation::Request {
                        method,
                        params,
                        reply,
                    }) => {
                        if reply.is_closed() {
                            continue;
                        }
                        pending.retain(|_, reply| !reply.is_closed());
                        let id = next_id;
                        next_id += 1;
                        let request = json!({ "id": id, "method": method, "params": params });
                        if let Err(error) = self.write(&request, CHAT_FRAME_LIMIT).await {
                            let _ = reply.send(Err(error));
                            break None;
                        }
                        pending.insert(id, reply);
                    }
                    Some(Operation::Notification { method, reply }) => {
                        let result = self
                            .write(&json!({ "method": method }), CHAT_FRAME_LIMIT)
                            .await;
                        let failed = result.is_err();
                        let _ = reply.send(result.map(|()| Value::Null));
                        if failed {
                            break None;
                        }
                    }
                    Some(Operation::Close(reply)) => break Some(reply),
                    None => break None,
                },
                Either::Left(frame) => {
                    let Ok(mut message) = frame else {
                        break None;
                    };
                    match (message["method"].as_str(), message.get("id")) {
                        (Some(method), Some(id)) => {
                            let reply = reject_server_request(method, id);
                            if self.write(&reply, CHAT_FRAME_LIMIT).await.is_err() {
                                break None;
                            }
                            if reply.get("result").is_some() {
                                emit("approval/declined".into(), json!({ "method": method }));
                            }
                        }
                        (Some(method), None) => emit(method.into(), message["params"].take()),
                        (None, Some(id)) => {
                            if let Some(reply) = id.as_u64().and_then(|id| pending.remove(&id)) {
                                let _ = reply.send(app_response(&mut message));
                            }
                        }
                        _ => {}
                    }
                }
            }
        };
        drop(requests);
        drop(pending);
        if close_reply.is_none() {
            emit("connection/closed".into(), Value::Null);
        }
        // EOF lets rcodex notify the relay that this client closed.
        drop(self.input);
        if timeout(CLOSE_TIMEOUT, self.child.wait()).await.is_err() {
            let _ = self.child.start_kill();
        }
        if let Some(reply) = close_reply {
            let _ = reply.send(());
        }
    }
}

type Reply = oneshot::Sender<Result<Value, String>>;

enum Operation {
    Request {
        method: String,
        params: Value,
        reply: Reply,
    },
    Notification {
        method: String,
        reply: Reply,
    },
    Close(oneshot::Sender<()>),
}

struct StartupIndex {
    method: &'static str,
    params: Value,
    started: std::time::Instant,
    result: tauri::async_runtime::JoinHandle<Result<Value, String>>,
}

#[derive(Clone)]
struct Client {
    startup: Arc<Mutex<Vec<StartupIndex>>>,
    tx: mpsc::Sender<Operation>,
    retire: mpsc::Sender<()>,
    branch_operation: Arc<Mutex<()>>,
}

fn request_timeout(method: &str, params: &Value) -> Duration {
    match method {
        "initialize" | "project/list" | "thread/list" | "thread/resume"
        | "thread/read" | "thread/turns/list" => CONNECTION_TIMEOUT,
        // Git status and other short reads have a 12s host budget. Allow extra relay time.
        "command/exec" if params["timeoutMs"].as_u64().is_some_and(|ms| ms <= 12_000) => {
            CONNECTION_TIMEOUT
        }
        _ => REQUEST_TIMEOUT,
    }
}

impl Client {
    // Overlap the two read-only pairedAdapter discovery calls with webview creation.
    // A different query or a reconnected client always makes its own request.
    async fn prefetch_indexes(&self) {
        let mut indexes = self.startup.lock().await;
        for (method, params) in [
            ("project/list", json!({"cursor": null})),
            ("thread/list", json!({
                "cursor": null, "limit": 40, "sortKey": "updated_at",
                "sourceKinds": ["cli", "vscode", "appServer", "subAgentReview",
                    "subAgentCompact", "subAgentThreadSpawn", "unknown"],
                "archived": false, "useStateDbOnly": true
            })),
        ] {
            let client = self.clone();
            let query = params.clone();
            indexes.push(StartupIndex {
                method,
                params,
                started: std::time::Instant::now(),
                result: tauri::async_runtime::spawn(async move {
                    client.request(method, query).await
                }),
            });
        }
    }

    async fn take_index(&self, method: &str, params: &Value) -> Option<Result<Value, String>> {
        let index = {
            let mut indexes = self.startup.lock().await;
            indexes.retain(|i| i.started.elapsed() < Duration::from_secs(5));
            let position = indexes.iter().position(|i| i.method == method && i.params == *params)?;
            indexes.swap_remove(position)
        };
        index.result.await.ok()
    }

    async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        let (reply, receiver) = oneshot::channel();
        let deadline = request_timeout(method, &params);
        self.exchange(
            method,
            Operation::Request {
                method: method.into(),
                params,
                reply,
            },
            receiver,
            deadline,
        )
        .await
    }

    async fn notify(&self, method: &str) -> Result<(), String> {
        let (reply, receiver) = oneshot::channel();
        self.exchange(
            method,
            Operation::Notification {
                method: method.into(),
                reply,
            },
            receiver,
            CONNECTION_TIMEOUT,
        )
        .await?;
        Ok(())
    }

    async fn exchange(
        &self,
        method: &str,
        operation: Operation,
        receiver: oneshot::Receiver<Result<Value, String>>,
        deadline: Duration,
    ) -> Result<Value, String> {
        timeout(deadline, async {
            self.tx.send(operation).await.map_err(|_| DISCONNECTED)?;
            receiver.await.map_err(|_| DISCONNECTED)?
        })
        .await
        .map_err(|_| {
            // Long-running commands can outlive their caller on a healthy chat connection.
            if deadline < REQUEST_TIMEOUT {
                let _ = self.retire.try_send(());
            }
            format!("Codex Remote {method} timed out. Check the remote state before retrying.")
        })?
    }

    async fn close(self) {
        let (reply, receiver) = oneshot::channel();
        let _ = timeout(PIPE_TIMEOUT + CLOSE_TIMEOUT, async {
            if self.tx.send(Operation::Close(reply)).await.is_ok() {
                let _ = receiver.await;
            }
        })
        .await;
    }
}

fn reject_server_request(method: &str, id: &Value) -> Value {
    let result = match method {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
            json!({ "decision": "decline" })
        }
        "item/permissions/requestApproval" => json!({ "permissions": {}, "scope": "turn" }),
        "execCommandApproval" | "applyPatchApproval" => json!({
            "decision": { "denied": { "rejection": "Approval is unavailable in this Codex Remote client." } }
        }),
        _ => {
            return json!({
                "id": id,
                "error": { "code": -32601, "message": "This Codex Remote client does not support the request." }
            })
        }
    };
    json!({ "id": id, "result": result })
}

fn app_response(message: &mut Value) -> Result<Value, String> {
    if let Some(result) = message.get_mut("result") {
        return Ok(result.take());
    }
    if message["error"]["message"].as_str().is_some_and(|s| s.contains("already has an active writer")) {
        return Err("Thread already has an active writer".into());
    }
    let error = match message["error"]["code"].as_i64() {
        Some(-32601) => "This Codex version does not support that operation.",
        Some(-32602) => "The remote Codex rejected the request parameters.",
        _ => "The remote Codex could not complete that request.",
    };
    Err(error.into())
}

fn broker_error(code: Option<&str>, pairing: bool) -> &'static str {
    match code {
        Some("authentication_required") => "Sign in to the Codex CLI on this Mac and try again.",
        Some("enrollment_required") => "Authorize this Mac for Codex Remote in your browser and try again.",
        Some("incompatible_version") => "Codex Remote requires matching Codex versions on both computers. Check that the Codex CLI is installed and up to date on this Mac.",
        Some("host_not_found") => "This computer is no longer paired.",
        Some("host_offline") => "The paired computer is offline. Open Codex on that computer and try again.",
        Some("relay_unavailable") if pairing => "Could not pair. Generate a fresh code on the remote computer and try again.",
        _ => "The Codex Remote helper could not complete the request.",
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::mpsc as sync_mpsc;
    use tokio::process::Command;

    #[test]
    fn startup_index_is_one_shot_and_requires_exact_params() {
        tauri::async_runtime::block_on(async {
            let (tx, mut rx) = mpsc::channel(4);
            let client = Client {
                tx,
                retire: mpsc::channel(1).0,
                branch_operation: Default::default(),
                startup: Default::default(),
            };
            client.prefetch_indexes().await;
            for _ in 0..2 {
                let Some(Operation::Request { method, reply, .. }) = rx.recv().await else { panic!() };
                let _ = reply.send(Ok(json!(method)));
            }
            let params = json!({"cursor":null});
            assert!(client.take_index("project/list", &json!({"cursor":"next"})).await.is_none());
            assert_eq!(client.take_index("project/list", &params).await.unwrap().unwrap(), "project/list");
            assert!(client.take_index("project/list", &params).await.is_none());
            assert!(rx.try_recv().is_err());
        });
    }

    fn fake_broker() -> Command {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", r#"
            IFS= read -r line || exit 1
            case "$line" in *'"type":"handshake"'*) ;; *) exit 2 ;; esac
            printf '%s\n' '{"version":1,"id":1,"type":"handshake","capabilities":["pair","list_hosts","open_app_server"]}'
            IFS= read -r line || exit 1
            case "$line" in
              *'"type":"pair"'*)
                case "$line" in *'"pairingCode":"A123-B456"'*) ;; *) exit 2 ;; esac
                printf '%s\n' '{"version":1,"id":2,"type":"paired","hosts":[{"id":"office","label":"Office PC","online":true}]}'
                exit 0 ;;
              *'"type":"open_app_server"'*)
                printf '%s\n' '{"version":1,"id":2,"type":"ready","environmentId":"office"}' ;;
              *) exit 2 ;;
            esac
            IFS= read -r line || exit 1
            case "$line" in *'"method":"initialize"'*) ;; *) exit 2 ;; esac
            printf '%s\n' '{"id":1,"result":{}}'
            IFS= read -r line || exit 1
            case "$line" in *'"method":"initialized"'*) ;; *) exit 2 ;; esac
            IFS= read -r line || exit 1
            case "$line" in *'"method":"thread/list"'*) ;; *) exit 2 ;; esac
            printf '%s\n' '{"method":"thread/started","params":{"thread":{"id":"abc"}}}' '{"id":"approval-1","method":"item/commandExecution/requestApproval","params":{}}'
            IFS= read -r line || exit 1
            case "$line" in *'"decision":"decline"'*) ;; *) exit 2 ;; esac
            printf '%s\n' '{"id":2,"result":{"data":[{"id":"abc"}]}}'
            while IFS= read -r line; do :; done
        "#]);
        command
    }

    #[test]
    fn broker_pairs_over_stdin_and_normalizes_hosts() {
        tauri::async_runtime::block_on(async {
            let mut broker = Broker::start(fake_broker()).await.unwrap();
            let hosts = broker
                .hosts("pair", Some(normalize_pairing_code("a123 b456").unwrap()))
                .await
                .unwrap();
            assert_eq!(hosts[0].environment_id, "office");
            assert_eq!(hosts[0].name, "Office PC");
            assert!(hosts[0].online);
        });
    }

    #[test]
    fn app_server_initializes_routes_events_and_declines_approval() {
        tauri::async_runtime::block_on(async {
            let broker = Broker::start(fake_broker()).await.unwrap();
            let (event_tx, event_rx) = sync_mpsc::channel();
            let client = broker
                .open("office", move |method, params| {
                    let _ = event_tx.send((method, params));
                })
                .await
                .unwrap();
            let result = client.request("thread/list", json!({})).await.unwrap();
            assert_eq!(result["data"][0]["id"], "abc");
            let (method, params) = event_rx.try_recv().unwrap();
            assert_eq!(method, "thread/started");
            assert_eq!(params["thread"]["id"], "abc");
            client.close().await;
        });
    }

    #[test]
    fn recovery_reads_use_the_connection_deadline_and_writes_keep_their_budget() {
        for method in ["initialize", "project/list", "thread/list", "thread/resume", "thread/read", "thread/turns/list"] {
            assert_eq!(request_timeout(method, &json!({})), CONNECTION_TIMEOUT);
        }
        assert_eq!(
            request_timeout("command/exec", &json!({"timeoutMs": 12000})),
            CONNECTION_TIMEOUT
        );
        assert_eq!(
            request_timeout("command/exec", &json!({"timeoutMs": 60000})),
            REQUEST_TIMEOUT
        );
        for method in ["turn/start", "command/exec", "thread/start"] {
            assert_eq!(request_timeout(method, &json!({})), REQUEST_TIMEOUT);
        }
    }

    #[test]
    fn stalled_request_retires_the_broker_and_releases_other_callers() {
        tauri::async_runtime::block_on(async {
            let broker = Broker::start(fake_broker()).await.unwrap();
            let (events, mut received) = mpsc::unbounded_channel();
            let client = broker.open("office", move |method, _| {
                let _ = events.send(method);
            }).await.unwrap();
            client.request("thread/list", json!({})).await.unwrap();
            assert_eq!(received.recv().await.unwrap(), "thread/started");
            assert_eq!(received.recv().await.unwrap(), "approval/declined");
            let other = client.clone();
            let pending = tauri::async_runtime::spawn(async move {
                other.request("thread/read", json!({})).await
            });
            let (reply, receiver) = oneshot::channel();
            let error = client
                .exchange(
                    "thread/list",
                    Operation::Request {
                        method: "thread/list".into(),
                        params: json!({}),
                        reply,
                    },
                    receiver,
                    Duration::from_millis(50),
                )
                .await
                .unwrap_err();
            assert!(error.contains("thread/list"), "{error}");
            let closed = timeout(Duration::from_secs(1), received.recv()).await.unwrap();
            assert_eq!(closed.as_deref(), Some("connection/closed"));
            assert!(client.tx.is_closed());
            assert!(pending.await.unwrap().is_err());
        });
    }

    #[test]
    fn broker_reader_keeps_partial_frame_after_cancellation() {
        tauri::async_runtime::block_on(async {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", r#"
                IFS= read -r line || exit 1
                printf '%s\n%s' '{"version":1,"id":1,"type":"handshake","capabilities":["pair","list_hosts","open_app_server"]}' '{"method":"thread/started",'
                IFS= read -r line || exit 1
                printf '%s\n' '"params":{"thread":{"id":"abc"}}}'
            "#]);
            let mut broker = Broker::start(command).await.unwrap();
            assert!(
                timeout(Duration::from_millis(30), broker.read(BROKER_FRAME_LIMIT))
                    .await
                    .is_err()
            );
            broker
                .write(&json!({"continue": true}), BROKER_FRAME_LIMIT)
                .await
                .unwrap();
            let frame = broker.read(BROKER_FRAME_LIMIT).await.unwrap();
            assert_eq!(frame["method"], "thread/started");
            assert_eq!(frame["params"]["thread"]["id"], "abc");
        });
    }

    #[test]
    fn invalid_codes_and_unsupported_methods_are_rejected() {
        assert!(normalize_pairing_code("12345").is_err());
        assert!(normalize_pairing_code("a123 💻456").is_err());
        assert!(validate_method("command/exec").is_err());
        assert!(validate_method("thread/turns/list").is_ok());
    }

    #[test]
    fn code_pairing_does_not_wait_for_browser_authorization() {
        assert!(PAIRING_TIMEOUT <= CONNECTION_TIMEOUT);
    }

    #[test]
    fn authorization_reports_denial_and_account_mismatch_without_helper_details() {
        tauri::async_runtime::block_on(async {
            for (detail, expected) in [
                (
                    "remote-control authorization failed: access_denied",
                    "OpenAI denied",
                ),
                (
                    "remote-control step-up token belongs to a different account",
                    "account or workspace differs",
                ),
            ] {
                let mut command = Command::new("/bin/sh");
                command.args([
                    "-c",
                    "printf '%s INTERNAL_TEST_VALUE' \"$1\" >&2; exit 1",
                    "mock-enroll",
                    detail,
                ]);
                let error = run_authorization(command, Duration::from_secs(5))
                    .await
                    .unwrap_err();
                assert!(error.contains(expected), "{error}");
                assert!(!error.contains("INTERNAL_TEST_VALUE"));
            }
        });
    }

    #[test]
    fn authorization_times_out_and_discards_output() {
        tauri::async_runtime::block_on(async {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", "echo INTERNAL_TEST_VALUE >&2; exec sleep 60"]);
            let error = run_authorization(command, Duration::from_millis(50))
                .await
                .unwrap_err();
            assert_eq!(error, AUTHORIZATION_TIMEOUT_MESSAGE);
        });
    }
}
