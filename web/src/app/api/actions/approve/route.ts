import { NextResponse } from "next/server";
import { approvePendingAction } from "@/lib/workspace-service";

const AGENT_BACKEND_URL = process.env.PACT_AGENT_API_URL || "http://127.0.0.1:8000";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const {
      run_id,
      runId,
      decision = "APPROVED",
      payload_hash,
      payloadHash,
      actionId,
      idempotencyKey,
    } = body;

    const resolvedRunId = run_id || runId;
    const resolvedHash = payload_hash || payloadHash;

    // Route real HITL workflow clearances to the Python LangGraph gateway
    if (resolvedRunId) {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      const authHeader = request.headers.get("authorization");
      if (authHeader) {
        headers["Authorization"] = authHeader;
      }

      const agentRes = await fetch(`${AGENT_BACKEND_URL}/api/approve`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          run_id: resolvedRunId,
          decision,
          payload_hash: resolvedHash,
        }),
      });

      const agentData = await agentRes.json().catch(() => ({}));
      if (!agentRes.ok) {
        return NextResponse.json(
          {
            success: false,
            error: agentData.detail || "Agent approval rejected",
          },
          { status: agentRes.status }
        );
      }

      return NextResponse.json({
        success: true,
        runId: agentData.run_id || resolvedRunId,
        status: agentData.status,
        finalSummary: agentData.final_summary,
        hitlApproval: agentData.pending_approval || null,
        executionPlan: agentData.plan || null,
        executionHistory: agentData.execution_history || [],
        compensatingLog: agentData.compensating_log || [],
        message:
          agentData.final_summary ||
          "Action approved and executed by the PACT agentic engine.",
      });
    }

    // Legacy fallback for static dashboard recommendation cards without a run_id
    const result = approvePendingAction(actionId, idempotencyKey || resolvedHash);

    return NextResponse.json({
      success: true,
      message: "Action approved and dispatched to agentic execution engine.",
      result,
    });
  } catch (error: unknown) {
    const details = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json(
      { error: "Failed to approve action", details },
      { status: 500 }
    );
  }
}
