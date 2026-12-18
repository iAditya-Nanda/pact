import { NextResponse } from "next/server";

const AGENT_BACKEND_URL = process.env.PACT_AGENT_API_URL || "http://127.0.0.1:8000";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const auth = request.headers.get("authorization");
    if (auth) headers["Authorization"] = auth;

    const res = await fetch(`${AGENT_BACKEND_URL}/api/oauth/google`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        access_token: body.accessToken || body.access_token,
        refresh_token: body.refreshToken || body.refresh_token || null,
        expires_in_seconds: body.expiresInSeconds || 3600,
        scopes: body.scopes || ["gmail.modify", "calendar", "tasks"],
      }),
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 502 });
  }
}
