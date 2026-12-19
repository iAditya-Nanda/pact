import base64
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from typing import Dict, List, Optional
from cryptography.fernet import Fernet
import httpx

from agent.db.connection import DatabaseManager, db_manager


def _derive_fernet() -> Fernet:
    raw = os.getenv("PACT_TOKEN_ENCRYPTION_KEY") or os.getenv("PACT_JWT_SECRET") or "pact-local-dev-secret-rotate-in-prod"
    digest = hashlib.sha256(raw.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


class OAuthTokenRepository:
    """
    Encrypted server-side storage for per-user Google OAuth access & refresh tokens.
    """

    def __init__(self, manager: DatabaseManager = db_manager):
        self.manager = manager

    def _encrypt(self, value: Optional[str]) -> Optional[str]:
        if not value:
            return None
        return _derive_fernet().encrypt(value.encode("utf-8")).decode("utf-8")

    def _decrypt(self, value: Optional[str]) -> Optional[str]:
        if not value:
            return None
        return _derive_fernet().decrypt(value.encode("utf-8")).decode("utf-8")

    def upsert_tokens(
        self,
        user_id: str,
        access_token: str,
        refresh_token: Optional[str] = None,
        expires_in_seconds: int = 3600,
        scopes: Optional[List[str]] = None,
        provider: str = "google",
    ) -> None:
        expires_at = (datetime.now(timezone.utc) + timedelta(seconds=expires_in_seconds)).isoformat()
        enc_access = self._encrypt(access_token)
        enc_refresh = self._encrypt(refresh_token)
        scopes_json = json.dumps(scopes or [])

        with self.manager.get_connection() as conn:
            existing = conn.execute(
                "SELECT refresh_token_enc FROM oauth_tokens WHERE user_id = ? AND provider = ?",
                (user_id, provider),
            ).fetchone()
            final_refresh_enc = enc_refresh or (existing["refresh_token_enc"] if existing else None)

            conn.execute(
                """
                INSERT INTO oauth_tokens
                (user_id, provider, access_token_enc, refresh_token_enc, expires_at, scopes_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(user_id, provider) DO UPDATE SET
                    access_token_enc = excluded.access_token_enc,
                    refresh_token_enc = COALESCE(excluded.refresh_token_enc, oauth_tokens.refresh_token_enc),
                    expires_at = excluded.expires_at,
                    scopes_json = excluded.scopes_json,
                    updated_at = CURRENT_TIMESTAMP;
                """,
                (user_id, provider, enc_access, final_refresh_enc, expires_at, scopes_json),
            )

    def get_status(self, user_id: str, provider: str = "google") -> Dict[str, object]:
        with self.manager.get_connection() as conn:
            row = conn.execute(
                "SELECT expires_at, scopes_json, refresh_token_enc IS NOT NULL AS has_refresh FROM oauth_tokens WHERE user_id = ? AND provider = ?",
                (user_id, provider),
            ).fetchone()
            if not row:
                return {"connected": False, "has_refresh_token": False, "scopes": []}
            return {
                "connected": True,
                "has_refresh_token": bool(row["has_refresh"]),
                "expires_at": row["expires_at"],
                "scopes": json.loads(row["scopes_json"]) if row["scopes_json"] else [],
            }

    def get_valid_access_token(self, user_id: str, provider: str = "google") -> Optional[str]:
        """Return a valid decrypted access token, refreshing automatically via refresh_token if expired."""
        with self.manager.get_connection() as conn:
            row = conn.execute(
                "SELECT access_token_enc, refresh_token_enc, expires_at FROM oauth_tokens WHERE user_id = ? AND provider = ?",
                (user_id, provider),
            ).fetchone()
            if not row:
                return None

            access_token = self._decrypt(row["access_token_enc"])
            refresh_token = self._decrypt(row["refresh_token_enc"])
            expires_at_raw = row["expires_at"]

        is_expired = False
        if expires_at_raw:
            try:
                exp_dt = datetime.fromisoformat(str(expires_at_raw).replace("Z", "+00:00"))
                is_expired = datetime.now(timezone.utc) >= (exp_dt - timedelta(seconds=60))
            except Exception:
                is_expired = False

        if access_token and not is_expired:
            return access_token

        if refresh_token:
            refreshed = self._refresh_google_token(user_id, refresh_token)
            if refreshed:
                return refreshed

        return access_token

    def _refresh_google_token(self, user_id: str, refresh_token: str) -> Optional[str]:
        client_id = os.getenv("GOOGLE_CLIENT_ID")
        client_secret = os.getenv("GOOGLE_CLIENT_SECRET")
        if not client_id or not client_secret:
            return None

        try:
            resp = httpx.post(
                "https://oauth2.googleapis.com/token",
                data={
                    "client_id": client_id,
                    "client_secret": client_secret,
                    "refresh_token": refresh_token,
                    "grant_type": "refresh_token",
                },
                timeout=10.0,
            )
            resp.raise_for_status()
            payload = resp.json()
            new_access = payload.get("access_token")
            expires_in = int(payload.get("expires_in", 3600))
            if new_access:
                self.upsert_tokens(
                    user_id=user_id,
                    access_token=new_access,
                    refresh_token=refresh_token,
                    expires_in_seconds=expires_in,
                )
                return new_access
        except Exception:
            return None

    def list_connected_users(self, provider: str = "google") -> List[str]:
        """Return all user_ids that have stored OAuth credentials for the given provider."""
        with self.manager.get_connection() as conn:
            rows = conn.execute(
                "SELECT user_id FROM oauth_tokens WHERE provider = ?",
                (provider,),
            ).fetchall()
        return [str(r["user_id"]) for r in rows if r["user_id"]]
        return None
