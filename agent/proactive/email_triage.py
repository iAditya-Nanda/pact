from collections import Counter
import math
import os
import re
from typing import Dict, List, Literal, Optional, Protocol, Tuple
import httpx
from pydantic import BaseModel, Field

from agent.engine.router import LLMRouter, ModelTier, llm_router

# Positive anchor prototypes representing emails PACT SHOULD escalate to Tier B LLM
_POSITIVE_ANCHORS: List[str] = [
    "schedule a meeting call sync interview zoom google meet calendar invite time slot availability reschedule",
    "deadline submit by due date deliverable report budget proposal review action required complete by reminder",
    "urgent official request approval sign off confirmation waiting for your response reply asap follow up",
    "project launch release checklist client kickoff stakeholder feedback board review agenda presentation",
    "job interview technical screening assessment offer letter hr recruiter onboarding appointment",
]

# Negative anchor prototypes representing legitimate non-actionable noise
_NEGATIVE_ANCHORS: List[str] = [
    "order shipped tracking number delivery receipt invoice paid thank you for your purchase amazon",
    "weekly newsletter digest top stories blog post unsubscribe promotional discount coupon sale offer",
    "one time password otp verification code login alert unrecognized device sign in security code",
    "social media notification new follower liked your post commented connection request group update",
    "subscription renewed monthly statement billing summary automatic payment processed",
]

_SPAM_SENDER_RE = re.compile(
    r"(noreply|no-reply|newsletter|marketing|promo|promotions|deals|offers|digest|updates@|mailer-daemon|bounce|social@|notifications@)",
    re.IGNORECASE,
)
_SPAM_CONTENT_RE = re.compile(
    r"\b(unsubscribe|opt[\s-]?out|view in browser|manage preferences|limited time offer|% off|flash sale|claim your prize|buy now|shop now|free trial expires|promo code|discount code|click here to win|lottery|crypto giveaway|sponsored)\b",
    re.IGNORECASE,
)
_OTP_RE = re.compile(
    r"\b(one[\s-]?time[\s-]?pass(word|code)?|\botp\b|verification code|2fa code|login code|security code|verify your email)\b",
    re.IGNORECASE,
)
_URGENT_OFFICIAL_OVERRIDE_RE = re.compile(
    r"\b(interview|assessment|shortlisted|deadline|action required|meeting|reschedule|calendar invite|offer letter|submission due|due by|exam|hackathon)\b",
    re.IGNORECASE,
)


class SpamVerdict(BaseModel):
    is_spam: bool
    confidence: float = Field(ge=0.0, le=1.0)
    category: Literal["HAM", "SPAM", "PROMOTION", "NEWSLETTER", "OTP_AUTH"] = "HAM"
    reason: str
    method: str = "heuristic"


class RelevancyVerdict(BaseModel):
    is_relevant: bool
    score: float = Field(ge=0.0, le=1.0)
    positive_sim: float = 0.0
    negative_sim: float = 0.0
    encoder_mode: str = "tfidf_cosine"
    reason: str = ""


class TriageResult(BaseModel):
    stage_reached: Literal["STAGE_1_SPAM", "STAGE_2_ENCODER", "STAGE_3_COMPLEX_LLM"]
    should_escalate_to_tier_b: bool
    spam: SpamVerdict
    relevancy: Optional[RelevancyVerdict] = None


class TextEncoderBackend(Protocol):
    mode: str

    def embed(self, texts: List[str]) -> List[List[float]]:
        ...


def _tokenize(text: str) -> List[str]:
    clean = re.sub(r"[^a-z0-9\s]", " ", (text or "").lower())
    tokens = [t for t in clean.split() if len(t) > 1]
    # Add word bigrams to preserve phrases like "google meet", "due by", "action required"
    bigrams = [f"{tokens[i]}_{tokens[i + 1]}" for i in range(len(tokens) - 1)]
    return tokens + bigrams


def _cosine(a: List[float], b: List[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return dot / (na * nb)


class TfIdfCosineEncoder:
    """Zero-dependency local TF-IDF + bigram cosine encoder against domain anchor prototypes."""

    mode = "tfidf_cosine"

    def __init__(self, corpus: List[str]):
        docs = [_tokenize(t) for t in corpus]
        df: Counter[str] = Counter()
        for doc in docs:
            for tok in set(doc):
                df[tok] += 1
        n_docs = max(1, len(docs))
        self.vocab: Dict[str, int] = {tok: i for i, tok in enumerate(sorted(df.keys()))}
        self.idf: List[float] = [
            math.log((1 + n_docs) / (1 + df[tok])) + 1.0 for tok in sorted(df.keys())
        ]

    def embed(self, texts: List[str]) -> List[List[float]]:
        vectors: List[List[float]] = []
        vsize = len(self.vocab)
        for text in texts:
            counts = Counter(_tokenize(text))
            vec = [0.0] * vsize
            for tok, cnt in counts.items():
                idx = self.vocab.get(tok)
                if idx is not None:
                    vec[idx] = (1.0 + math.log(cnt)) * self.idf[idx]
            vectors.append(vec)
        return vectors


class OllamaEmbeddingEncoder:
    """Dense neural embedding encoder via local Ollama (/api/embed, default nomic-embed-text)."""

    mode = "ollama_dense"

    def __init__(self, model_name: str = "nomic-embed-text", base_url: Optional[str] = None):
        self.model_name = model_name
        self.base_url = (base_url or os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434")).rstrip("/")
        # Verify server & model are actually loaded before selecting this encoder
        resp = httpx.get(f"{self.base_url}/api/tags", timeout=2.0)
        resp.raise_for_status()
        models = [str(m.get("name", "")) for m in resp.json().get("models", [])]
        target = model_name.split(":")[0]
        if not any(m == model_name or m.startswith(f"{target}:") for m in models):
            raise RuntimeError(f"Ollama model '{model_name}' not installed locally.")

    def embed(self, texts: List[str]) -> List[List[float]]:
        resp = httpx.post(
            f"{self.base_url}/api/embed",
            json={"model": self.model_name, "input": texts},
            timeout=15.0,
        )
        resp.raise_for_status()
        data = resp.json()
        embeddings = data.get("embeddings")
        if isinstance(embeddings, list) and len(embeddings) == len(texts):
            return [list(map(float, vec)) for vec in embeddings]
        raise RuntimeError("Unexpected Ollama /api/embed response payload.")


class FastEmbedEncoder:
    """Optional dense ONNX embedding encoder (BAAI/bge-small-en-v1.5) via fastembed when installed."""

    mode = "fastembed_onnx"

    def __init__(self, model_name: str = "BAAI/bge-small-en-v1.5"):
        from fastembed import TextEmbedding  # type: ignore

        self._model = TextEmbedding(model_name=model_name)

    def embed(self, texts: List[str]) -> List[List[float]]:
        return [list(map(float, vec)) for vec in self._model.embed(texts)]


class SentenceTransformerEncoder:
    """Optional dense encoder via sentence-transformers when installed."""

    mode = "sentence_transformers"

    def __init__(self, model_name: str = "all-MiniLM-L6-v2"):
        from sentence_transformers import SentenceTransformer  # type: ignore

        self._model = SentenceTransformer(model_name)

    def embed(self, texts: List[str]) -> List[List[float]]:
        arr = self._model.encode(texts, normalize_embeddings=True)
        return [list(map(float, row)) for row in arr]


def _load_best_encoder() -> TextEncoderBackend:
    """Select the strongest available local neural encoder automatically."""
    preferred = os.getenv("PACT_ENCODER_PROVIDER", "auto").lower()
    if preferred in {"auto", "ollama"}:
        try:
            return OllamaEmbeddingEncoder(os.getenv("PACT_ENCODER_MODEL", "nomic-embed-text"))
        except Exception:
            pass
    if preferred in {"auto", "fastembed"}:
        try:
            return FastEmbedEncoder(os.getenv("PACT_ENCODER_MODEL", "BAAI/bge-small-en-v1.5"))
        except Exception:
            pass
    if preferred in {"auto", "sentence_transformers"}:
        try:
            return SentenceTransformerEncoder(os.getenv("PACT_ENCODER_MODEL", "all-MiniLM-L6-v2"))
        except Exception:
            pass
    return TfIdfCosineEncoder(_POSITIVE_ANCHORS + _NEGATIVE_ANCHORS)


class EmailTriagePipeline:
    """
    3-Stage Cost & Latency Funnel:
      Stage 1: Local small model (Tier A llama.cpp when loaded) + fast header/pattern spam filter.
      Stage 2: Local semantic encoder cosine similarity gate (PACT relevancy vs. noise anchors).
      Stage 3: Escalate only relevant non-spam emails to complex Tier B LLM.
    """

    def __init__(self, router: LLMRouter = llm_router, relevancy_threshold: Optional[float] = None):
        self.router = router
        self.relevancy_threshold = (
            relevancy_threshold
            if relevancy_threshold is not None
            else float(os.getenv("PACT_RELEVANCY_THRESHOLD", "0.35"))
        )
        self._encoder: Optional[TextEncoderBackend] = None
        self._pos_vecs: Optional[List[List[float]]] = None
        self._neg_vecs: Optional[List[List[float]]] = None

    def _ensure_encoder(self) -> Tuple[TextEncoderBackend, List[List[float]], List[List[float]]]:
        if self._encoder is None or self._pos_vecs is None or self._neg_vecs is None:
            enc = _load_best_encoder()
            self._encoder = enc
            self._pos_vecs = enc.embed(_POSITIVE_ANCHORS)
            self._neg_vecs = enc.embed(_NEGATIVE_ANCHORS)
        return self._encoder, self._pos_vecs, self._neg_vecs

    def stage1_classify_spam(
        self,
        sender: str,
        subject: str,
        body: str,
        labels: Optional[List[str]] = None,
        use_local_llm: bool = True,
    ) -> SpamVerdict:
        """Stage 1: Fast zero-API-cost spam / promo / OTP / newsletter classifier."""
        label_set = {l.upper() for l in (labels or [])}
        combined = f"{subject}\n{body[:1200]}"

        if "SPAM" in label_set or "TRASH" in label_set:
            return SpamVerdict(is_spam=True, confidence=0.99, category="SPAM", reason="Gmail SPAM/TRASH label")
        if _OTP_RE.search(combined) and not _URGENT_OFFICIAL_OVERRIDE_RE.search(combined):
            return SpamVerdict(is_spam=True, confidence=0.96, category="OTP_AUTH", reason="One-time authentication code")

        has_official_override = bool(_URGENT_OFFICIAL_OVERRIDE_RE.search(combined))
        spam_hits = len(_SPAM_CONTENT_RE.findall(combined))
        promo_sender = bool(_SPAM_SENDER_RE.search(sender))

        if "CATEGORY_PROMOTIONS" in label_set and not has_official_override:
            return SpamVerdict(is_spam=True, confidence=0.95, category="PROMOTION", reason="Gmail Promotions category")
        if promo_sender and spam_hits >= 1 and not has_official_override:
            return SpamVerdict(is_spam=True, confidence=0.92, category="NEWSLETTER", reason="Automated sender + promotional/unsubscribe footer")
        if spam_hits >= 2 and not has_official_override:
            return SpamVerdict(is_spam=True, confidence=0.90, category="SPAM", reason="Multiple promotional/unsubscribe markers")

        # If local Tier A Ollama model (e.g. qwen2.5:3b) is reachable, classify ambiguous mail with it
        if use_local_llm:
            ollama_url = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
            ollama_model = os.getenv("PACT_SPAM_MODEL", "qwen2.5:3b")
            try:
                resp = httpx.post(
                    f"{ollama_url}/api/generate",
                    json={
                        "model": ollama_model,
                        "prompt": (
                            "Classify this email into JSON: "
                            '{"is_spam": boolean, "confidence": number between 0.0 and 1.0, '
                            '"category": "HAM"|"SPAM"|"PROMOTION"|"NEWSLETTER"|"OTP_AUTH", "reason": string}.\n'
                            "Rules:\n"
                            "- HAM (is_spam=false): real human/work/official email, interview invite, meeting request, deadline, project update, or order receipt.\n"
                            "- PROMOTION/NEWSLETTER/SPAM (is_spam=true): ads, coupons, flash sales, cold marketing, weekly digests.\n"
                            "- OTP_AUTH (is_spam=true): verification/login codes.\n"
                            'Example 1: Subject="Technical Interview Invite" -> {"is_spam": false, "confidence": 0.96, "category": "HAM", "reason": "Official job interview request"}\n'
                            'Example 2: Subject="50% Off Sale Ends Tonight" -> {"is_spam": true, "confidence": 0.97, "category": "PROMOTION", "reason": "Promotional discount email"}\n\n'
                            f"From: {sender}\nSubject: {subject}\nBody: {body[:500]}"
                        ),
                        "format": "json",
                        "stream": False,
                        "options": {"temperature": 0.0, "num_predict": 140},
                    },
                    timeout=30.0,
                )
                if resp.status_code == 200:
                    import json as _json

                    raw_json = _json.loads(resp.json().get("response", "{}"))
                    if isinstance(raw_json.get("confidence"), (int, float)) and raw_json["confidence"] > 1.0:
                        raw_json["confidence"] = round(float(raw_json["confidence"]) / 100.0, 3)
                    raw_json["confidence"] = max(0.0, min(1.0, float(raw_json.get("confidence", 0.7))))
                    if isinstance(raw_json.get("category"), str):
                        raw_json["category"] = raw_json["category"].upper()
                    verdict = SpamVerdict.model_validate(raw_json)
                    # Guard against false-positive spam drops on official meeting/interview/deadline notices
                    if verdict.is_spam and has_official_override and spam_hits == 0:
                        verdict = SpamVerdict(
                            is_spam=False,
                            confidence=0.85,
                            category="HAM",
                            reason="Protected official scheduling/deadline keyword override",
                            method=f"ollama:{ollama_model}+guard",
                        )
                    else:
                        verdict.method = f"ollama:{ollama_model}"
                    return verdict
            except Exception:
                pass

        return SpamVerdict(
            is_spam=False,
            confidence=0.82 if not promo_sender else 0.65,
            category="HAM",
            reason="Passed local spam & promo checks",
            method="heuristic",
        )

    def stage2_score_relevancy(self, sender: str, subject: str, body: str) -> RelevancyVerdict:
        """Stage 2: Semantic encoder similarity against PACT domain anchors vs. noise anchors."""
        enc, pos_vecs, neg_vecs = self._ensure_encoder()
        doc_text = f"{sender} {subject} {body[:1500]}"
        doc_vec = enc.embed([doc_text])[0]

        pos_sim = max((_cosine(doc_vec, pv) for pv in pos_vecs), default=0.0)
        neg_sim = max((_cosine(doc_vec, nv) for nv in neg_vecs), default=0.0)

        # Normalized margin score in [0, 1] favoring positive PACT alignment over negative noise
        if enc.mode == "ollama_dense":
            # Dense nomic-embed-text cosine similarities typically lie in [0.40, 0.85]
            raw_margin = pos_sim - neg_sim
            normalized = max(0.0, min(1.0, 0.5 + raw_margin * 2.5))
            is_relevant = pos_sim >= 0.52 and (pos_sim - neg_sim) >= 0.02
        elif enc.mode != "tfidf_cosine":
            raw_margin = pos_sim - (0.65 * neg_sim)
            normalized = max(0.0, min(1.0, 0.5 + raw_margin))
            is_relevant = pos_sim >= 0.08 and normalized >= self.relevancy_threshold
        else:
            normalized = max(
                0.0,
                min(1.0, pos_sim / (pos_sim + neg_sim + 1e-6) if (pos_sim + neg_sim) > 0.05 else 0.0),
            )
            is_relevant = pos_sim >= 0.08 and normalized >= self.relevancy_threshold
            if neg_sim > pos_sim * 1.4 and pos_sim < 0.15:
                is_relevant = False

        reason = (
            f"Relevant to PACT workflows (pos={pos_sim:.2f}, neg={neg_sim:.2f})"
            if is_relevant
            else f"Low PACT relevancy (pos={pos_sim:.2f}, neg={neg_sim:.2f})"
        )
        return RelevancyVerdict(
            is_relevant=is_relevant,
            score=round(normalized, 3),
            positive_sim=round(pos_sim, 3),
            negative_sim=round(neg_sim, 3),
            encoder_mode=enc.mode,
            reason=reason,
        )

    def triage(
        self,
        sender: str,
        subject: str,
        body: str,
        labels: Optional[List[str]] = None,
        use_local_llm: bool = True,
    ) -> TriageResult:
        """Run Stage 1 (Spam) -> Stage 2 (Encoder Relevancy) gate before Stage 3 (Tier B LLM)."""
        spam = self.stage1_classify_spam(sender, subject, body, labels=labels, use_local_llm=use_local_llm)
        if spam.is_spam:
            return TriageResult(
                stage_reached="STAGE_1_SPAM",
                should_escalate_to_tier_b=False,
                spam=spam,
                relevancy=None,
            )

        relevancy = self.stage2_score_relevancy(sender, subject, body)
        if not relevancy.is_relevant:
            return TriageResult(
                stage_reached="STAGE_2_ENCODER",
                should_escalate_to_tier_b=False,
                spam=spam,
                relevancy=relevancy,
            )

        return TriageResult(
            stage_reached="STAGE_3_COMPLEX_LLM",
            should_escalate_to_tier_b=True,
            spam=spam,
            relevancy=relevancy,
        )


email_triage_pipeline = EmailTriagePipeline()
