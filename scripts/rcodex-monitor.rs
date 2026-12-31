// Monitor delegates credential storage and renewal to the selected Codex CLI.
// The private child pipe carries only the current access token, never a refresh token.
use anyhow::{Context, Result, ensure};
use rcodex::{auth::CodexAuth, state::load_controller_state};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

pub async fn current() -> Result<CodexAuth> {
    tokio::time::timeout(Duration::from_secs(15), read_account()).await?
}

async fn read_account() -> Result<CodexAuth> {
    let bin = std::env::var_os("MONITOR_CODEX_BIN").context("Missing Codex executable")?;
    let mut command = tokio::process::Command::new(bin);
    if std::env::var_os("MONITOR_KEYRING").is_some() {
        let shared = std::env::var("MONITOR_SHARED_HOME").context("Missing shared home")?;
        command.args([
            "-c",
            "cli_auth_credentials_store=\"keyring\"",
            "-c",
            &format!("sqlite_home={}", serde_json::to_string(&shared)?),
        ]);
    }
    let mut child = command
        .arg("app-server")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let mut input = child.stdin.take().context("Missing Codex input")?;
    let mut lines = BufReader::new(child.stdout.take().context("Missing Codex output")?).lines();
    for request in [
        json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"codex_monitor","version":"0.7.68"}}}),
        json!({"method":"initialized"}),
        json!({"id":2,"method":"getAuthStatus","params":{"includeToken":true,"refreshToken":false}}),
    ] {
        input.write_all(format!("{request}\n").as_bytes()).await?;
        if request.get("id").is_none() {
            continue;
        }
        loop {
            let line = lines.next_line().await?.context("Codex closed")?;
            let response: Value = serde_json::from_str(&line)?;
            if response["id"] != request["id"] {
                continue;
            }
            ensure!(
                response.get("error").is_none(),
                "Could not read the selected Codex account"
            );
            if request["id"] == 2 {
                let token = response["result"]["authToken"]
                    .as_str()
                    .context("Sign in to Codex first")?;
                let auth = CodexAuth::monitor_token(token.to_owned())?;
                drop(input);
                let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                return Ok(auth);
            }
            break;
        }
    }
    anyhow::bail!("Codex account unavailable")
}

fn identity(account: &str, user: &str) -> String {
    format!("{:x}", Sha256::digest(format!("{account}\0{user}")))
}

fn bound_scope(id: String, owner: &str) -> String {
    if id == owner {
        format!("legacy-{id}")
    } else {
        id
    }
}

// The old controller may identify only the user. A relay-verified workspace
// gets the pre-profile shortcuts once, even if rcodex is later re-enrolled.
pub async fn scope(api: &rcodex::api::RelayApi, legacy: &Path, root: &Path) -> Result<String> {
    let auth = api.auth().await?;
    let id = identity(auth.account_id(), auth.account_user_id());
    let owner = root.join("legacy-owner");
    if let Some(saved) = std::fs::read_to_string(&owner).map(Some).or_else(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            Ok(None)
        } else {
            Err(e)
        }
    })? {
        return Ok(bound_scope(id, &saved));
    }
    let Ok(state) = load_controller_state(legacy) else {
        return Ok(id);
    };
    if !auth.matches_relay_account_user_id(&state.enrollment.account_user_id)
        || root.join(&id).join("state.json").exists()
    {
        return Ok(id);
    }
    rcodex::controller::refresh_session(api, &state.enrollment).await?;
    std::fs::create_dir_all(root)?;
    let file = tempfile::NamedTempFile::new_in(root)?;
    std::fs::write(file.path(), &id)?;
    if let Err(e) = file.persist_noclobber(&owner) {
        if e.error.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(e.error.into());
        }
    }
    Ok(bound_scope(id, &std::fs::read_to_string(owner)?))
}

#[cfg(test)]
mod tests {
    #[test]
    fn original_shortcuts_cannot_be_claimed_by_another_workspace() {
        let first = super::identity("work", "same-user");
        let other = super::identity("personal", "same-user");
        assert_eq!(
            super::bound_scope(first.clone(), &first),
            format!("legacy-{first}")
        );
        assert_eq!(super::bound_scope(other.clone(), &first), other);
    }

    #[test]
    fn account_and_workspace_both_scope_remote_access() {
        assert_ne!(super::identity("a", "one"), super::identity("a", "two"));
        assert_ne!(super::identity("a", "one"), super::identity("b", "one"));
    }
}
