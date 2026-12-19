import asyncio
import json
import uuid
from typing import List
from fastapi import APIRouter, Depends, HTTPException, Query
from sse_starlette.sse import EventSourceResponse

from agent.api.auth import (
    AuthenticatedUser,
    get_current_user,
    resolve_authorized_user_id,
)
from agent.api.dependencies import (
    get_alerts_repo,
    get_audit_repo,
    get_db_manager,
    get_metrics_collector,
    get_orchestrator,
    get_pref_repo,
    get_scanner,
    get_security_sanitizer,
    get_tracer,
)
from agent.api.events import event_broadcaster, sync_gen_to_async
from agent.api.rate_limit import enforce_rate_limit
from agent.api.schemas import (
    AlertDismissResponse,
    AlertResponse,
    ApprovalRequestModel,
    ChatRequest,
    ChatResponse,
    GoogleOAuthStatusResponse,
    GoogleOAuthStoreRequest,
    HealthResponse,
    PreferenceCreateRequest,
    PreferenceResponse,
    RollbackRequest,
    RollbackResponse,
)
from agent.core.orchestrator import AgentOrchestrator
from agent.db.alerts_repo import AlertsRepository
from agent.db.audit_repo import AuditRepository
from agent.db.connection import DatabaseManager
from agent.db.oauth_repo import OAuthTokenRepository
from agent.db.preferences_repo import PreferencesRepository
from agent.engine.router import llm_router
from agent.models.preferences import UserPreference
from agent.proactive.scanner import ProactiveScanner
from agent.security.sanitizer import SecuritySanitizer
from agent.telemetry.metrics import MetricsCollector
from agent.telemetry.models import SystemMetrics, TraceTree
from agent.telemetry.tracer import Tracer

router = APIRouter(prefix="/api", tags=["Agentic Workflow Gateway"])


@router.get("/health", response_model=HealthResponse)
def health_check(
    orch: AgentOrchestrator = Depends(get_orchestrator),
    manager: DatabaseManager = Depends(get_db_manager),
):
    """Health and readiness probe inspecting DB, two-tier LLM runtime, and active tools."""
    db_status = "connected" if (manager.is_postgres or manager.db_path.exists()) else "uninitialized"
    active_tools = list(orch.registry._tools.keys())
    return HealthResponse(
        status="healthy",
        database=db_status,
        llm_engine=llm_router.health_summary(),
        active_tools=active_tools,
    )


@router.post("/oauth/google", response_model=GoogleOAuthStatusResponse)
def store_google_oauth_tokens(
    req: GoogleOAuthStoreRequest,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    manager: DatabaseManager = Depends(get_db_manager),
):
    """Encrypt and store per-user Google Workspace OAuth tokens in the server vault."""
    repo = OAuthTokenRepository(manager)
    repo.upsert_tokens(
        user_id=auth_user.user_id,
        access_token=req.access_token,
        refresh_token=req.refresh_token,
        expires_in_seconds=req.expires_in_seconds,
        scopes=req.scopes,
    )
    status = repo.get_status(user_id=auth_user.user_id)
    return GoogleOAuthStatusResponse(**status)


@router.get("/oauth/google/status", response_model=GoogleOAuthStatusResponse)
def get_google_oauth_status(
    auth_user: AuthenticatedUser = Depends(get_current_user),
    manager: DatabaseManager = Depends(get_db_manager),
):
    """Check whether the authenticated user has connected Google Workspace credentials."""
    repo = OAuthTokenRepository(manager)
    status = repo.get_status(user_id=auth_user.user_id)
    return GoogleOAuthStatusResponse(**status)


@router.post("/chat", response_model=ChatResponse, dependencies=[Depends(enforce_rate_limit)])
def execute_chat(
    req: ChatRequest,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
):
    """Execute workflow to completion or suspend at HITL policy gate."""
    effective_user_id = resolve_authorized_user_id(auth_user, req.user_id)
    try:
        result = orch.run(
            req.instruction,
            user_id=effective_user_id,
            run_id=req.run_id,
            client_request_id=req.client_request_id,
            conversation_history=req.conversation_history,
            timezone_name=req.timezone,
            active_app=req.active_app,
        )
        event_broadcaster.broadcast_threadsafe(
            "audit_update",
            {"run_id": result.get("run_id", ""), "status": result.get("status", "UNKNOWN")},
            user_id=effective_user_id,
        )
        return ChatResponse(
            run_id=result.get("run_id", ""),
            status=result.get("status", "UNKNOWN"),
            raw_instruction=result.get("raw_instruction", req.instruction),
            intent=result.get("intent"),
            plan=result.get("plan"),
            pending_approval=result.get("pending_approval"),
            execution_history=result.get("execution_history", []),
            compensating_log=result.get("compensating_log", []),
            final_summary=result.get("final_summary"),
            error=result.get("error"),
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/chat/stream", dependencies=[Depends(enforce_rate_limit)])
def stream_chat(
    req: ChatRequest,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
):
    """Stream discrete graph node transitions over Server-Sent Events (SSE)."""
    effective_user_id = resolve_authorized_user_id(auth_user, req.user_id)
    sync_gen = orch.stream_run(
        req.instruction,
        user_id=effective_user_id,
        run_id=req.run_id,
        client_request_id=req.client_request_id,
    )
    return EventSourceResponse(sync_gen_to_async(sync_gen))


@router.post("/approve", response_model=ChatResponse)
def approve_action(
    req: ApprovalRequestModel,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
):
    """Human-in-the-Loop clearance gate with SHA-256 payload verification."""
    caller_id = auth_user.user_id if auth_user.is_authenticated else None
    try:
        result = orch.approve_and_resume(
            run_id=req.run_id,
            decision=req.decision,
            payload_hash=req.payload_hash,
            caller_user_id=caller_id,
        )
        orch.engine.context_builder.invalidate(caller_id)
        event_broadcaster.broadcast_threadsafe(
            "audit_update",
            {"run_id": result.get("run_id", req.run_id), "status": result.get("status", "UNKNOWN")},
            user_id=caller_id,
        )
        return ChatResponse(
            run_id=result.get("run_id", req.run_id),
            status=result.get("status", "UNKNOWN"),
            raw_instruction=result.get("raw_instruction", ""),
            intent=result.get("intent"),
            plan=result.get("plan"),
            pending_approval=result.get("pending_approval"),
            execution_history=result.get("execution_history", []),
            compensating_log=result.get("compensating_log", []),
            final_summary=result.get("final_summary"),
            error=result.get("error"),
        )
    except PermissionError as pe:
        raise HTTPException(status_code=403, detail=str(pe))
    except ValueError as ve:
        raise HTTPException(status_code=404, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/approve/stream")
def stream_approve_action(
    req: ApprovalRequestModel,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
):
    """Stream resumption of an approved workflow step-by-step over SSE."""
    try:
        sync_gen = orch.stream_approve(
            run_id=req.run_id,
            decision=req.decision,
            payload_hash=req.payload_hash,
        )
        return EventSourceResponse(sync_gen_to_async(sync_gen))
    except PermissionError as pe:
        raise HTTPException(status_code=403, detail=str(pe))
    except ValueError as ve:
        raise HTTPException(status_code=404, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/rollback", response_model=RollbackResponse)
def rollback_action(
    req: RollbackRequest,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
):
    """Idempotent 1-Click Compensating Rollback in reverse chronological order."""
    caller_id = auth_user.user_id if auth_user.is_authenticated else None
    try:
        result = orch.revert_run(req.run_id, caller_user_id=caller_id)
        orch.engine.context_builder.invalidate(caller_id)
        event_broadcaster.broadcast_threadsafe(
            "audit_update",
            {"run_id": result["run_id"], "status": result["status"]},
            user_id=caller_id,
        )
        return RollbackResponse(
            run_id=result["run_id"],
            status=result["status"],
            reverted_count=result["reverted_count"],
            reverted_actions=result.get("reverted_actions", []),
        )
    except PermissionError as pe:
        raise HTTPException(status_code=403, detail=str(pe))
    except ValueError as ve:
        raise HTTPException(status_code=404, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/preferences", response_model=List[PreferenceResponse])
def list_preferences(
    user_id: str = Query("default_user"),
    auth_user: AuthenticatedUser = Depends(get_current_user),
    repo: PreferencesRepository = Depends(get_pref_repo),
):
    effective_user_id = resolve_authorized_user_id(auth_user, user_id)
    prefs = repo.list_active(user_id=effective_user_id)
    return [
        PreferenceResponse(
            preference_id=p.preference_id,
            user_id=p.user_id,
            scope=p.scope.value if hasattr(p.scope, "value") else str(p.scope),
            rule_key=p.rule_key,
            description=p.description,
            constraint_type=p.constraint_type.value if hasattr(p.constraint_type, "value") else str(p.constraint_type),
            parameters=p.parameters,
            allowed_overrides=p.allowed_overrides,
            is_active=p.is_active,
        )
        for p in prefs
    ]


@router.post("/preferences", response_model=PreferenceResponse)
def create_preference(
    req: PreferenceCreateRequest,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    repo: PreferencesRepository = Depends(get_pref_repo),
):
    effective_user_id = resolve_authorized_user_id(auth_user, req.user_id)
    pref_id = f"pref_{uuid.uuid4().hex[:8]}"
    pref = UserPreference(
        preference_id=pref_id,
        user_id=effective_user_id,
        scope=req.scope,
        rule_key=req.rule_key,
        description=req.description,
        constraint_type=req.constraint_type,
        parameters=req.parameters,
        allowed_overrides=req.allowed_overrides,
        is_active=req.is_active,
    )
    saved = repo.create_or_update(pref)
    return PreferenceResponse(
        preference_id=saved.preference_id,
        user_id=saved.user_id,
        scope=saved.scope.value if hasattr(saved.scope, "value") else str(saved.scope),
        rule_key=saved.rule_key,
        description=saved.description,
        constraint_type=saved.constraint_type.value if hasattr(saved.constraint_type, "value") else str(saved.constraint_type),
        parameters=saved.parameters,
        allowed_overrides=saved.allowed_overrides,
        is_active=saved.is_active,
    )


@router.delete("/preferences/{pref_id}")
def delete_preference(
    pref_id: str,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    repo: PreferencesRepository = Depends(get_pref_repo),
):
    existing = repo.get_by_id(pref_id)
    if not existing:
        raise HTTPException(status_code=404, detail=f"Preference '{pref_id}' not found")
    if auth_user.is_authenticated and existing.user_id != auth_user.user_id:
        raise HTTPException(status_code=403, detail="Forbidden: cannot delete another user's preference")

    success = repo.delete(pref_id)
    if not success:
        raise HTTPException(status_code=404, detail=f"Preference '{pref_id}' not found")
    return {"preference_id": pref_id, "status": "DELETED"}


@router.get("/approvals/pending")
def list_pending_approvals(
    auth_user: AuthenticatedUser = Depends(get_current_user),
    orch: AgentOrchestrator = Depends(get_orchestrator),
    alerts_svc: AlertsRepository = Depends(get_alerts_repo),
    manager: DatabaseManager = Depends(get_db_manager),
):
    """Unified queue of everything awaiting user approval across HITL runs and proactive alerts."""
    user_filter = auth_user.user_id if auth_user.is_authenticated else None
    items: List[dict] = []

    # 1. Active suspended LangGraph HITL runs
    try:
        with manager.get_connection() as conn:
            if user_filter:
                rows = conn.execute(
                    "SELECT DISTINCT thread_id FROM checkpoints ORDER BY rowid DESC LIMIT 40;"
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT DISTINCT thread_id FROM checkpoints ORDER BY rowid DESC LIMIT 40;"
                ).fetchall()
        for r in rows:
            tid = str(r["thread_id"])
            try:
                state = orch.app.get_state({"configurable": {"thread_id": tid}})
                if not state or not state.values:
                    continue
                vals = state.values
                if user_filter and vals.get("user_id") != user_filter:
                    continue
                pending = None
                for task in getattr(state, "tasks", []) or []:
                    if hasattr(task, "interrupts") and task.interrupts:
                        ival = task.interrupts[0].value
                        if isinstance(ival, dict) and "request" in ival:
                            pending = ival["request"]
                            break
                if pending:
                    items.append(
                        {
                            "kind": "hitl_run",
                            "id": pending.get("approval_id") or tid,
                            "run_id": tid,
                            "tool_name": pending.get("tool_name"),
                            "summary": pending.get("summary") or f"Approve {pending.get('tool_name')}",
                            "payload_hash": pending.get("payload_hash"),
                            "payload": pending.get("payload"),
                            "is_reversible": pending.get("is_reversible", True),
                            "policy_warnings": pending.get("policy_warnings", []),
                        }
                    )
            except Exception:
                continue
    except Exception:
        pass

    # 2. Unresolved proactive alerts requiring user action
    for a in alerts_svc.list_unresolved(user_id=user_filter):
        items.append(
            {
                "kind": "proactive_alert",
                "id": a.alert_id,
                "alert_id": a.alert_id,
                "alert_type": a.alert_type.value if hasattr(a.alert_type, "value") else str(a.alert_type),
                "severity": a.severity.value if hasattr(a.severity, "value") else str(a.severity),
                "title": a.title,
                "description": a.description,
                "detected_entities": a.detected_entities,
                "proposed_resolution": a.proposed_resolution,
                "proposed_action": a.proposed_action,
            }
        )
    return items


@router.get("/alerts", response_model=List[AlertResponse])
def list_alerts(
    auth_user: AuthenticatedUser = Depends(get_current_user),
    repo: AlertsRepository = Depends(get_alerts_repo),
):
    user_filter = auth_user.user_id if auth_user.is_authenticated else None
    alerts = repo.list_unresolved(user_id=user_filter)
    return [
        AlertResponse(
            alert_id=a.alert_id,
            alert_type=a.alert_type.value if hasattr(a.alert_type, "value") else str(a.alert_type),
            severity=a.severity.value if hasattr(a.severity, "value") else str(a.severity),
            title=a.title,
            description=a.description,
            detected_entities=a.detected_entities,
            proposed_resolution=a.proposed_resolution,
            proposed_action=a.proposed_action,
            status=a.status,
            created_at=a.created_at,
        )
        for a in alerts
    ]


@router.post("/alerts/{alert_id}/dismiss", response_model=AlertDismissResponse)
def dismiss_alert(
    alert_id: str,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    repo: AlertsRepository = Depends(get_alerts_repo),
):
    user_filter = auth_user.user_id if auth_user.is_authenticated else None
    success = repo.update_status(alert_id, "DISMISSED", user_id=user_filter)
    if not success:
        raise HTTPException(status_code=404, detail=f"Alert '{alert_id}' not found")
    return AlertDismissResponse(alert_id=alert_id, status="DISMISSED")


@router.post("/alerts/scan", response_model=List[AlertResponse], dependencies=[Depends(enforce_rate_limit)])
async def trigger_proactive_scan(
    user_id: str = Query("default_user"),
    auth_user: AuthenticatedUser = Depends(get_current_user),
    scanner: ProactiveScanner = Depends(get_scanner),
    repo: AlertsRepository = Depends(get_alerts_repo),
):
    effective_user_id = resolve_authorized_user_id(auth_user, user_id)
    detected = scanner.scan_all(user_id=effective_user_id)
    saved_alerts = []
    for alert in detected:
        repo.create_alert(alert, user_id=effective_user_id)
        saved_alerts.append(alert)
        await event_broadcaster.broadcast(
            "proactive_alert",
            alert.model_dump(mode="json"),
            user_id=effective_user_id,
        )
    return [
        AlertResponse(
            alert_id=a.alert_id,
            alert_type=a.alert_type.value if hasattr(a.alert_type, "value") else str(a.alert_type),
            severity=a.severity.value if hasattr(a.severity, "value") else str(a.severity),
            title=a.title,
            description=a.description,
            detected_entities=a.detected_entities,
            proposed_resolution=a.proposed_resolution,
            proposed_action=a.proposed_action,
            status=a.status,
            created_at=a.created_at,
        )
        for a in saved_alerts
    ]


@router.get("/events")
async def sse_global_events(auth_user: AuthenticatedUser = Depends(get_current_user)):
    """User-scoped Server-Sent Events stream for real-time alerts, traces, and workspace updates."""
    sub_user_id = auth_user.user_id if auth_user.is_authenticated else None

    async def event_generator():
        q = await event_broadcaster.subscribe(user_id=sub_user_id)
        try:
            yield {"event": "connected", "data": json.dumps({"status": "connected", "user_id": sub_user_id})}
            while True:
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=20.0)
                    yield msg
                except asyncio.TimeoutError:
                    yield {"event": "ping", "data": "{}"}
        finally:
            await event_broadcaster.unsubscribe(q, user_id=sub_user_id)

    return EventSourceResponse(event_generator())


@router.get("/telemetry/metrics", response_model=SystemMetrics)
def get_system_telemetry_metrics(
    auth_user: AuthenticatedUser = Depends(get_current_user),
    collector: MetricsCollector = Depends(get_metrics_collector),
):
    return collector.get_system_metrics()


@router.get("/telemetry/traces")
def list_execution_traces(
    limit: int = Query(20, ge=1, le=100),
    auth_user: AuthenticatedUser = Depends(get_current_user),
    tracer_svc: Tracer = Depends(get_tracer),
):
    return tracer_svc.list_recent_traces(limit=limit)


@router.get("/telemetry/traces/{trace_id}", response_model=TraceTree)
def get_trace_tree(
    trace_id: str,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    tracer_svc: Tracer = Depends(get_tracer),
):
    tree = tracer_svc.get_trace(trace_id)
    if not tree:
        raise HTTPException(status_code=404, detail=f"Trace '{trace_id}' not found")
    return tree


@router.get("/audit/runs/{run_id}")
def get_run_audit_trail(
    run_id: str,
    auth_user: AuthenticatedUser = Depends(get_current_user),
    audit_svc: AuditRepository = Depends(get_audit_repo),
):
    user_filter = auth_user.user_id if auth_user.is_authenticated else None
    history = audit_svc.get_run_history(run_id, user_id=user_filter)
    if not history:
        raise HTTPException(status_code=404, detail=f"No audit records found for run '{run_id}'")
    return history


@router.get("/security/events")
def list_security_events(
    limit: int = Query(50, ge=1, le=200),
    auth_user: AuthenticatedUser = Depends(get_current_user),
    sanitizer_svc: SecuritySanitizer = Depends(get_security_sanitizer),
):
    return sanitizer_svc.list_security_events(limit=limit)
