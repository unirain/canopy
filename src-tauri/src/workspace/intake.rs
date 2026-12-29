//! The only paths crossing the confirmation boundary come from the native picker or OS drop.
use super::WorkspaceRegistry;
use crate::git::worktree::{
    discover_repos_under_root_bounded, is_git_worktree_root, list_worktrees,
};
use crate::ipc::types::{AppError, AppErrorCode, AppResult, WorkspaceSnapshot};
use chrono::{TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use uuid::Uuid;

const TTL: Duration = Duration::from_secs(300);
const CAPACITY: usize = 32;

fn invalid() -> AppError {
    AppError::new(
        AppErrorCode::InvalidPath,
        "目录选择无效或已过期，请重新选择",
    )
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedItem {
    pub path: PathBuf,
    pub reason: &'static str,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParentCandidate {
    pub path: PathBuf,
    pub name: String,
    pub repos: Vec<PathBuf>,
    pub worktree_count: usize,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntakeParentChoice {
    pub parent_index: usize,
    pub add_as_root: bool,
    pub selected_repo_indices: Option<Vec<usize>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntakeCommitResult {
    pub snapshot: WorkspaceSnapshot,
    pub added_repo_ids: Vec<String>,
    pub added_root_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focus_worktree_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum IntakeOutcome {
    Committed {
        #[serde(flatten)]
        result: IntakeCommitResult,
        skipped_items: Vec<SkippedItem>,
    },
    NeedsConfirmation {
        intake_token: String,
        expires_at: String,
        auto_committed_repo_ids: Vec<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        auto_committed_snapshot: Option<WorkspaceSnapshot>,
        parent_candidates: Vec<ParentCandidate>,
        skipped_items: Vec<SkippedItem>,
    },
    Empty {
        skipped_items: Vec<SkippedItem>,
    },
}

struct Pending {
    token: String,
    created: Instant,
    parents: Vec<ParentCandidate>,
}

#[derive(Default)]
pub struct IntakeRegistry {
    entries: Mutex<VecDeque<Pending>>,
}

impl IntakeRegistry {
    fn issue(&self, parents: Vec<ParentCandidate>) -> AppResult<String> {
        let token = Uuid::new_v4().to_string();
        let mut queue = self.entries.lock().map_err(|_| invalid())?;
        queue.retain(|p| p.created.elapsed() < TTL);
        if queue.len() >= CAPACITY {
            queue.pop_front();
        }
        queue.push_back(Pending {
            token: token.clone(),
            created: Instant::now(),
            parents,
        });
        Ok(token)
    }

    fn consume(&self, token: &str) -> AppResult<Vec<ParentCandidate>> {
        let mut queue = self.entries.lock().map_err(|_| invalid())?;
        queue.retain(|p| p.created.elapsed() < TTL);
        let index = queue
            .iter()
            .position(|p| p.token == token)
            .ok_or_else(invalid)?;
        Ok(queue.remove(index).ok_or_else(invalid)?.parents)
    }

    pub fn cancel(&self, token: &str) -> AppResult<()> {
        self.consume(token).map(drop)
    }

    pub async fn confirm(
        &self,
        registry: &WorkspaceRegistry,
        token: &str,
        choices: Vec<IntakeParentChoice>,
    ) -> AppResult<IntakeCommitResult> {
        let parents = self.consume(token)?;
        let mut roots = Vec::new();
        let mut repos = Vec::new();
        let mut seen = HashSet::new();
        // Validate the entire request before the first write. A changed symlink is not an authorized path.
        for choice in choices {
            let parent = parents.get(choice.parent_index).ok_or_else(invalid)?;
            if !seen.insert(choice.parent_index) || !unchanged(&parent.path) {
                return Err(invalid());
            }
            if choice.add_as_root {
                roots.push(parent.path.clone());
            } else {
                for index in choice.selected_repo_indices.unwrap_or_default() {
                    let path = parent.repos.get(index).ok_or_else(invalid)?;
                    if !unchanged(path) || !is_git_worktree_root(path) {
                        return Err(invalid());
                    }
                    repos.push(registry.resolve_repo_identity(path).await?);
                }
            }
        }
        if roots.is_empty() && repos.is_empty() {
            return Err(invalid());
        }
        commit(registry, roots, repos).await
    }

    pub async fn intake(
        &self,
        registry: &WorkspaceRegistry,
        paths: Vec<PathBuf>,
    ) -> AppResult<IntakeOutcome> {
        let mut parents = vec![];
        let mut repos = vec![];
        let mut skipped = vec![];
        let mut seen = HashSet::new();
        for raw in paths {
            let Ok(path) = std::fs::canonicalize(&raw) else {
                skipped.push(SkippedItem {
                    path: raw,
                    reason: "无法读取目录",
                });
                continue;
            };
            if !seen.insert(path.clone()) {
                continue;
            }
            if !path.is_dir() {
                skipped.push(SkippedItem {
                    path,
                    reason: "不是文件夹",
                });
            } else if path.join(".git").symlink_metadata().is_ok() {
                if is_git_worktree_root(&path) {
                    if let Ok(identity) = registry.resolve_repo_identity(&path).await {
                        repos.push(identity);
                        continue;
                    }
                }
                skipped.push(SkippedItem {
                    path,
                    reason: "仓库元数据无效",
                });
            } else {
                let root = path.clone();
                let discovery =
                    tokio::task::spawn_blocking(move || discover_repos_under_root_bounded(&root))
                        .await
                        .map_err(|_| invalid())?;
                let Ok(found) = discovery else {
                    skipped.push(SkippedItem {
                        path,
                        reason: "无法读取目录",
                    });
                    continue;
                };
                skipped.extend(found.invalid.into_iter().map(|path| SkippedItem {
                    path,
                    reason: "仓库元数据无效",
                }));
                let mut queries = tokio::task::JoinSet::new();
                for (index, repo) in found.repos.iter().cloned().enumerate() {
                    let exec = registry.executor.clone();
                    queries.spawn(async move { (index, list_worktrees(&exec, &repo).await) });
                }
                let mut counts = vec![None; found.repos.len()];
                while let Some(joined) = queries.join_next().await {
                    let (index, result) = joined.map_err(|_| invalid())?;
                    if let Ok(trees) = result {
                        let count = trees.iter().filter(|t| !t.bare && !t.prunable).count();
                        if let Some(main) = trees.iter().find(|t| t.is_main) {
                            counts[index] = Some((main.path.clone(), count));
                        }
                    }
                }
                let mut unique = HashSet::new();
                let mut worktree_count = 0;
                let mut candidates = Vec::new();
                for (repo, info) in found.repos.into_iter().zip(counts) {
                    if let Some((main, count)) = info {
                        if unique.insert(main) {
                            worktree_count += count;
                            candidates.push(repo);
                        }
                    } else {
                        skipped.push(SkippedItem {
                            path: repo,
                            reason: "仓库元数据无效",
                        });
                    }
                }
                if candidates.is_empty() {
                    skipped.push(SkippedItem {
                        path,
                        reason: "未发现 Git 仓库",
                    });
                } else {
                    parents.push(ParentCandidate {
                        name: path
                            .file_name()
                            .unwrap_or(path.as_os_str())
                            .to_string_lossy()
                            .into_owned(),
                        path,
                        repos: candidates,
                        truncated: found.truncated,
                        worktree_count,
                    });
                }
            }
        }
        let committed = if repos.is_empty() {
            None
        } else {
            Some(commit(registry, vec![], repos).await?)
        };
        if parents.is_empty() {
            return Ok(match committed {
                Some(result) => IntakeOutcome::Committed {
                    result,
                    skipped_items: skipped,
                },
                None => IntakeOutcome::Empty {
                    skipped_items: skipped,
                },
            });
        }
        Ok(IntakeOutcome::NeedsConfirmation {
            intake_token: self.issue(parents.clone())?,
            expires_at: (Utc::now() + TimeDelta::seconds(TTL.as_secs() as i64)).to_rfc3339(),
            auto_committed_repo_ids: committed
                .as_ref()
                .map(|r| r.added_repo_ids.clone())
                .unwrap_or_default(),
            auto_committed_snapshot: committed.map(|r| r.snapshot),
            parent_candidates: parents,
            skipped_items: skipped,
        })
    }
}

fn unchanged(path: &Path) -> bool {
    path.is_dir() && path.canonicalize().as_deref().ok() == Some(path)
}

async fn commit(
    registry: &WorkspaceRegistry,
    roots: Vec<PathBuf>,
    repos: Vec<(PathBuf, PathBuf)>,
) -> AppResult<IntakeCommitResult> {
    let mut added_root_ids = Vec::new();
    let mut added_repo_ids = Vec::new();
    for root in roots {
        added_root_ids.push(registry.register_root(&root, None)?);
    }
    for (common, main) in repos {
        let id = registry.register_identity(&common, &main)?;
        if !added_repo_ids.contains(&id) {
            added_repo_ids.push(id);
        }
    }
    let snapshot = registry.scan_workspace().await?;
    for repo in &snapshot.repos {
        if repo
            .root_id
            .as_ref()
            .is_some_and(|id| added_root_ids.contains(id))
            && !added_repo_ids.contains(&repo.id)
        {
            added_repo_ids.push(repo.id.clone());
        }
    }
    let focus_worktree_id = snapshot
        .repos
        .iter()
        .find(|repo| added_repo_ids.len() == 1 && repo.id == added_repo_ids[0])
        .and_then(|repo| repo.worktrees.iter().find(|tree| tree.is_main))
        .map(|tree| tree.id.clone());
    Ok(IntakeCommitResult {
        snapshot,
        added_repo_ids,
        added_root_ids,
        focus_worktree_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn expires_evicts_and_cancels_tokens() {
        let registry = IntakeRegistry::default();
        let first = registry.issue(vec![]).unwrap();
        for _ in 0..CAPACITY {
            registry.issue(vec![]).unwrap();
        }
        assert!(registry.cancel(&first).is_err());
        let token = registry.issue(vec![]).unwrap();
        registry.entries.lock().unwrap().back_mut().unwrap().created -= TTL;
        assert_eq!(
            registry.cancel(&token).unwrap_err().code,
            AppErrorCode::InvalidPath
        );
        let active = registry.issue(vec![]).unwrap();
        registry.cancel(&active).unwrap();
        assert!(registry.cancel(&active).is_err());
    }
}
