pub(crate) mod folder;
use super::{window_label, Broker, Client, PairedSessions, RemoteProfile};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::future::{select, Either};
use serde_json::json;
use std::{
    collections::HashMap,
    path::{Component, Path},
    sync::{
        atomic::{AtomicUsize, Ordering::Relaxed},
        Arc,
    },
    time::Duration,
};
use tauri::{
    ipc::{Channel, Response},
    Manager, State, Webview,
};
use tauri_plugin_dialog::DialogExt;
use tokio::{
    io::AsyncWriteExt,
    sync::{oneshot, Mutex},
};

const CHUNK: u64 = 384 * 1024;
const MAX_PREVIEW: u64 = 16 * 1024 * 1024;
const INVALID: &str = "The file changed or the transfer was incomplete. Try again.";

#[derive(Default)]
pub(super) struct Transfers(Mutex<HashMap<String, Arc<Lane>>>);

#[derive(Default)]
struct Lane {
    client: Mutex<Option<Client>>,
    chat: Arc<AtomicUsize>,
    previews: Mutex<()>,
    downloads: Mutex<()>,
    jobs: Mutex<HashMap<String, oneshot::Sender<()>>>,
}

pub(super) struct ChatGuard(Arc<AtomicUsize>);
impl Drop for ChatGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Relaxed);
    }
}

impl Transfers {
    pub(super) async fn chat(&self, label: &str) -> ChatGuard {
        let mut lanes = self.0.lock().await;
        let chat = lanes.entry(label.into()).or_default().chat.clone();
        chat.fetch_add(1, Relaxed);
        ChatGuard(chat)
    }

    pub(super) async fn remove(&self, label: &str) {
        if let Some(lane) = self.0.lock().await.remove(label) {
            lane.jobs.lock().await.clear();
        }
    }
}

fn validate<'a>(root: &str, path: &'a str) -> Result<&'a str, String> {
    let valid = |p: &str| {
        p.starts_with('/')
            && !p.chars().any(char::is_control)
            && !Path::new(p).components().any(|c| c == Component::ParentDir)
    };
    if !valid(root) || !valid(path) || Path::new(root).parent().is_none() {
        return Err("Choose a file in this project.".into());
    }
    Path::new(path)
        .strip_prefix(root)
        .ok()
        .and_then(Path::to_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "File outside this project.".into())
}

fn unpack<'a>(
    output: &'a str,
    offset: u64,
    amount: u64,
    expected: Option<(u64, &str)>,
) -> Result<(u64, &'a str, Vec<u8>), String> {
    let mut parts = output.splitn(3, ' ');
    let total = parts
        .next()
        .and_then(|s| s.parse::<u64>().ok())
        .ok_or(INVALID)?;
    let version = parts.next().filter(|s| !s.is_empty()).ok_or(INVALID)?;
    if offset > total || expected.is_some_and(|v| v != (total, version)) {
        return Err(INVALID.into());
    }
    let data = STANDARD
        .decode(parts.next().ok_or(INVALID)?)
        .map_err(|_| INVALID)?;
    if data.len() as u64 != (total - offset).min(amount) {
        return Err(INVALID.into());
    }
    Ok((total, version, data))
}

impl Lane {
    async fn next_size(&self) -> u64 {
        if self.chat.load(Relaxed) == 0 {
            return CHUNK;
        }
        // Bound the pause even when a thread request is slow or polls overlap.
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(25)).await;
            if self.chat.load(Relaxed) == 0 {
                break;
            }
        }
        CHUNK / 4
    }

    async fn read_chunk<F: std::future::Future<Output = Result<Client, String>>>(
        slot: &mut Option<Client>,
        connect: &impl Fn() -> F,
        request: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        for attempt in 0..2 {
            if slot.as_ref().is_none_or(|c| c.tx.is_closed()) {
                *slot = Some(connect().await?);
            }
            let client = slot.as_ref().ok_or(super::DISCONNECTED)?;
            // Retry only this read at its original offset. Never replay a chat operation.
            let result = tokio::time::timeout(
                Duration::from_secs(12),
                client.request("command/exec", request.clone()),
            )
            .await;
            let error = match result {
                Ok(Err(e)) if e == super::DISCONNECTED => e,
                Ok(result) => return result,
                Err(_) => "Download stalled. Please try again.".into(),
            };
            *slot = None;
            if attempt == 1 {
                return Err(error);
            }
        }
        unreachable!()
    }
}

async fn transfer<F: std::future::Future<Output = Result<Client, String>>>(
    lane: &Lane,
    connect: impl Fn() -> F,
    root: &str,
    relative: &str,
    mut file: Option<&mut tokio::fs::File>,
    progress: impl Fn(u64, u64),
) -> Result<Vec<u8>, String> {
    let mut version: Option<(u64, String)> = None;
    let mut offset = 0;
    let mut preview = Vec::new();
    loop {
        // Share one in-flight chunk across previews and downloads. Chat never takes this lock.
        let mut slot = lane.client.lock().await;
        let amount = lane.next_size().await;
        let request = json!({
            "command": ["python3", "-I", "-B", "-c", include_str!("read_chunk.py"),
                        relative, offset.to_string(), amount.to_string()],
            "cwd": root,
            "sandboxPolicy": { "type": "readOnly" },
            "timeoutMs": 15000,
            "outputBytesCap": 540000
        });
        let reply = Lane::read_chunk(&mut slot, &connect, request).await?;
        drop(slot);
        if reply["exitCode"] != 0 {
            return Err(
                "Cannot read this file. Check the path, permissions and Python 3 on the remote PC."
                    .into(),
            );
        }
        let (total, stamp, data) = unpack(
            reply["stdout"].as_str().ok_or(INVALID)?,
            offset,
            amount,
            version.as_ref().map(|(size, s)| (*size, s.as_str())),
        )?;
        if let Some(writer) = file.as_mut() {
            writer.write_all(&data).await.map_err(|e| e.to_string())?;
        } else {
            if total > MAX_PREVIEW {
                return Err("Image exceeds the 16 MB preview limit. Save it to view.".into());
            }
            preview.extend_from_slice(&data);
        }
        offset += data.len() as u64;
        progress(offset, total);
        if offset == total {
            return Ok(preview);
        }
        version.get_or_insert_with(|| (total, stamp.into()));
    }
}

// Preserve what the user confirmed in the save panel, even when another
// queued download uses the same filename.
struct Destination {
    path: std::path::PathBuf,
    automatic: bool,
    previous: Option<(std::time::SystemTime, u64)>,
}

impl Destination {
    fn capture(path: std::path::PathBuf) -> Result<Self, String> {
        let previous = match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() => {
                Some((meta.modified().map_err(|e| e.to_string())?, meta.len()))
            }
            Ok(_) => return Err("Choose a regular file.".into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.to_string()),
        };
        Ok(Self {
            path,
            previous,
            automatic: false,
        })
    }
    fn finish(&self, temp: tempfile::TempPath) -> Result<(), String> {
        if self.previous.is_none() {
            return temp
                .persist_noclobber(&self.path)
                .map_err(|e| e.to_string());
        }
        if Self::capture(self.path.clone())?.previous != self.previous {
            return Err("The destination changed. Please save again.".into());
        }
        temp.persist(&self.path).map_err(|e| e.to_string())
    }
}

async fn run(
    lane: &Lane,
    profile: &RemoteProfile,
    env: &str,
    root: &str,
    relative: &str,
    destination: Option<&Destination>,
    progress: &Channel<(u64, u64)>,
) -> Result<Vec<u8>, String> {
    // One preview and one download can overlap, without sending any file
    // traffic over the window's chat connection.
    let _permit = if destination.is_some() {
        lane.downloads.lock().await
    } else {
        lane.previews.lock().await
    };
    let connect = || async {
        Broker::start(profile.command("monitor-broker")?)
            .await?
            .open(env, |_, _| {})
            .await
    };
    let Some(path) = destination else {
        return transfer(lane, connect, root, relative, None, |_, _| {}).await;
    };
    let parent = path.path.parent().ok_or("Invalid save location")?;
    if path.automatic {
        folder::ensure_chat_folder(parent)?;
    }
    let (handle, temp) = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| e.to_string())?
        .into_parts();
    let mut file = tokio::fs::File::from_std(handle);
    transfer(
        lane,
        connect,
        root,
        relative,
        Some(&mut file),
        |n, total| {
            let _ = progress.send((n, total));
        },
    )
    .await?;
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    let saved = if path.automatic {
        folder::save_unique(temp, &path.path)?
    } else {
        path.finish(temp)?;
        path.path.clone()
    };
    Ok(saved.to_string_lossy().into_owned().into_bytes())
}

#[tauri::command]
pub(crate) async fn cancel_paired_file(
    window: Webview,
    state: State<'_, PairedSessions>,
    id: String,
) -> Result<(), String> {
    if let Some(lane) = state.transfers.0.lock().await.get(window.label()) {
        lane.jobs.lock().await.remove(&id);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn paired_file(
    window: Webview,
    state: State<'_, PairedSessions>,
    environment_id: String,
    root: String,
    path: String,
    id: String,
    save: bool,
    save_as: Option<bool>,
    chat_title: Option<String>,
    thread_id: Option<String>,
    progress: Channel<(u64, u64)>,
) -> Result<Response, String> {
    let _active = if save { Some(state.begin_work()?) } else { None };
    let relative = validate(&root, &path)?;
    let label = window.label();
    let (profile, lane, rx) = {
        let profiles = state.profiles.lock().await;
        let profile = profiles
            .get(label)
            .filter(|p| window_label(&p.scope, &environment_id) == crate::session_views::target_label(label))
            .ok_or(super::DISCONNECTED)?
            .clone();
        let lane = state
            .transfers
            .0
            .lock()
            .await
            .entry(label.into())
            .or_default()
            .clone();
        let (tx, rx) = oneshot::channel();
        let mut jobs = lane.jobs.lock().await;
        if jobs.contains_key(&id) {
            return Err("Duplicate transfer".into());
        }
        jobs.insert(id.clone(), tx);
        drop(jobs);
        (profile, lane, rx)
    };
    let operation = async {
        let destination = if save {
            let name = Path::new(relative)
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or("Invalid filename")?;
            if !save_as.unwrap_or(false) {
                let base = folder::paired_download_folder(window.app_handle().clone())?;
                let chat = folder::chat_name(chat_title.as_deref(), thread_id.as_deref());
                let parent = Path::new(&base).join(chat);
                let name = name.trim_start_matches('.').replace(':', "-");
                if name.is_empty() {
                    return Err("Invalid filename".into());
                }
                Some(Destination {
                    path: parent.join(name),
                    previous: None,
                    automatic: true,
                })
            } else {
                let (tx, answer) = oneshot::channel();
                window
                    .dialog()
                    .file()
                    .set_file_name(name)
                    .save_file(move |path| {
                        let _ = tx.send(path);
                    });
                let Some(file) = answer.await.map_err(|_| "Save dialog closed")? else {
                    return Ok(Vec::new());
                };
                Some(Destination::capture(
                    file.into_path().map_err(|e| e.to_string())?,
                )?)
            }
        } else {
            None
        };
        run(
            &lane,
            &profile,
            &environment_id,
            &root,
            relative,
            destination.as_ref(),
            &progress,
        )
        .await
    };
    let result = match select(rx, Box::pin(operation)).await {
        Either::Left(_) => Ok(Vec::new()),
        Either::Right((result, _)) => result,
    };
    lane.jobs.lock().await.remove(&id);
    result.map(Response::new)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chat_priority_is_window_scoped_and_released_on_drop() {
        tauri::async_runtime::block_on(async {
            let transfers = Transfers::default();
            let first = transfers.chat("a").await;
            let second = transfers.chat("a").await;
            let _other = transfers.chat("b").await;
            let lane = transfers.0.lock().await["a"].clone();
            drop(first);
            assert_eq!(lane.chat.load(Relaxed), 1);
            drop(second);
            assert_eq!(lane.next_size().await, CHUNK);
            assert!(unpack("4 abc YWJj", 0, 3, None).is_ok());
        });
    }
    #[test]
    fn disconnected_read_retries_the_same_offset_once() {
        use super::super::Operation;
        tauri::async_runtime::block_on(async {
            let attempts = AtomicUsize::new(0);
            let connect = || async {
                let (tx, mut rx) = tokio::sync::mpsc::channel(1);
                let attempt = attempts.fetch_add(1, Relaxed);
                tauri::async_runtime::spawn(async move {
                    if let Some(Operation::Request { params, reply, .. }) = rx.recv().await {
                        if attempt == 1 {
                            let _ = reply.send(Ok(params));
                        }
                    }
                });
                Ok(Client {
                    tx,
                    retire: tokio::sync::mpsc::channel(1).0,
                    branch_operation: Default::default(),
                    startup: Default::default(),
                })
            };
            let request = json!({"offset":1234});
            let response = Lane::read_chunk(&mut None, &connect, request.clone())
                .await
                .unwrap();
            assert_eq!(response, request);
            assert_eq!(attempts.load(Relaxed), 2);
        });
    }
    #[test]
    fn restrict_files_to_the_project() {
        assert!(validate("/work", "/work/a b.png").is_ok());
        for path in ["/work/../a", "/work", "/work2/a", "a", "/work/a\0b"] {
            assert!(validate("/work", path).is_err());
        }
    }
    #[test]
    fn queued_download_cannot_replace_a_new_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("report.zip");
        let destination = Destination::capture(path.clone()).unwrap();
        std::fs::write(&path, b"first").unwrap();
        let second = tempfile::NamedTempFile::new_in(dir.path())
            .unwrap()
            .into_temp_path();
        assert!(destination.finish(second).is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"first");
    }
    #[test]
    fn reject_short_or_changed_chunks() {
        assert!(unpack("3 abc YWJj", 0, CHUNK, None).is_ok());
        assert!(unpack("4 abc YWJj", 0, CHUNK, None).is_err());
        assert!(unpack("3 abc YWJj", 0, CHUNK, Some((3, "old"))).is_err());
    }
}
