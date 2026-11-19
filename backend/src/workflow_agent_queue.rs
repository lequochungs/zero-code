//! Only workflow agent nodes use this queue; chat never acquires these tickets.
use crate::store::WorkflowStore;
use std::{
    fs::File,
    path::{Path, PathBuf},
    sync::Arc,
};

pub struct AgentTicket {
    pub id: i64,
    store: Arc<WorkflowStore>,
    path: PathBuf,
    // Keep the OS lock alive until the agent has finished shutting down.
    _lock: File,
}

impl AgentTicket {
    pub fn enqueue(
        store: Arc<WorkflowStore>,
        data_dir: &Path,
        run_id: &str,
        node_id: &str,
    ) -> Result<Self, String> {
        let dir = data_dir.join("workflow-agent-queue");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let dir = std::fs::canonicalize(dir).map_err(|e| e.to_string())?;
        let path = dir.join(format!("{}.lock", uuid::Uuid::new_v4()));
        let file = std::fs::OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(&path)
            .map_err(|e| e.to_string())?;
        file.lock().map_err(|e| e.to_string())?;
        match store.enqueue_workflow_agent(run_id, node_id, &path) {
            Ok(id) => Ok(Self {
                id,
                store,
                path,
                _lock: file,
            }),
            Err(error) => {
                drop(file);
                let _ = std::fs::remove_file(path);
                Err(error)
            }
        }
    }

    pub fn try_acquire(&self) -> Result<(bool, usize, usize), String> {
        self.store.try_start_workflow_agent(self.id)
    }
}

impl Drop for AgentTicket {
    fn drop(&mut self) {
        self.store.release_workflow_agent(self.id);
        let _ = std::fs::remove_file(&self.path);
    }
}

pub fn parse_limit(raw: &str) -> Result<usize, String> {
    raw.trim()
        .parse::<usize>()
        .ok()
        .filter(|n| (1..=10_000).contains(n))
        .ok_or_else(|| "WORKFLOW_MAX_CONCURRENT_AGENTS must be between 1 and 10000".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (PathBuf, Arc<WorkflowStore>, Vec<String>) {
        let root = std::env::temp_dir().join(format!("zc-agent-queue-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let store = WorkflowStore::open(&root.join("store.db"));
        store
            .save_workflow("id='fixture'\nname='Fixture'\n", None, None)
            .unwrap();
        let runs = (0..4)
            .map(|n| {
                store
                    .create_claimed_run(
                        "fixture",
                        1,
                        "test",
                        &serde_json::json!({}),
                        Some(&format!("issue#{n}")),
                        true,
                    )
                    .unwrap()
            })
            .collect();
        (root, store, runs)
    }

    #[test]
    fn two_slots_and_fifo_are_shared_across_store_connections() {
        let (root, store, runs) = fixture();
        let other = WorkflowStore::open(&root.join("store.db"));
        let a = AgentTicket::enqueue(store.clone(), &root, &runs[0], "implement").unwrap();
        let b = AgentTicket::enqueue(other.clone(), &root, &runs[1], "review").unwrap();
        let c = AgentTicket::enqueue(other.clone(), &root, &runs[2], "implement").unwrap();
        let d = AgentTicket::enqueue(store.clone(), &root, &runs[3], "agent").unwrap();
        assert!(a.try_acquire().unwrap().0);
        assert!(b.try_acquire().unwrap().0);
        assert_eq!(c.try_acquire().unwrap(), (false, 1, 2));
        assert_eq!(d.try_acquire().unwrap(), (false, 2, 2));
        drop(a);
        assert!(
            !d.try_acquire().unwrap().0,
            "Later requests cannot jump the queue"
        );
        assert!(c.try_acquire().unwrap().0);
        drop(b);
        assert!(d.try_acquire().unwrap().0);
        drop((c, d, store, other));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cancelling_a_waiter_releases_its_ticket_and_crashed_owners_are_reclaimed() {
        let (root, store, runs) = fixture();
        store.set_workflow_agent_limit(1).unwrap();
        let a = AgentTicket::enqueue(store.clone(), &root, &runs[0], "agent").unwrap();
        let b = AgentTicket::enqueue(store.clone(), &root, &runs[1], "agent").unwrap();
        let c = AgentTicket::enqueue(store.clone(), &root, &runs[2], "agent").unwrap();
        assert!(a.try_acquire().unwrap().0);
        assert!(!b.try_acquire().unwrap().0);
        drop(b);
        // Simulate process death: the DB row remains but its OS lock is gone.
        a._lock.unlock().unwrap();
        assert!(c.try_acquire().unwrap().0);
        drop((a, c, store));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn limit_changes_are_shared_and_shrinking_does_not_kill_active_agents() {
        let (root, store, runs) = fixture();
        let other = WorkflowStore::open(&root.join("store.db"));
        let a = AgentTicket::enqueue(store.clone(), &root, &runs[0], "agent").unwrap();
        let b = AgentTicket::enqueue(store.clone(), &root, &runs[1], "agent").unwrap();
        let c = AgentTicket::enqueue(other.clone(), &root, &runs[2], "agent").unwrap();
        assert!(a.try_acquire().unwrap().0);
        assert!(b.try_acquire().unwrap().0);
        other.set_workflow_agent_limit(1).unwrap();
        assert!(!c.try_acquire().unwrap().0);
        assert!(a.try_acquire().unwrap().0);
        drop(a);
        assert!(!c.try_acquire().unwrap().0);
        other.set_workflow_agent_limit(2).unwrap();
        assert!(c.try_acquire().unwrap().0);
        drop((b, c, store, other));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn concurrency_configuration_rejects_invalid_values() {
        assert_eq!(parse_limit(" 2 ").unwrap(), 2);
        for value in ["", "0", "-1", "abc", "1.5", "10001"] {
            assert!(parse_limit(value).is_err());
        }
    }

    #[test]
    fn rolling_upgrade_preserves_capacity_for_old_worker_runs() {
        let (root, store, runs) = fixture();
        let (_, version) = store.save_workflow(
            "id='fixture'\nname='Fixture'\n[[nodes]]\nid='agent'\ntype='agent'\nprompt='fixture'\n",
            None, None,
        ).unwrap();
        let legacy = store
            .create_claimed_run(
                "fixture",
                version,
                "legacy-worker",
                &serde_json::json!({}),
                None,
                true,
            )
            .unwrap();
        let connection = rusqlite::Connection::open(root.join("store.db")).unwrap();
        connection
            .execute(
                "UPDATE runs SET agent_queue_managed=0 WHERE id=?1",
                [&legacy],
            )
            .unwrap();
        let ticket = AgentTicket::enqueue(store.clone(), &root, &runs[0], "agent").unwrap();
        assert!(!ticket.try_acquire().unwrap().0);
        store.update_run_status(&legacy, "succeeded", None);
        assert!(ticket.try_acquire().unwrap().0);
        drop((ticket, store, connection));
        std::fs::remove_dir_all(root).unwrap();
    }
}
