use tauri::{AppHandle, Emitter, Manager};

use crate::{state::AppState, types::BackendMode};

use crate::backend::events::{AppServerEvent, EventSink, TerminalExit, TerminalOutput};

#[derive(Clone)]
pub(crate) struct TauriEventSink {
    app: AppHandle,
}

impl TauriEventSink {
    fn local_selected(&self) -> bool {
        matches!(*self.app.state::<AppState>().machine.borrow(), BackendMode::Local)
    }

    pub(crate) fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl EventSink for TauriEventSink {
    fn emit_app_server_event(&self, event: AppServerEvent) {
        if self.local_selected() {
            let _ = self.app.emit("app-server-event", event);
        }
    }

    fn emit_terminal_output(&self, event: TerminalOutput) {
        if self.local_selected() {
            let _ = self.app.emit("terminal-output", event);
        }
    }

    fn emit_terminal_exit(&self, event: TerminalExit) {
        if self.local_selected() {
            let _ = self.app.emit("terminal-exit", event);
        }
    }
}
