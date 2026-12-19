from datetime import datetime, timedelta, timezone
import uuid
from typing import List, Dict, Any, Optional
from agent.db.connection import DatabaseManager, db_manager
from agent.db.schema import sync_sqlite_to_workspace_json
from agent.tools.base import ITaskService, TaskItem


class MockTaskAdapter(ITaskService):
    def __init__(self, manager: DatabaseManager = db_manager):
        self.manager = manager

    def list_tasks(
        self,
        status: Optional[str] = None,
        priority: Optional[str] = None,
    ) -> List[TaskItem]:
        query = "SELECT * FROM mock_tasks WHERE 1=1"
        params = []
        if status:
            query += " AND status = ?"
            params.append(status)
        if priority:
            query += " AND priority = ?"
            params.append(priority)
        query += " ORDER BY due_date ASC;"

        with self.manager.get_connection() as conn:
            rows = conn.execute(query, params).fetchall()
            return [self._row_to_model(r) for r in rows]

    def create_task(
        self,
        title: Optional[str] = None,
        description: Optional[str] = None,
        due_date: Optional[str] = None,
        priority: str = "MEDIUM",
        idempotency_key: str = "",
        **kwargs,
    ) -> TaskItem:
        task_id = f"task_{uuid.uuid4().hex[:8]}"
        t_title = title or kwargs.get("name") or kwargs.get("task_name") or "Follow-up Action"
        default_due = (datetime.now(timezone.utc) + timedelta(hours=6)).strftime("%Y-%m-%d %H:%M:%S")
        d_due = due_date or kwargs.get("due") or default_due
        with self.manager.get_connection() as conn:
            conn.execute(
                """
                INSERT INTO mock_tasks 
                (task_id, title, description, due_date, priority, status)
                VALUES (?, ?, ?, ?, ?, 'PENDING');
                """,
                (task_id, t_title, description, d_due, priority),
            )
        sync_sqlite_to_workspace_json(self.manager)
        return TaskItem(
            task_id=task_id,
            title=t_title,
            description=description,
            due_date=d_due,
            priority=priority,
            status="PENDING",
        )

    def _resolve_task(self, conn, task_id: Optional[str], kwargs: Dict[str, Any]):
        tid = task_id or kwargs.get("id")
        if tid:
            row = conn.execute("SELECT * FROM mock_tasks WHERE task_id = ? LIMIT 1", (tid,)).fetchone()
            if row:
                return row
        term = str(tid or kwargs.get("title") or kwargs.get("query") or "").strip()
        if term:
            rows = conn.execute(
                "SELECT * FROM mock_tasks WHERE title LIKE ? OR description LIKE ? LIMIT 2",
                (f"%{term}%", f"%{term}%"),
            ).fetchall()
            if len(rows) == 1:
                return rows[0]
            if len(rows) > 1:
                raise ValueError(f"Ambiguous task matching '{term}'.")
        raise ValueError(f"Task '{term or 'unspecified'}' not found.")

    def complete_task(
        self,
        task_id: Optional[str] = None,
        idempotency_key: str = "",
        **kwargs,
    ) -> Dict[str, Any]:
        with self.manager.get_connection() as conn:
            existing = self._resolve_task(conn, task_id, kwargs)
            tid = existing["task_id"]
            conn.execute(
                "UPDATE mock_tasks SET status = 'COMPLETED' WHERE task_id = ?",
                (tid,),
            )
        sync_sqlite_to_workspace_json(self.manager)
        return {
            "task_id": tid,
            "title": existing["title"],
            "status": "COMPLETED",
            "completed": True,
            "compensating_action": {
                "tool_name": "reopen_task",
                "parameters": {"task_id": tid},
            },
        }

    def reopen_task(
        self,
        task_id: Optional[str] = None,
        idempotency_key: str = "",
        **kwargs,
    ) -> Dict[str, Any]:
        with self.manager.get_connection() as conn:
            existing = self._resolve_task(conn, task_id, kwargs)
            tid = existing["task_id"]
            conn.execute(
                "UPDATE mock_tasks SET status = 'PENDING' WHERE task_id = ?",
                (tid,),
            )
        sync_sqlite_to_workspace_json(self.manager)
        return {"task_id": tid, "status": "PENDING", "completed": False}

    def update_task(
        self,
        task_id: Optional[str] = None,
        title: Optional[str] = None,
        description: Optional[str] = None,
        due_date: Optional[str] = None,
        status: Optional[str] = None,
        priority: Optional[str] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        with self.manager.get_connection() as conn:
            existing = self._resolve_task(conn, task_id, kwargs)
            tid = existing["task_id"]
            n_title = title if title is not None else existing["title"]
            n_desc = description if description is not None else existing["description"]
            n_due = due_date if due_date is not None else existing["due_date"]
            n_status = status.upper() if status is not None else existing["status"]
            n_priority = priority.upper() if priority is not None else existing["priority"]
            conn.execute(
                """
                UPDATE mock_tasks
                SET title = ?, description = ?, due_date = ?, status = ?, priority = ?
                WHERE task_id = ?;
                """,
                (n_title, n_desc, n_due, n_status, n_priority, tid),
            )
        sync_sqlite_to_workspace_json(self.manager)
        return {
            "task_id": tid,
            "title": n_title,
            "description": n_desc,
            "due_date": n_due,
            "status": n_status,
            "priority": n_priority,
        }

    def delete_task(
        self,
        task_id: Optional[str] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        with self.manager.get_connection() as conn:
            existing = self._resolve_task(conn, task_id, kwargs)
            tid = existing["task_id"]
            conn.execute("DELETE FROM mock_tasks WHERE task_id = ?", (tid,))
        sync_sqlite_to_workspace_json(self.manager)
        return {
            "task_id": tid,
            "title": existing["title"],
            "status": "DELETED",
            "compensating_action": {
                "tool_name": "create_task",
                "parameters": {
                    "title": existing["title"],
                    "description": existing["description"],
                    "due_date": existing["due_date"],
                    "priority": existing["priority"],
                },
            },
        }

    def _row_to_model(self, row) -> TaskItem:
        return TaskItem(
            task_id=row["task_id"],
            title=row["title"],
            description=row["description"],
            due_date=row["due_date"],
            priority=row["priority"],
            status=row["status"],
        )
