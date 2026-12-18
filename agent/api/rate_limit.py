from collections import defaultdict, deque
import os
import threading
import time
from fastapi import Depends, HTTPException, Request
from agent.api.auth import AuthenticatedUser, get_current_user


class SlidingWindowRateLimiter:
    """Per-user / per-IP sliding-window rate limiter for API protection."""

    def __init__(self, max_requests: int = 60, window_seconds: int = 60):
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._buckets: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def check(self, key: str) -> None:
        if os.getenv("PACT_RATE_LIMIT_ENABLED", "true").lower() in {"0", "false", "no"}:
            return
        limit = int(os.getenv("PACT_RATE_LIMIT_RPM", str(self.max_requests)))
        if limit <= 0:
            return

        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            q = self._buckets[key]
            while q and q[0] < cutoff:
                q.popleft()
            if len(q) >= limit:
                retry_after = max(1, int(self.window_seconds - (now - q[0])))
                raise HTTPException(
                    status_code=429,
                    detail="Rate limit exceeded. Please retry shortly.",
                    headers={"Retry-After": str(retry_after)},
                )
            q.append(now)


rate_limiter = SlidingWindowRateLimiter()


def enforce_rate_limit(
    request: Request,
    auth_user: AuthenticatedUser = Depends(get_current_user),
) -> None:
    client_host = request.client.host if request.client else "unknown"
    key = f"user:{auth_user.user_id}" if auth_user.is_authenticated else f"ip:{client_host}"
    rate_limiter.check(key)
