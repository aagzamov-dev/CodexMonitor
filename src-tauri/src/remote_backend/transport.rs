use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use futures_util::future::select;
use serde_json::Value;
use tokio::io::{AsyncBufRead, AsyncWrite, AsyncWriteExt, Lines};
use tokio::sync::{mpsc, oneshot, Mutex, Notify};

use super::protocol::{parse_incoming_line, IncomingMessage};

pub(super) type PendingMap = HashMap<u64, oneshot::Sender<Result<Value, String>>>;
const OUTBOUND_QUEUE_CAPACITY: usize = 512;

pub(super) struct TransportConnection {
    pub(super) out_tx: mpsc::Sender<String>,
    pub(super) pending: Arc<Mutex<PendingMap>>,
    pub(super) shutdown: Arc<Notify>,
    pub(super) connected: Arc<AtomicBool>,
}

pub(super) fn spawn_transport_io<R, W, F>(
    lines: Lines<R>,
    writer: W,
    notify: impl Fn(&'static str, Value) + Send + 'static,
    on_disconnect: impl FnOnce(Arc<AtomicBool>) -> F + Send + 'static,
) -> TransportConnection
where
    R: AsyncBufRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
    F: Future<Output = ()> + Send + 'static,
{
    let (out_tx, mut out_rx) = mpsc::channel(OUTBOUND_QUEUE_CAPACITY);
    let pending = Arc::new(Mutex::new(PendingMap::new()));
    let connected = Arc::new(AtomicBool::new(true));
    let pending_for_io = Arc::clone(&pending);
    let connected_for_io = Arc::clone(&connected);

    let shutdown = Arc::new(Notify::new());
    let stop = Arc::clone(&shutdown);
    tokio::spawn(async move {
        // Ending either loop drops both socket halves before waking pending callers.
        let io = select(
            Box::pin(read_loop(lines, &pending_for_io, notify)),
            Box::pin(write_loop(writer, &mut out_rx)),
        );
        select(io, Box::pin(stop.notified())).await;
        on_disconnect(connected_for_io).await;
        pending_for_io.lock().await.clear();
    });

    TransportConnection {
        out_tx,
        shutdown,
        pending,
        connected,
    }
}

async fn write_loop<W>(mut writer: W, out_rx: &mut mpsc::Receiver<String>)
where
    W: AsyncWrite + Unpin,
{
    while let Some(mut message) = out_rx.recv().await {
        message.push('\n');
        if writer.write_all(message.as_bytes()).await.is_err() {
            break;
        }
    }
}

async fn read_loop<R>(
    mut lines: Lines<R>,
    pending: &Mutex<PendingMap>,
    notify: impl Fn(&'static str, Value),
) where
    R: AsyncBufRead + Unpin,
{
    while let Ok(Some(line)) = lines.next_line().await {
        match parse_incoming_line(&line) {
            Some(IncomingMessage::Response { id, payload }) => {
                if let Some(sender) = pending.lock().await.remove(&id) {
                    let _ = sender.send(payload);
                }
            }
            Some(IncomingMessage::Notification { method, params }) => match method.as_str() {
                "app-server-event" => notify("app-server-event", params),
                "terminal-output" => notify("terminal-output", params),
                "terminal-exit" => notify("terminal-exit", params),
                _ => {}
            },
            None => {}
        }
    }
}
