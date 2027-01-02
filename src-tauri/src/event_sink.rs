use tauri::{AppHandle, Emitter};

use crate::{state::AppState, types::BackendMode};

use crate::backend::events::{AppServerEvent, EventSink, TerminalExit, TerminalOutput};

#[derive(Clone)]
pub(crate) struct TauriEventSink {
    app: AppHandle,
    label: String,
    machine: tokio::sync::watch::Receiver<BackendMode>,
}

impl TauriEventSink {
    fn local_selected(&self) -> bool {
        matches!(*self.machine.borrow(), BackendMode::Local)
    }

    pub(crate) fn new(app: AppHandle, state: &AppState) -> Self {
        Self {
            app,
            label: state.label.clone(),
            machine: state.machine.subscribe(),
        }
    }
}

impl EventSink for TauriEventSink {
    fn emit_app_server_event(&self, event: AppServerEvent) {
        if self.local_selected() {
            let _ = self
                .app
                .emit_to(self.label.as_str(), "app-server-event", event);
        }
    }

    fn emit_terminal_output(&self, event: TerminalOutput) {
        if self.local_selected() {
            let _ = self
                .app
                .emit_to(self.label.as_str(), "terminal-output", event);
        }
    }

    fn emit_terminal_exit(&self, event: TerminalExit) {
        if self.local_selected() {
            let _ = self
                .app
                .emit_to(self.label.as_str(), "terminal-exit", event);
        }
    }
}
