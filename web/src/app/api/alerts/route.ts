import { NextResponse } from "next/server";

const AGENT_BACKEND_URL = process.env.PACT_AGENT_API_URL || "http://127.0.0.1:8000";

function forwardHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const auth = request.headers.get("authorization");
  if (auth) headers["Authorization"] = auth;
  return headers;
}

export async function GET(request: Request) {
  try {
    const res = await fetch(`${AGENT_BACKEND_URL}/api/alerts`, {
      headers: forwardHeaders(request),
    });
    const data = await res.json().catch(() => []);
    return NextResponse.json(data, { status: res.status });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Backend request failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { action = "scan", alertId, userId = "default_user" } = body;
    const headers = forwardHeaders(request);

    if (action === "dismiss") {
      if (!alertId) {
        return NextResponse.json({ error: "alertId is required" }, { status: 400 });
      }
      const res = await fetch(
        `${AGENT_BACKEND_URL}/api/alerts/${encodeURIComponent(alertId)}/dismiss`,
        { method: "POST", headers }
      );
      const data = await res.json().catch(() => ({}));
      return NextResponse.json(data, { status: res.status });
    }

    const res = await fetch(
      `${AGENT_BACKEND_URL}/api/alerts/scan?user_id=${encodeURIComponent(userId)}`,
      { method: "POST", headers }
    );
    const data = await res.json().catch(() => []);
    return NextResponse.json(data, { status: res.status });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Backend request failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
