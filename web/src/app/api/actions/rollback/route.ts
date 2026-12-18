import { NextResponse } from "next/server";

const AGENT_BACKEND_URL = process.env.PACT_AGENT_API_URL || "http://127.0.0.1:8000";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const runId = body.run_id || body.runId;
    if (!runId) {
      return NextResponse.json(
        { success: false, error: "run_id is required for rollback" },
        { status: 400 }
      );
    }

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const authHeader = request.headers.get("authorization");
    if (authHeader) {
      headers["Authorization"] = authHeader;
    }

    const res = await fetch(`${AGENT_BACKEND_URL}/api/rollback`, {
      method: "POST",
      headers,
      body: JSON.stringify({ run_id: runId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return NextResponse.json(
        { success: false, error: data.detail || "Rollback failed" },
        { status: res.status }
      );
    }

    return NextResponse.json({ success: true, ...data });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: "Failed to execute rollback", details: error.message },
      { status: 500 }
    );
  }
}
