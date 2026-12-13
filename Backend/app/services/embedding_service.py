"""
Shared service for generating embeddings.
Uses SentenceTransformers (all-MiniLM-L6-v2) to match the FAISS index
which was built with the same model (384-dimensional vectors).
"""
from __future__ import annotations
import asyncio
import structlog
from app.core.config import get_settings

logger = structlog.get_logger()
settings = get_settings()

_LOCAL_MODEL = None
_LOAD_LOCK: asyncio.Lock | None = None


def _load_model():
    from sentence_transformers import SentenceTransformer
    return SentenceTransformer(settings.embedding_model_local)


async def warm_up_embedding_model() -> None:
    """Load the sentence-embedding model off the event loop (idempotent)."""
    global _LOCAL_MODEL, _LOAD_LOCK
    if _LOCAL_MODEL is not None:
        return
    if _LOAD_LOCK is None:
        _LOAD_LOCK = asyncio.Lock()
    async with _LOAD_LOCK:
        if _LOCAL_MODEL is None:
            logger.info("embedding.loading_local_model", model=settings.embedding_model_local)
            _LOCAL_MODEL = await asyncio.to_thread(_load_model)


async def get_embedding(text: str) -> list[float]:
    """Generate embedding using SentenceTransformers (matches FAISS index dimension=384)."""
    await warm_up_embedding_model()
    # Truncate for local models which usually have 512 token limit
    # 1000 chars is roughly 250-300 tokens
    embedding = await asyncio.to_thread(_LOCAL_MODEL.encode, text[:1000], convert_to_numpy=True)
    return embedding.tolist()
