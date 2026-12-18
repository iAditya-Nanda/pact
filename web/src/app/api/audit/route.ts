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
    const { searchParams } = new URL(request.url);
    const runId = searchParams.get("runId");
    const headers = forwardHeaders(request);

    if (runId) {
      const res = await fetch(
        `${AGENT_BACKEND_URL}/api/audit/runs/${encodeURIComponent(runId)}`,
        { headers }
      );
      const data = await res.json().catch(() => []);
      return NextResponse.json(data, { status: res.status });
    }

    const [tracesRes, metricsRes, securityRes] = await Promise.all([
      fetch(`${AGENT_BACKEND_URL}/api/telemetry/traces?limit=15`, { headers }),
      fetch(`${AGENT_BACKEND_URL}/api/telemetry/metrics`, { headers }),
      fetch(`${AGENT_BACKEND_URL}/api/security/events?limit=10`, { headers }),
    ]);

    const traces = tracesRes.ok ? await tracesRes.json() : [];
    const metrics = metricsRes.ok ? await metricsRes.json() : null;
    const securityEvents = securityRes.ok ? await securityRes.json() : [];
    return NextResponse.json({ traces, metrics, securityEvents });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Audit request failed";
    return NextResponse.json({ traces: [], metrics: null, error: message }, { status: 502 });
  }
}
