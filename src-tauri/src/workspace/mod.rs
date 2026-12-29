pub mod intake;
pub mod registry;

pub use registry::{
    sync_global_workspace_watcher, WorktreeChangedEvent, WorkspaceRegistry,
};
