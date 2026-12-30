use super::*;
use crate::types::AppSettings;
use serde_json::json;
use std::sync::atomic::AtomicUsize;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::{tcp::OwnedReadHalf, tcp::OwnedWriteHalf, TcpListener};

#[test]
fn resolve_tcp_transport_uses_remote_host() {
    let mut settings = AppSettings::default();
    settings.remote_backend_host = "tcp.example:4732".to_string();

    let config = resolve_transport_config(&settings);
    assert_eq!(config.host, "tcp.example:4732");
}

#[test]
fn retries_only_retry_safe_methods_after_disconnect() {
    assert!(can_retry_after_disconnect("list_threads"));
    assert!(can_retry_after_disconnect("local_usage_snapshot"));
    assert!(!can_retry_after_disconnect("resume_thread"));
    assert!(!can_retry_after_disconnect("connect_workspace"));
    assert!(!can_retry_after_disconnect(
        "set_workspace_runtime_codex_args"
    ));
    assert!(!can_retry_after_disconnect("thread_live_subscribe"));
    assert!(!can_retry_after_disconnect("thread_live_unsubscribe"));
    assert!(!can_retry_after_disconnect("send_user_message"));
    assert!(!can_retry_after_disconnect("start_thread"));
    assert!(!can_retry_after_disconnect("remove_workspace"));
}

struct TestDaemon {
    cache: Arc<Mutex<Option<RemoteBackend>>>,
    config: RemoteTransportConfig,
    connections: AtomicUsize,
    disconnects: Arc<AtomicUsize>,
}

impl TestDaemon {
    async fn bind(auth_token: Option<&str>) -> (Self, TcpListener) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let daemon = Self {
            cache: Arc::new(Mutex::new(None)),
            config: RemoteTransportConfig {
                host: listener.local_addr().unwrap().to_string(),
                auth_token: auth_token.map(str::to_string),
            },
            connections: AtomicUsize::new(0),
            disconnects: Arc::new(AtomicUsize::new(0)),
        };
        (daemon, listener)
    }

    async fn call(&self, method: &str) -> Result<Value, String> {
        call_with_reconnect(&self.cache, method, Value::Null, || async {
            self.connections.fetch_add(1, Ordering::SeqCst);
            let cache = Arc::downgrade(&self.cache);
            let disconnects = Arc::clone(&self.disconnects);
            open_remote_backend(
                self.config.clone(),
                |_, _| {},
                move |connected| async move {
                    if let Some(cache) = cache.upgrade() {
                        mark_remote_disconnected(&cache, connected, || {
                            disconnects.fetch_add(1, Ordering::SeqCst);
                        })
                        .await;
                    }
                },
            )
            .await
        })
        .await
    }
}

async fn accept(listener: &TcpListener) -> (Lines<BufReader<OwnedReadHalf>>, OwnedWriteHalf) {
    let (stream, _) = listener.accept().await.unwrap();
    let (reader, writer) = stream.into_split();
    (BufReader::new(reader).lines(), writer)
}

async fn read_request(lines: &mut Lines<BufReader<OwnedReadHalf>>, method: &str) -> Value {
    let line = lines.next_line().await.unwrap().unwrap();
    let request: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(request["method"], method);
    request
}

async fn reply(writer: &mut OwnedWriteHalf, response: Value) {
    writer
        .write_all(format!("{response}\n").as_bytes())
        .await
        .unwrap();
}

fn run_test(test: impl Future<Output = ()>) {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async { timeout(Duration::from_secs(10), test).await.unwrap() });
}

#[test]
fn concurrent_calls_authenticate_once_and_rpc_errors_keep_the_socket() {
    run_test(async {
        let (daemon, listener) = TestDaemon::bind(Some("test-token")).await;
        let server = tokio::spawn(async move {
            let (mut lines, mut writer) = accept(&listener).await;
            let auth = read_request(&mut lines, "auth").await;
            assert_eq!(auth["params"]["token"], "test-token");
            reply(
                &mut writer,
                json!({ "id": auth["id"], "result": { "ok": true } }),
            )
            .await;

            let first = read_request(&mut lines, "list_workspaces").await;
            let second = read_request(&mut lines, "list_workspaces").await;
            reply(&mut writer, json!({ "id": first["id"], "result": [] })).await;
            reply(&mut writer, json!({ "id": second["id"], "result": [] })).await;

            let request = read_request(&mut lines, "list_workspaces").await;
            reply(
                &mut writer,
                json!({ "id": request["id"], "error": { "message": DISCONNECTED_MESSAGE } }),
            )
            .await;
            let request = read_request(&mut lines, "list_workspaces").await;
            reply(&mut writer, json!({ "id": request["id"], "result": [] })).await;
        });
        let (first, second) = futures_util::future::join(
            daemon.call("list_workspaces"),
            daemon.call("list_workspaces"),
        )
        .await;
        assert_eq!(first.unwrap(), json!([]));
        assert_eq!(second.unwrap(), json!([]));
        assert_eq!(
            daemon.call("list_workspaces").await.unwrap_err(),
            DISCONNECTED_MESSAGE
        );
        let stale_connection = Arc::new(AtomicBool::new(true));
        mark_remote_disconnected(&daemon.cache, stale_connection, || {
            panic!("a stale connection must not emit a disconnect event");
        })
        .await;
        assert_eq!(daemon.call("list_workspaces").await.unwrap(), json!([]));
        assert_eq!(daemon.connections.load(Ordering::SeqCst), 1);
        server.await.unwrap();
    });
}

#[test]
fn connection_loss_notifies_once_and_retries_reads_without_replaying_writes() {
    run_test(async {
        let (daemon, listener) = TestDaemon::bind(None).await;
        let server = tokio::spawn(async move {
            let (mut lines, writer) = accept(&listener).await;
            read_request(&mut lines, "list_workspaces").await;
            drop((lines, writer));

            let (mut lines, mut writer) = accept(&listener).await;
            let request = read_request(&mut lines, "list_workspaces").await;
            reply(&mut writer, json!({ "id": request["id"], "result": [] })).await;
            read_request(&mut lines, "send_user_message").await;
        });

        assert_eq!(daemon.call("list_workspaces").await.unwrap(), json!([]));
        assert_eq!(daemon.disconnects.load(Ordering::SeqCst), 1);
        assert_eq!(
            daemon.call("send_user_message").await.unwrap_err(),
            DISCONNECTED_MESSAGE
        );
        assert_eq!(daemon.disconnects.load(Ordering::SeqCst), 2);
        assert_eq!(daemon.connections.load(Ordering::SeqCst), 2);
        server.await.unwrap();
    });
}

#[test]
fn stalled_authentication_times_out_and_closes_the_unpublished_socket() {
    run_test(async {
        let (daemon, listener) = TestDaemon::bind(Some("test-token")).await;
        let server = tokio::spawn(async move {
            let (mut lines, _writer) = accept(&listener).await;
            read_request(&mut lines, "auth").await;
            assert!(lines.next_line().await.unwrap().is_none());
        });

        let error = daemon.call("list_workspaces").await.unwrap_err();
        assert!(error.contains("connection timed out"), "{error}");
        assert!(daemon.cache.lock().await.is_none());
        assert_eq!(daemon.disconnects.load(Ordering::SeqCst), 0);
        server.await.unwrap();
    });
}

#[test]
fn stalled_workspace_check_reconnects_without_waiting_for_tcp_close() {
    run_test(async {
        let (daemon, listener) = TestDaemon::bind(Some("test-token")).await;
        let server = tokio::spawn(async move {
            for attempt in 0..2 {
                let (mut lines, mut writer) = accept(&listener).await;
                let auth = read_request(&mut lines, "auth").await;
                reply(
                    &mut writer,
                    json!({"id": auth["id"], "result":{"ok": true}}),
                )
                .await;
                let request = read_request(&mut lines, "list_workspaces").await;
                if attempt == 0 {
                    assert!(lines.next_line().await.unwrap().is_none());
                } else {
                    reply(&mut writer, json!({"id": request["id"], "result":[]})).await;
                }
            }
        });
        assert_eq!(daemon.call("list_workspaces").await.unwrap(), json!([]));
        server.await.unwrap();
        assert_eq!(daemon.connections.load(Ordering::SeqCst), 2);
    });
}

#[test]
fn candidate_probe_uses_its_own_socket_and_disconnects() {
    run_test(async {
        let (daemon, listener) = TestDaemon::bind(None).await;
        let server = tokio::spawn(async move {
            let (mut lines, mut writer) = accept(&listener).await;
            let request = read_request(&mut lines, "list_workspaces").await;
            reply(&mut writer, json!({ "id": request["id"], "result": [{}] })).await;
            assert!(lines.next_line().await.unwrap().is_none());
        });
        let count = super::probe_remote_workspaces(daemon.config.host, None).await.unwrap();
        assert_eq!(count, 1);
        server.await.unwrap();
    });
}
