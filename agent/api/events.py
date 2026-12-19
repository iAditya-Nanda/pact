import asyncio
import json
import threading
from typing import Any, AsyncGenerator, Dict, List, Optional


class EventBroadcaster:
    """
    Thread-safe, user-scoped in-memory Pub/Sub broadcaster for live SSE dashboard updates.
    Supports publishing from both FastAPI async handlers and sync background threads
    (such as APScheduler jobs) via call_soon_threadsafe.
    """

    def __init__(self):
        self._subscribers: Dict[Optional[str], List[asyncio.Queue]] = {}
        self._lock = threading.Lock()
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def set_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    async def subscribe(self, user_id: Optional[str] = None) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=100)
        with self._lock:
            if self._loop is None:
                try:
                    self._loop = asyncio.get_running_loop()
                except RuntimeError:
                    pass
            self._subscribers.setdefault(user_id, []).append(q)
        return q

    async def unsubscribe(self, q: asyncio.Queue, user_id: Optional[str] = None) -> None:
        with self._lock:
            bucket = self._subscribers.get(user_id)
            if bucket and q in bucket:
                bucket.remove(q)
                if not bucket:
                    self._subscribers.pop(user_id, None)

    def _enqueue_nowait(self, sse_event: Dict[str, str], user_id: Optional[str]) -> None:
        with self._lock:
            targets: List[asyncio.Queue] = []
            if user_id is None:
                for bucket in self._subscribers.values():
                    targets.extend(bucket)
            else:
                targets.extend(self._subscribers.get(user_id, []))
                targets.extend(self._subscribers.get(None, []))
        for q in targets:
            try:
                q.put_nowait(sse_event)
            except Exception:
                pass

    async def broadcast(self, event: str, data: Any, user_id: Optional[str] = None) -> None:
        payload = json.dumps(data, default=str) if not isinstance(data, str) else data
        sse_event = {"event": event, "data": payload}
        self._enqueue_nowait(sse_event, user_id=user_id)

    def broadcast_threadsafe(self, event: str, data: Any, user_id: Optional[str] = None) -> None:
        """Safe to call from APScheduler or sync worker threads."""
        payload = json.dumps(data, default=str) if not isinstance(data, str) else data
        sse_event = {"event": event, "data": payload}
        loop = self._loop
        if loop and not loop.is_closed():
            loop.call_soon_threadsafe(self._enqueue_nowait, sse_event, user_id)
        else:
            self._enqueue_nowait(sse_event, user_id=user_id)


event_broadcaster = EventBroadcaster()


async def sync_gen_to_async(sync_gen) -> AsyncGenerator[Dict[str, Any], None]:
    """
    Adapts a synchronous Python generator (such as local model inference or LangGraph steps)
    into a non-blocking asynchronous generator suitable for FastAPI and SSE streaming.
    """
    loop = asyncio.get_running_loop()
    q: asyncio.Queue = asyncio.Queue()
    DONE = object()

    def worker():
        try:
            for item in sync_gen:
                event_name = item.get("event", "message")
                raw_data = item.get("data", {})
                payload = json.dumps(raw_data) if not isinstance(raw_data, str) else raw_data
                if not loop.is_closed():
                    loop.call_soon_threadsafe(q.put_nowait, {"event": event_name, "data": payload})
        except Exception as e:
            if not loop.is_closed():
                loop.call_soon_threadsafe(q.put_nowait, e)
        finally:
            if not loop.is_closed():
                loop.call_soon_threadsafe(q.put_nowait, DONE)

    thread = threading.Thread(target=worker, daemon=True)
    thread.start()

    while True:
        item = await q.get()
        if item is DONE:
            break
        if isinstance(item, Exception):
            yield {"event": "error", "data": json.dumps({"error": str(item)})}
            break
        yield item
