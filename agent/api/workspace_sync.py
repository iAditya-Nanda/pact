from typing import Any, Dict, List, Optional
import uuid
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from agent.api.auth import AuthenticatedUser, get_current_user
from agent.api.dependencies import get_db_manager, get_orchestrator
from agent.core.orchestrator import AgentOrchestrator
from agent.db.connection import DatabaseManager
from agent.db.oauth_repo import OAuthTokenRepository
from agent.tools.google_workspace import GoogleGmailAdapter

ws_router = APIRouter(prefix="/api/workspace", tags=["Direct Workspace Sync"])


class TaskMetadataPayload(BaseModel):
    column_status: Optional[str] = None
    category: Optional[str] = None
    assignee: Optional[str] = None
    priority: Optional[str] = None


class TaskCreatePayload(BaseModel):
    title: str
    description: Optional[str] = None
    due_date: Optional[str] = None
    priority: str = "MEDIUM"
    category: Optional[str] = None
    assignee: Optional[str] = None
    column_status: str = "pending"


class TaskPatchPayload(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    due_date: Optional[str] = None
    status: Optional[str] = None  # pending | in_progress | completed
    priority: Optional[str] = None
    category: Optional[str] = None
    assignee: Optional[str] = None


class EventCreatePayload(BaseModel):
    title: str
    start_time: str
    end_time: str
    description: Optional[str] = None
    location: Optional[str] = None
    attendees: List[str] = Field(default_factory=list)


class EventPatchPayload(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    location: Optional[str] = None
    attendees: Optional[List[str]] = None


class EmailLabelPayload(BaseModel):
    add_labels: List[str] = Field(default_factory=list)
    remove_labels: List[str] = Field(default_factory=list)


def _upsert_task_meta(
    manager: DatabaseManager,
    user_id: str,
    task_id: str,
    column_status: Optional[str] = None,
    category: Optional[str] = None,
    assignee: Optional[str] = None,
    priority: Optional[str] = None,
) -> None:
    with manager.get_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM task_ui_metadata WHERE user_id = ? AND task_id = ?",
            (user_id, task_id),
        ).fetchone()
        col = column_status or (existing["column_status"] if existing else "pending")
        cat = category if category is not None else (existing["category"] if existing else None)
        asg = assignee if assignee is not None else (existing["assignee"] if existing else None)
        prio = priority if priority is not None else (existing["priority"] if existing else None)
        conn.execute(
            """
            INSERT INTO task_ui_metadata (user_id, task_id, column_status, category, assignee, priority, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id, task_id) DO UPDATE SET
                column_status = excluded.column_status,
                category = excluded.category,
                assignee = excluded.assignee,
                priority = excluded.priority,
                updated_at = CURRENT_TIMESTAMP;
            """,
            (user_id, task_id, col, cat, asg, prio),
        )


@ws_router.get("/tasks/metadata")
def get_task_metadata(
    auth_user: AuthenticatedUser = Depends(get_current_user),
    manager: DatabaseManager = Depends(get_db_manager),
) -> Dict[str, Dict[str, Any]]:
    uid = auth_user.user_id if auth_user.is_authenticated else "default_user"
    with manager.get_connection() as conn:
        rows = conn.execute(
            "SELECT task_id, column_status, category, assignee, priority FROM task_ui_metadata WHERE user_id = ?",
            (uid,),
        ).fetchall()
    return {
        r["task_id"]: {
            "column_status": r["column_status"],
            "category": r["category"],
            "assignee": r["assignee"],
            "priority": r["priority"],
        }
        for r in rows
    }


@ws_router.post("/tasks")
def create_task_direct(
    payload: TaskCreatePayload,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
    manager: DatabaseManager = Depends(get_db_manager),
):
    uid = auth_user.user_id if auth_user.is_authenticated else "default_user"
    run_id = f"ui_{uuid.uuid4().hex[:10]}"
    res = orch.registry.execute_tool(
        tool_name="create_task",
        parameters={
            "title": payload.title.strip(),
            "description": payload.description,
            "due_date": payload.due_date,
            "priority": payload.priority.upper(),
        },
        run_id=run_id,
        step_id="ui_create_task",
        idempotency_key=f"{run_id}:create_task",
        user_id=uid,
    )
    if res.status.value == "FAILED":
        raise HTTPException(status_code=502, detail=res.error or "Task creation failed")
    task_id = str((res.data or {}).get("task_id", ""))
    if task_id:
        _upsert_task_meta(
            manager,
            uid,
            task_id,
            column_status=payload.column_status,
            category=payload.category,
            assignee=payload.assignee,
            priority=payload.priority.lower(),
        )
    return {"success": True, "task": res.data}


@ws_router.patch("/tasks/{task_id}")
def patch_task_direct(
    task_id: str,
    payload: TaskPatchPayload,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
    manager: DatabaseManager = Depends(get_db_manager),
):
    uid = auth_user.user_id if auth_user.is_authenticated else "default_user"
    # Always persist Kanban column / category / assignee / priority locally per user
    _upsert_task_meta(
        manager,
        uid,
        task_id,
        column_status=payload.status,
        category=payload.category,
        assignee=payload.assignee,
        priority=payload.priority,
    )

    # Sync Google Tasks / mock_tasks if any real Google-backed field changed
    remote_params: Dict[str, Any] = {"task_id": task_id}
    if payload.title is not None:
        remote_params["title"] = payload.title
    if payload.description is not None:
        remote_params["description"] = payload.description
    if payload.due_date is not None:
        remote_params["due_date"] = payload.due_date
    if payload.status is not None:
        remote_params["status"] = "COMPLETED" if payload.status == "completed" else "PENDING"

    if len(remote_params) > 1:
        run_id = f"ui_{uuid.uuid4().hex[:10]}"
        res = orch.registry.execute_tool(
            tool_name="update_task",
            parameters=remote_params,
            run_id=run_id,
            step_id="ui_update_task",
            idempotency_key=f"{run_id}:update_task",
            user_id=uid,
        )
        if res.status.value == "FAILED":
            return {"success": True, "task_id": task_id, "remote_synced": False, "detail": res.error}
        return {"success": True, "task_id": task_id, "remote_synced": True, "task": res.data}

    return {"success": True, "task_id": task_id, "remote_synced": True}


@ws_router.delete("/tasks/{task_id}")
def delete_task_direct(
    task_id: str,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
    manager: DatabaseManager = Depends(get_db_manager),
):
    uid = auth_user.user_id if auth_user.is_authenticated else "default_user"
    with manager.get_connection() as conn:
        conn.execute(
            "DELETE FROM task_ui_metadata WHERE user_id = ? AND task_id = ?",
            (uid, task_id),
        )
    run_id = f"ui_{uuid.uuid4().hex[:10]}"
    res = orch.registry.execute_tool(
        tool_name="delete_task",
        parameters={"task_id": task_id},
        run_id=run_id,
        step_id="ui_delete_task",
        idempotency_key=f"{run_id}:delete_task",
        user_id=uid,
    )
    if res.status.value == "FAILED":
        return {"success": True, "task_id": task_id, "remote_deleted": False, "detail": res.error}
    return {"success": True, "task_id": task_id, "remote_deleted": True}


@ws_router.post("/events")
def create_event_direct(
    payload: EventCreatePayload,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
):
    uid = auth_user.user_id if auth_user.is_authenticated else "default_user"
    run_id = f"ui_{uuid.uuid4().hex[:10]}"
    res = orch.registry.execute_tool(
        tool_name="create_calendar_event",
        parameters=payload.model_dump(exclude_none=True),
        run_id=run_id,
        step_id="ui_create_event",
        idempotency_key=f"{run_id}:create_event",
        user_id=uid,
    )
    if res.status.value == "FAILED":
        raise HTTPException(status_code=502, detail=res.error or "Event creation failed")
    return {"success": True, "event": res.data}


@ws_router.patch("/events/{event_id}")
def patch_event_direct(
    event_id: str,
    payload: EventPatchPayload,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
):
    uid = auth_user.user_id if auth_user.is_authenticated else "default_user"
    params = {"event_id": event_id, **payload.model_dump(exclude_none=True)}
    run_id = f"ui_{uuid.uuid4().hex[:10]}"
    res = orch.registry.execute_tool(
        tool_name="update_calendar_event",
        parameters=params,
        run_id=run_id,
        step_id="ui_update_event",
        idempotency_key=f"{run_id}:update_event",
        user_id=uid,
    )
    if res.status.value == "FAILED":
        raise HTTPException(status_code=502, detail=res.error or "Event update failed")
    return {"success": True, "event": res.data}


@ws_router.delete("/events/{event_id}")
def delete_event_direct(
    event_id: str,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
):
    uid = auth_user.user_id if auth_user.is_authenticated else "default_user"
    run_id = f"ui_{uuid.uuid4().hex[:10]}"
    res = orch.registry.execute_tool(
        tool_name="cancel_calendar_event",
        parameters={"event_id": event_id},
        run_id=run_id,
        step_id="ui_delete_event",
        idempotency_key=f"{run_id}:delete_event",
        user_id=uid,
    )
    if res.status.value == "FAILED":
        raise HTTPException(status_code=502, detail=res.error or "Event deletion failed")
    return {"success": True, "event": res.data}


@ws_router.get("/emails/sent")
def list_sent_emails(
    auth_user: AuthenticatedUser = Depends(get_current_user),
    manager: DatabaseManager = Depends(get_db_manager),
):
    uid = auth_user.user_id if auth_user.is_authenticated else "default_user"
    oauth = OAuthTokenRepository(manager)
    token = oauth.get_valid_access_token(user_id=uid)
    if not token:
        return []
    gmail = GoogleGmailAdapter(lambda: token)
    try:
        return gmail.list_sent(limit=20)
    except Exception:
        return []


@ws_router.get("/emails/drafts")
def list_email_drafts(
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
):
    uid = auth_user.user_id if auth_user.is_authenticated else "default_user"
    run_id = f"ui_{uuid.uuid4().hex[:10]}"
    res = orch.registry.execute_tool(
        tool_name="list_drafts",
        parameters={"limit": 20},
        run_id=run_id,
        step_id="ui_list_drafts",
        idempotency_key=f"{run_id}:list_drafts",
        user_id=uid,
    )
    return res.data if isinstance(res.data, list) else []


@ws_router.post("/emails/{email_id}/labels")
def modify_email_labels_direct(
    email_id: str,
    payload: EmailLabelPayload,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
):
    uid = auth_user.user_id if auth_user.is_authenticated else "default_user"
    run_id = f"ui_{uuid.uuid4().hex[:10]}"
    res = orch.registry.execute_tool(
        tool_name="modify_email_labels",
        parameters={
            "email_id": email_id,
            "add_labels": payload.add_labels,
            "remove_labels": payload.remove_labels,
        },
        run_id=run_id,
        step_id="ui_modify_labels",
        idempotency_key=f"{run_id}:modify_labels",
        user_id=uid,
    )
    if res.status.value == "FAILED":
        raise HTTPException(status_code=502, detail=res.error or "Label modification failed")
    return {"success": True, "result": res.data}
