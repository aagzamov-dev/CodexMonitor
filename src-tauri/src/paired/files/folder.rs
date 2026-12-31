use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
use tempfile::{NamedTempFile, TempPath};

fn config(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("download-folder.json"))
}

#[tauri::command]
pub(crate) fn paired_download_folder(app: AppHandle) -> Result<String, String> {
    let path: PathBuf = match fs::read(config(&app)?) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string())?,
        Err(e) if e.kind() == ErrorKind::NotFound => app
            .path()
            .download_dir()
            .map_err(|e| e.to_string())?
            .join("CodexManitor"),
        Err(e) => return Err(e.to_string()),
    };
    if !path.is_absolute() {
        return Err("Choose an absolute download folder.".into());
    }
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub(crate) async fn choose_paired_download_folder(
    app: AppHandle,
    reset: bool,
) -> Result<String, String> {
    let file = config(&app)?;
    if reset {
        match fs::remove_file(file) {
            Err(e) if e.kind() != ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
    } else {
        #[cfg(desktop)]
        {
            use tauri_plugin_dialog::DialogExt;
            let (tx, rx) = tokio::sync::oneshot::channel();
            app.dialog().file().pick_folder(move |path| {
                let _ = tx.send(path);
            });
            if let Some(selection) = rx.await.map_err(|_| "Folder dialog closed")? {
                let path = selection.into_path().map_err(|e| e.to_string())?;
                if !path.is_dir() || !path.is_absolute() {
                    return Err("Choose a folder.".into());
                }
                let parent = file.parent().ok_or("Missing settings folder")?;
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                let temp = NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
                serde_json::to_writer(temp.as_file(), &path).map_err(|e| e.to_string())?;
                temp.persist(file).map_err(|e| e.to_string())?;
            }
        }
    }
    paired_download_folder(app)
}

pub(super) fn chat_name(title: Option<&str>, thread: Option<&str>) -> String {
    for value in [title, thread, Some("Untitled chat")].into_iter().flatten() {
        let safe = value.replace(
            |c: char| c.is_control() || matches!(c, '/' | ':' | '\\'),
            "-",
        );
        let safe = safe.trim_matches(|c: char| c == '.' || c.is_whitespace());
        let short = safe[..safe.floor_char_boundary(150)].trim_end();
        if !short.is_empty() {
            return short.to_owned();
        }
    }
    unreachable!()
}

pub(super) fn ensure_chat_folder(path: &Path) -> Result<(), String> {
    let base = path.parent().ok_or("Invalid download folder")?;
    fs::create_dir_all(base).map_err(|e| e.to_string())?;
    match fs::create_dir(path) {
        Ok(()) => (),
        Err(e)
            if e.kind() == ErrorKind::AlreadyExists
                && path.symlink_metadata().is_ok_and(|m| m.is_dir()) =>
        {
            ()
        }
        Err(e) => return Err(format!("Cannot create the chat download folder: {e}")),
    }
    Ok(())
}

pub(super) fn save_unique(mut temp: TempPath, path: &Path) -> Result<PathBuf, String> {
    let stem = path
        .file_stem()
        .ok_or("Invalid filename")?
        .to_string_lossy();
    let suffix = path
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();
    let mut candidate = path.to_owned();
    for index in 2..=10000 {
        match temp.persist_noclobber(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(e) if e.error.kind() == ErrorKind::AlreadyExists => {
                temp = e.path;
                candidate = path.with_file_name(format!("{stem} ({index}){suffix}"));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("Too many downloads with this filename. Use Save As.".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chat_names_are_one_safe_component() {
        assert_eq!(chat_name(Some("  .. "), Some("thread-1")), "thread-1");
        assert_eq!(chat_name(Some("Review SSH"), None), "Review SSH");
        for name in ["../escape", "A:B/C\\D", ".hidden", &"界".repeat(300)] {
            let result = chat_name(Some(name), None);
            assert!(!result.starts_with('.') && !result.contains(['/', ':', '\\']));
            assert!(result.len() <= 150);
        }
    }
    #[test]
    fn duplicates_are_numbered_without_overwriting() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("report.zip");
        std::fs::write(&path, b"original").unwrap();
        let temp = tempfile::NamedTempFile::new_in(dir.path())
            .unwrap()
            .into_temp_path();
        assert_eq!(
            save_unique(temp, &path).unwrap(),
            dir.path().join("report (2).zip")
        );
        assert_eq!(std::fs::read(path).unwrap(), b"original");
    }
    #[cfg(unix)]
    #[test]
    fn refuses_redirected_chat_folder() {
        let dir = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink("/", dir.path().join("Chat")).unwrap();
        assert!(ensure_chat_folder(&dir.path().join("Chat")).is_err());
    }
}
