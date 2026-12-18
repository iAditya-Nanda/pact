import os
import time
from dataclasses import dataclass
from typing import Any, Dict, Optional

import httpx
import jwt
from fastapi import Header, HTTPException, Request

GOOGLE_CERTS_URL = (
    "https://www.googleapis.com/robot/v1/metadata/x509/"
    "securetoken@system.gserviceaccount.com"
)

_cert_cache: Dict[str, Any] = {"certs": {}, "expires_at": 0.0}


@dataclass
class AuthenticatedUser:
    user_id: str
    email: Optional[str] = None
    is_authenticated: bool = False
    auth_provider: str = "anonymous"


def is_auth_required() -> bool:
    return os.getenv("PACT_AUTH_REQUIRED", "false").lower() in {"1", "true", "yes"}


def _fetch_firebase_certs() -> Dict[str, str]:
    now = time.time()
    if _cert_cache["certs"] and now < _cert_cache["expires_at"]:
        return _cert_cache["certs"]

    resp = httpx.get(GOOGLE_CERTS_URL, timeout=10.0)
    resp.raise_for_status()
    certs = resp.json()
    _cert_cache["certs"] = certs
    _cert_cache["expires_at"] = now + 3600.0
    return certs


def verify_bearer_token(token: str) -> AuthenticatedUser:
    """
    Verify either:
    1. HS256 JWT signed with PACT_JWT_SECRET / SUPABASE_JWT_SECRET, or
    2. RS256 Firebase ID Token against Google's official securetoken x509 certs.
    """
    jwt_secret = os.getenv("PACT_JWT_SECRET") or os.getenv("SUPABASE_JWT_SECRET")
    if jwt_secret:
        try:
            payload = jwt.decode(
                token,
                jwt_secret,
                algorithms=["HS256"],
                options={"verify_aud": False},
            )
            sub = str(payload.get("sub") or payload.get("user_id") or "")
            if not sub:
                raise ValueError("Missing subject claim in JWT")
            return AuthenticatedUser(
                user_id=sub,
                email=payload.get("email"),
                is_authenticated=True,
                auth_provider="jwt_hs256",
            )
        except jwt.PyJWTError:
            pass

    project_id = os.getenv("PACT_FIREBASE_PROJECT_ID", "pact-18")
    try:
        header = jwt.get_unverified_header(token)
        kid = header.get("kid")
        certs = _fetch_firebase_certs()
        if not kid or kid not in certs:
            raise ValueError("Unknown Firebase signing key ID")
        from cryptography.x509 import load_pem_x509_certificate

        cert_obj = load_pem_x509_certificate(certs[kid].encode("utf-8"))
        public_key = cert_obj.public_key()
        payload = jwt.decode(
            token,
            public_key,
            algorithms=["RS256"],
            audience=project_id,
            issuer=f"https://securetoken.google.com/{project_id}",
        )
        sub = str(payload.get("sub") or payload.get("user_id") or "")
        if not sub:
            raise ValueError("Missing subject in Firebase token")
        return AuthenticatedUser(
            user_id=sub,
            email=payload.get("email"),
            is_authenticated=True,
            auth_provider="firebase",
        )
    except Exception as exc:
        raise HTTPException(status_code=401, detail=f"Invalid or expired bearer token: {exc}") from exc


def get_current_user(
    request: Request,
    authorization: Optional[str] = Header(default=None),
) -> AuthenticatedUser:
    """
    FastAPI dependency resolving the caller's identity.
    - If Authorization Bearer token is present, always verifies it strictly (401 on failure).
    - If PACT_AUTH_REQUIRED=true and no token is supplied, rejects with 401.
    - Otherwise returns an unauthenticated local-dev context.
    """
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1].strip()
        if not token:
            raise HTTPException(status_code=401, detail="Empty bearer token")
        return verify_bearer_token(token)

    if is_auth_required():
        raise HTTPException(status_code=401, detail="Authentication required (Bearer token missing)")

    return AuthenticatedUser(user_id="default_user", is_authenticated=False, auth_provider="local_dev")


def resolve_authorized_user_id(
    auth_user: AuthenticatedUser,
    requested_user_id: Optional[str] = None,
) -> str:
    """
    Enforce tenant isolation: authenticated callers can only operate on their own user_id
    unless they omitted it (in which case their verified JWT subject is used).
    """
    if auth_user.is_authenticated:
        if requested_user_id and requested_user_id not in {"default_user", auth_user.user_id}:
            raise HTTPException(
                status_code=403,
                detail="Forbidden: cannot access or mutate another tenant's resources",
            )
        return auth_user.user_id
    return requested_user_id or auth_user.user_id
