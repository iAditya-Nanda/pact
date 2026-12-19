import { NextResponse } from "next/server";

const AGENT_BACKEND_URL = process.env.PACT_AGENT_API_URL || "http://127.0.0.1:8000";

function forwardHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const auth = request.headers.get("authorization");
  if (auth) headers["Authorization"] = auth;
  return headers;
}

const ALLOWED_ROOTS = new Set(["tasks", "events", "emails"]);

async function proxy(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
  method: "GET" | "POST" | "PATCH" | "DELETE"
) {
  try {
    const { path: segments } = await context.params;
    if (!segments || segments.length === 0 || !ALLOWED_ROOTS.has(segments[0])) {
      return NextResponse.json({ error: "Invalid workspace sync path" }, { status: 400 });
    }
    const targetPath = segments.map(encodeURIComponent).join("/");
    const url = `${AGENT_BACKEND_URL}/api/workspace/${targetPath}`;
    const init: RequestInit = {
      method,
      headers: forwardHeaders(request),
    };
    if (method === "POST" || method === "PATCH") {
      const body = await request.text();
      if (body) init.body = body;
    }
    const res = await fetch(url, init);
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Backend sync failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return proxy(request, context, "GET");
}
export async function POST(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return proxy(request, context, "POST");
}
export async function PATCH(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return proxy(request, context, "PATCH");
}
export async function DELETE(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return proxy(request, context, "DELETE");
}
