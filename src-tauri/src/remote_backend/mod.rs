mod protocol;
mod tcp_transport;
mod transport;

use serde_json::Value;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;
use tokio::time::timeout;

use crate::state::AppState;
use crate::types::BackendMode;

use self::protocol::{build_request_line, DEFAULT_REMOTE_HOST, DISCONNECTED_MESSAGE};
use self::tcp_transport::TcpTransport;
use self::transport::{spawn_transport_io, PendingMap};

const REMOTE_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const REMOTE_REQUEST_TIMEOUT: Duration = Duration::from_secs(300);
const REMOTE_SEND_TIMEOUT: Duration = Duration::from_secs(15);
const REMOTE_DISCONNECTED_EVENT: &str = "remote-backend-disconnected";

pub(crate) fn normalize_path_for_remote(path: String) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return path;
    }

    if let Some(normalized) = normalize_wsl_unc_path(trimmed) {
        return normalized;
    }

    path
}

fn normalize_wsl_unc_path(path: &str) -> Option<String> {
    let lower = path.to_ascii_lowercase();
    let (prefix_len, raw) = if lower.starts_with("\\\\wsl$\\") {
        (7, path)
    } else if lower.starts_with("\\\\wsl.localhost\\") {
        (16, path)
    } else {
        return None;
    };

    let remainder = raw.get(prefix_len..)?;
    let mut segments = remainder.split('\\').filter(|segment| !segment.is_empty());
    segments.next()?;
    let joined = segments.collect::<Vec<_>>().join("/");
    Some(if joined.is_empty() {
        "/".to_string()
    } else {
        format!("/{joined}")
    })
}

#[derive(Clone)]
pub(crate) struct RemoteBackend {
    inner: Arc<RemoteBackendInner>,
}

struct RemoteBackendInner {
    shutdown: Arc<tokio::sync::Notify>,
    out_tx: tokio::sync::mpsc::Sender<String>,
    pending: Arc<Mutex<PendingMap>>,
    next_id: AtomicU64,
    connected: Arc<AtomicBool>,
}

enum CallError {
    Disconnected,
    Request(String),
}

impl CallError {
    fn into_message(self) -> String {
        match self {
            Self::Disconnected => DISCONNECTED_MESSAGE.to_string(),
            Self::Request(message) => message,
        }
    }
}

impl RemoteBackend {
    pub(crate) fn disconnect(&self) {
        self.inner.connected.store(false, Ordering::SeqCst);
        self.inner.shutdown.notify_one();
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value, CallError> {
        let id = self.inner.next_id.fetch_add(1, Ordering::SeqCst);
        let message = build_request_line(id, method, params).map_err(CallError::Request)?;
        let (tx, mut rx) = tokio::sync::oneshot::channel();
        {
            let mut pending = self.inner.pending.lock().await;
            if !self.inner.connected.load(Ordering::SeqCst) {
                return Err(CallError::Disconnected);
            }
            pending.insert(id, tx);
        }

        match timeout(REMOTE_SEND_TIMEOUT, self.inner.out_tx.send(message)).await {
            Ok(Ok(())) => {}
            Ok(Err(_)) => {
                self.inner.pending.lock().await.remove(&id);
                return Err(CallError::Disconnected);
            }
            Err(_) => {
                self.inner.pending.lock().await.remove(&id);
                return Err(CallError::Request(format!(
                    "remote backend request dispatch timed out after {} seconds",
                    REMOTE_SEND_TIMEOUT.as_secs()
                )));
            }
        }

        // A workspace list is also the periodic health check. A silent peer may
        // never send EOF, so close this socket and wake its pending requests.
        let response = if method == "list_workspaces" {
            match timeout(REMOTE_CONNECT_TIMEOUT, &mut rx).await {
                Ok(result) => Ok(result),
                Err(_) => {
                    self.inner.shutdown.notify_one();
                    Ok(rx.await)
                }
            }
        } else {
            timeout(REMOTE_REQUEST_TIMEOUT, rx).await
        };
        match response {
            Ok(Ok(result)) => result.map_err(CallError::Request),
            Ok(Err(_)) => Err(CallError::Disconnected),
            Err(_) => {
                self.inner.pending.lock().await.remove(&id);
                Err(CallError::Request(format!(
                    "remote backend request timed out after {} seconds",
                    REMOTE_REQUEST_TIMEOUT.as_secs()
                )))
            }
        }
    }
}

pub(crate) async fn is_remote_mode(state: &AppState) -> bool {
    let settings = state.app_settings.lock().await;
    matches!(settings.backend_mode, BackendMode::Remote)
}

// Probe on a private socket. Never replace the active client or forward candidate events.
#[tauri::command]
pub(crate) async fn probe_remote_workspaces(
    host: String,
    token: Option<String>,
) -> Result<usize, String> {
    let config = RemoteTransportConfig { host, auth_token: token };
    timeout(REMOTE_CONNECT_TIMEOUT, async {
        let client = open_remote_backend(config, |_, _| {}, |_| async {}).await?;
        let response = client.call("list_workspaces", serde_json::json!({})).await;
        client.disconnect();
        response.map_err(CallError::into_message)?
            .as_array()
            .map(Vec::len)
            .ok_or_else(|| "Unexpected workspace list".to_string())
    })
    .await
    .map_err(|_| "Remote connection test timed out".to_string())?
}

pub(crate) async fn call_remote(
    state: &AppState,
    app: AppHandle,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let mut machine = state.machine.subscribe();
    if !matches!(*machine.borrow(), BackendMode::Remote) {
        return Err("Remote machine is no longer selected".into());
    }
    let source = machine.clone();
    let request = call_with_reconnect(&state.remote_backend, method, params, || async {
        let source = source.clone();
        let config = resolve_transport_config(&*state.app_settings.lock().await);
        let event_app = app.clone();
        let disconnect_app = app.clone();
        let label = state.label.clone();
        let disconnected_label = label.clone();
        let backend = Arc::downgrade(&state.remote_backend);
        open_remote_backend(
            config,
            move |event, payload| {
                if matches!(source.has_changed(), Ok(false)) {
                    let _ = event_app.emit_to(label.as_str(), event, payload);
                }
            },
            move |connected| async move {
                let Some(backend) = backend.upgrade() else { return };
                mark_remote_disconnected(&backend, connected, || {
                    let _ = disconnect_app.emit_to(disconnected_label.as_str(), REMOTE_DISCONNECTED_EVENT, ());
                })
                .await;
            },
        )
        .await
    });
    use futures_util::future::{select, Either};
    let result = match select(Box::pin(machine.changed()), Box::pin(request)).await {
        Either::Left(_) => Err("Remote machine changed".into()),
        Either::Right((result, _)) => result,
    };
    result
}

async fn call_with_reconnect<F>(
    cache: &Mutex<Option<RemoteBackend>>,
    method: &str,
    params: Value,
    connect: impl Fn() -> F,
) -> Result<Value, String>
where
    F: Future<Output = Result<RemoteBackend, String>>,
{
    let client = ensure_remote_backend(cache, connect()).await?;
    if !can_retry_after_disconnect(method) {
        return client
            .call(method, params)
            .await
            .map_err(CallError::into_message);
    }
    match client.call(method, params.clone()).await {
        Err(CallError::Disconnected) => {
            let retry_client = ensure_remote_backend(cache, connect()).await?;
            retry_client
                .call(method, params)
                .await
                .map_err(CallError::into_message)
        }
        result => result.map_err(CallError::into_message),
    }
}

fn can_retry_after_disconnect(method: &str) -> bool {
    matches!(
        method,
        "account_rate_limits"
            | "account_read"
            | "apps_list"
            | "collaboration_mode_list"
            | "experimental_feature_list"
            | "file_read"
            | "get_agents_settings"
            | "get_config_model"
            | "get_git_commit_diff"
            | "get_git_diffs"
            | "get_git_log"
            | "get_git_remote"
            | "get_git_summary"
            | "get_git_status"
            | "get_github_issues"
            | "get_github_pull_request_comments"
            | "get_github_pull_request_diff"
            | "get_github_pull_requests"
            | "is_workspace_path_dir"
            | "list_git_branches"
            | "list_git_roots"
            | "list_mcp_server_status"
            | "list_threads"
            | "local_usage_snapshot"
            | "list_workspace_files"
            | "list_workspaces"
            | "model_list"
            | "read_thread"
            | "read_agent_config_toml"
            | "read_workspace_file"
            | "skills_list"
            | "worktree_setup_status"
    )
}

async fn ensure_remote_backend(
    cache: &Mutex<Option<RemoteBackend>>,
    connect: impl Future<Output = Result<RemoteBackend, String>>,
) -> Result<RemoteBackend, String> {
    timeout(REMOTE_CONNECT_TIMEOUT, async {
        let mut guard = cache.lock().await;
        if let Some(client) = guard.as_ref() {
            if client.inner.connected.load(Ordering::SeqCst) {
                return Ok(client.clone());
            }
        }
        let client = connect.await?;
        *guard = Some(client.clone());
        Ok(client)
    })
    .await
    .map_err(|_| {
        format!(
            "remote backend connection timed out after {} seconds",
            REMOTE_CONNECT_TIMEOUT.as_secs()
        )
    })?
}

async fn open_remote_backend<F>(
    config: RemoteTransportConfig,
    notify: impl Fn(&'static str, Value) + Send + 'static,
    on_disconnect: impl FnOnce(Arc<AtomicBool>) -> F + Send + 'static,
) -> Result<RemoteBackend, String>
where
    F: Future<Output = ()> + Send + 'static,
{
    let (reader, writer) = TcpTransport::connect(config).await?;
    let connection = spawn_transport_io(reader, writer, notify, on_disconnect);
    Ok(RemoteBackend {
        inner: Arc::new(RemoteBackendInner {
            shutdown: connection.shutdown,
            out_tx: connection.out_tx,
            pending: connection.pending,
            next_id: AtomicU64::new(1),
            connected: connection.connected,
        }),
    })
}

async fn mark_remote_disconnected(
    cache: &Mutex<Option<RemoteBackend>>,
    connected: Arc<AtomicBool>,
    emit: impl FnOnce(),
) {
    // Report loss before another caller can replace this client in the cache.
    let guard = cache.lock().await;
    connected.store(false, Ordering::SeqCst);
    if guard
        .as_ref()
        .is_some_and(|client| Arc::ptr_eq(&client.inner.connected, &connected))
    {
        emit();
    }
}

#[derive(Clone)]
struct RemoteTransportConfig {
    host: String,
    auth_token: Option<String>,
}

fn resolve_transport_config(settings: &crate::types::AppSettings) -> RemoteTransportConfig {
    let host = if settings.remote_backend_host.trim().is_empty() {
        DEFAULT_REMOTE_HOST.to_string()
    } else {
        settings.remote_backend_host.clone()
    };
    RemoteTransportConfig {
        host,
        auth_token: settings.remote_backend_token.clone(),
    }
}

#[cfg(test)]
mod tests;
