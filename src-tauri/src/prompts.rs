
use crate::shared::prompts_core::{self, CustomPromptEntry};
use crate::session_views::ViewState;

#[tauri::command]
pub(crate) async fn prompts_list(
    state: ViewState<'_>,
    workspace_id: String,
) -> Result<Vec<CustomPromptEntry>, String> {
    prompts_core::prompts_list_core(&state.workspaces, &state.settings_path, workspace_id).await
}

#[tauri::command]
pub(crate) async fn prompts_workspace_dir(
    state: ViewState<'_>,
    workspace_id: String,
) -> Result<String, String> {
    prompts_core::prompts_workspace_dir_core(&state.workspaces, &state.settings_path, workspace_id)
        .await
}

#[tauri::command]
pub(crate) async fn prompts_global_dir(
    state: ViewState<'_>,
    workspace_id: String,
) -> Result<String, String> {
    prompts_core::prompts_global_dir_core(&state.workspaces, workspace_id).await
}

#[tauri::command]
pub(crate) async fn prompts_create(
    state: ViewState<'_>,
    workspace_id: String,
    scope: String,
    name: String,
    description: Option<String>,
    argument_hint: Option<String>,
    content: String,
) -> Result<CustomPromptEntry, String> {
    prompts_core::prompts_create_core(
        &state.workspaces,
        &state.settings_path,
        workspace_id,
        scope,
        name,
        description,
        argument_hint,
        content,
    )
    .await
}

#[tauri::command]
pub(crate) async fn prompts_update(
    state: ViewState<'_>,
    workspace_id: String,
    path: String,
    name: String,
    description: Option<String>,
    argument_hint: Option<String>,
    content: String,
) -> Result<CustomPromptEntry, String> {
    prompts_core::prompts_update_core(
        &state.workspaces,
        &state.settings_path,
        workspace_id,
        path,
        name,
        description,
        argument_hint,
        content,
    )
    .await
}

#[tauri::command]
pub(crate) async fn prompts_delete(
    state: ViewState<'_>,
    workspace_id: String,
    path: String,
) -> Result<(), String> {
    prompts_core::prompts_delete_core(&state.workspaces, &state.settings_path, workspace_id, path)
        .await
}

#[tauri::command]
pub(crate) async fn prompts_move(
    state: ViewState<'_>,
    workspace_id: String,
    path: String,
    scope: String,
) -> Result<CustomPromptEntry, String> {
    prompts_core::prompts_move_core(
        &state.workspaces,
        &state.settings_path,
        workspace_id,
        path,
        scope,
    )
    .await
}
