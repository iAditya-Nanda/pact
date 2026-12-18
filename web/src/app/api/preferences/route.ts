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
    const userId = searchParams.get("userId") || searchParams.get("user_id") || "default_user";
    const res = await fetch(
      `${AGENT_BACKEND_URL}/api/preferences?user_id=${encodeURIComponent(userId)}`,
      { headers: forwardHeaders(request) }
    );
    const data = await res.json().catch(() => []);
    return NextResponse.json(data, { status: res.status });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 502 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const res = await fetch(`${AGENT_BACKEND_URL}/api/preferences`, {
      method: "POST",
      headers: forwardHeaders(request),
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 502 });
  }
}

export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const prefId = searchParams.get("id");
    if (!prefId) {
      return NextResponse.json({ error: "Preference id is required" }, { status: 400 });
    }
    const res = await fetch(
      `${AGENT_BACKEND_URL}/api/preferences/${encodeURIComponent(prefId)}`,
      { method: "DELETE", headers: forwardHeaders(request) }
    );
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 502 });
  }
}
