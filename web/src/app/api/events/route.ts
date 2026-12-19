export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const AGENT_BACKEND_URL = process.env.PACT_AGENT_API_URL || "http://127.0.0.1:8000";

export async function GET(request: Request) {
  const headers: Record<string, string> = {
    Accept: "text/event-stream",
    "Cache-Control": "no-cache",
  };
  const auth = request.headers.get("authorization");
  if (auth) {
    headers["Authorization"] = auth;
  }

  try {
    const upstream = await fetch(`${AGENT_BACKEND_URL}/api/events`, {
      method: "GET",
      headers,
      signal: request.signal,
      cache: "no-store",
    });

    if (!upstream.ok || !upstream.body) {
      return new Response(
        `event: error\ndata: ${JSON.stringify({ status: upstream.status })}\n\n`,
        {
          status: upstream.status || 502,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        }
      );
    }

    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch {
    return new Response(
      `event: error\ndata: ${JSON.stringify({ error: "Agent SSE backend unreachable" })}\n\n`,
      {
        status: 502,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      }
    );
  }
}
