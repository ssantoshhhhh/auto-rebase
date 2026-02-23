import json
import os
import logging
from typing import Optional, Dict, Any
from datetime import datetime, timedelta

logger = logging.getLogger(__name__)

# In-memory session store (replace with Redis in production)
try:
    import redis
    _redis_client = redis.Redis(
        host=os.getenv("REDIS_HOST", "localhost"),
        port=int(os.getenv("REDIS_PORT", 6379)),
        decode_responses=True,
    )
    _redis_client.ping()
    USE_REDIS = True
    logger.info("Using Redis session store")
except Exception:
    USE_REDIS = False
    logger.warning("Redis unavailable. Using in-memory session store.")

_memory_store: Dict[str, Dict] = {}
SESSION_TTL_SECONDS = 3600  # 1 hour


class SessionStore:
    def save_session(self, session_id: str, state: Dict[str, Any]) -> None:
        try:
            serialized = json.dumps(state, default=str)
            if USE_REDIS:
                _redis_client.setex(f"session:{session_id}", SESSION_TTL_SECONDS, serialized)
            else:
                _memory_store[session_id] = {
                    "data": state,
                    "expires_at": datetime.utcnow() + timedelta(seconds=SESSION_TTL_SECONDS),
                }
        except Exception as e:
            logger.error(f"Session save error: {e}")

    def get_session(self, session_id: str) -> Optional[Dict[str, Any]]:
        try:
            if USE_REDIS:
                data = _redis_client.get(f"session:{session_id}")
                return json.loads(data) if data else None
            else:
                session = _memory_store.get(session_id)
                if session and session["expires_at"] > datetime.utcnow():
                    return session["data"]
                elif session:
                    del _memory_store[session_id]
                return None
        except Exception as e:
            logger.error(f"Session get error: {e}")
            return None

    def delete_session(self, session_id: str) -> None:
        try:
            if USE_REDIS:
                _redis_client.delete(f"session:{session_id}")
            else:
                _memory_store.pop(session_id, None)
        except Exception as e:
            logger.error(f"Session delete error: {e}")
