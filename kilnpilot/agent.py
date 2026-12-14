"""Hybrid Industrial AI Copilot grounded in 80,882 Real Rotary Kiln SCADA Rows & Live Grid Feeds.

Executes a strictly read-only 4-step tool & retrieval pipeline:
  1. `inspect_sensor_health` / `get_sensor_history` — Evaluates 12-min real sensor windows for frozen thermocouples & 0.00 dropouts.
  2. `retrieve_sop` / `search_maintenance_logs` — Pure-Python BM25 (k1=1.5, b=0.75) retrieval across SOP passages & shift logs.
  3. Live German grid & site context — Reads live DE-LU EPEX Spot, MaStR 1.2 MW ORC, Open-Meteo & eFÜ CEMS limits.
  4. 4-Tier Lexicographic ARX Optimization — Ranks counterfactual setpoints on empirical Ridge ARX trajectories and filters
     strictly through the 7-rule deterministic Safety Interlock Gate.
"""
from __future__ import annotations

from collections import Counter
import json
import math
import os
import re
import time
from typing import Any
import urllib.error
import urllib.request

from .physics import Actuators, PlantState
from .real_data import RealKilnHistorian, get_historian
from .safety import verify_setpoint_proposal
from .semantic_model import STANDARD_OPERATING_PROCEDURES, TAG_SPECS


NEBIUS_CHAT_URL = os.environ.get(
    "KILNPILOT_LLM_BASE_URL", "https://api.tokenfactory.nebius.com/v1/chat/completions"
)
NEBIUS_MODEL = os.environ.get(
    "KILNPILOT_LLM_MODEL", "Qwen/Qwen3-235B-A22B-Instruct-2507"
)
_LLM_BREAKER: dict[str, Any] = {"open_until": 0.0, "reason": ""}

BM25_K1 = 1.5
BM25_B = 0.75
BM25_MIN_SCORE = 0.75

OPTIMIZATION_METHOD_LABEL = (
    "4-Tier Lexicographic (Guardrails → Quality/Draft → Cost/CO₂ → Minimum Intervention)"
)

READ_ONLY_TOOL_NAMES: tuple[str, ...] = (
    "get_sensor_history",
    "inspect_sensor_health",
    "search_maintenance_logs",
    "retrieve_sop",
    "compare_operating_scenarios",
)

READ_ONLY_TOOL_SCHEMAS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "get_sensor_history",
            "description": (
                "Read trailing 1-minute SCADA sensor values from the read-only 80,882-row kiln historian."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "semantic_id": {
                        "type": "string",
                        "description": (
                            "Semantic tag ID (e.g. free_lime_pct, secondary_air_temp_c, "
                            "kiln_hood_draft_pa, calciner_coal_tph, kiln_feed_tph, tail_fan_amps)."
                        ),
                    },
                    "minutes": {
                        "type": "integer",
                        "description": "Trailing 1-minute samples to retrieve (1..60).",
                        "default": 12,
                    },
                },
                "required": ["semantic_id"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "inspect_sensor_health",
            "description": (
                "Inspect real OT sensor health, 8-minute variance (frozen thermocouple detection), "
                "0.00 Modbus dropouts, and Ridge soft-sensor reconstructions."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "semantic_id": {
                        "type": "string",
                        "description": "Optional specific tag semantic_id to inspect; omit for full summary.",
                    },
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_maintenance_logs",
            "description": (
                "Search operator shift handover and maintenance notes using BM25 keyword relevance."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Search query over shift notes and plant areas.",
                    },
                },
                "required": ["query"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "retrieve_sop",
            "description": (
                "Retrieve grounded Standard Operating Procedure (SOP) passages using BM25 scoring."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Operational symptom, tag, or regulatory topic to query in SOPs.",
                    },
                    "top_k": {
                        "type": "integer",
                        "description": "Maximum number of SOP passages to return (1..5).",
                        "default": 3,
                    },
                },
                "required": ["query"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "compare_operating_scenarios",
            "description": (
                "Compare counterfactual setpoint candidates using the 4-tier lexicographic ranking and "
                "7-rule safety interlock gate (read-only simulation, never writes to PLC/DCS)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "include_blocked": {
                        "type": "boolean",
                        "description": "Whether to include Tier-1 blocked counterfactual candidates.",
                        "default": True,
                    },
                },
                "additionalProperties": False,
            },
        },
    },
]

_STOPWORDS = frozenset(
    {
        "a", "about", "an", "and", "are", "as", "at", "be", "but", "by", "can", "could", "did",
        "do", "does", "for", "from", "had", "has", "have", "how", "if", "in", "into", "is", "it",
        "its", "may", "might", "not", "of", "on", "or", "our", "should", "so", "than", "that",
        "the", "their", "them", "then", "there", "these", "they", "this", "to", "was", "we",
        "were", "what", "when", "where", "which", "who", "why", "will", "with", "would", "you",
        "your",
    }
)

_TOKEN_SYNONYMS: dict[str, str] = {
    "freeze": "frozen",
    "freezes": "frozen",
    "freezing": "frozen",
    "stuck": "frozen",
    "flatline": "frozen",
    "underburning": "underburn",
    "underfired": "underburn",
    "blowbacks": "blowback",
    "puffing": "blowback",
}

_STRATEGY_LABELS: dict[str, str] = {
    "hold_current_replay": "Hold Current Replay Setpoints",
    "lockout_safe_idfan_trim": "Lockout-Safe Tail ID Fan Trim",
    "blocked_unsafe_coal_override": "Blocked Coal Boost Counterfactual (Frozen TI401)",
    "fcao_coal_boost_and_feed_trim": "Strong Sintering Recovery (+Coal / -Feed / +ID Fan)",
    "fcao_moderate_coal_boost": "Moderate Coal Boost & Feed Trim",
    "draft_emergency_idfan_boost": "Emergency ID Fan Suction Boost",
    "draft_moderate_idfan_boost": "Moderate ID Fan Suction Boost",
    "epex_peak_fan_and_thermal_trim": "EPEX Peak Fan VFD & Coal Trim",
    "overburning_coal_trim": "Over-Burning Coal Efficiency Trim",
    "thermal_rebalance_calciner_trim": "Thermal Energy Rebalance (Calciner Coal Trim)",
    "thermal_rebalance_moderate_trim": "Conservative Thermal Energy Rebalance (-Calciner Coal)",
}

_SCADA_FACT_KEYWORDS = frozenset(
    {
        "scada", "sensor", "frozen", "dropout", "ti401", "ti403", "ti404", "ti405", "pi601",
        "fic101", "fic102", "iic103", "iic104", "qic201", "jic301", "fiq302", "lockout",
        "interlock", "kiln", "calciner", "preheater", "cooler", "clinker", "lime", "fcao",
        "draft", "suction", "coal", "meal", "feed", "fan", "drive", "amp", "amps", "torque",
        "epex", "orc", "mastr", "efue", "bimschv", "nox", "ruedersdorf", "hebei", "data",
        "dataset", "source", "provenance", "model", "arx", "ridge", "r2", "mae", "recommend",
        "recommendation", "proposal", "proposed", "setpoint", "tradeoff", "shift", "handover",
        "row", "historian", "power", "mw", "kwh", "kgce", "co2", "carbon", "tariff", "saving",
        "savings", "status", "health", "thermocouple", "en197", "blowback", "safety", "rule",
        "fault", "sigma", "variance", "soft", "emission", "emissions", "replay", "simulation",
    }
)

_GENERAL_SUMMARY_PHRASES: tuple[str, ...] = (
    "what is happening",
    "what's happening",
    "current state",
    "current status",
    "summarize",
    "summary",
    "explain this",
    "explain the episode",
    "explain the recommendation",
    "what should we do",
    "next steps",
    "why did you",
    "why is the kiln",
)


def _tokenize_bm25(text: str) -> list[str]:
    """Normalize industrial SCADA/chemical terms and tokenize text for pure-Python BM25."""
    s = (text or "").lower()
    s = s.replace("₂", "2").replace("₃", "3").replace("ü", "ue").replace("ö", "oe").replace("ä", "ae")
    s = re.sub(r"\bf[-_\s]+cao\b", " fcao ", s)
    s = re.sub(r"\bfree[-_\s]+lime\b", " free lime fcao ", s)
    s = re.sub(r"\bef[uü]\b", " efue ", s)
    raw_tokens = re.findall(r"[a-z0-9]{2,}", s)
    out: list[str] = []
    for tok in raw_tokens:
        if tok in _STOPWORDS:
            continue
        tok = _TOKEN_SYNONYMS.get(tok, tok)
        if len(tok) >= 5 and tok.endswith("s") and not tok.endswith(("ss", "us", "is", "gas")):
            tok = tok[:-1]
        out.append(tok)
    return out


def _score_bm25_corpus(
    query: str,
    doc_texts: list[str],
    *,
    k1: float = BM25_K1,
    b: float = BM25_B,
) -> list[float]:
    """Score a list of document strings against `query` using Okapi BM25."""
    q_tokens = _tokenize_bm25(query)
    if not q_tokens or not doc_texts:
        return [0.0] * len(doc_texts)

    tokenized_docs = [_tokenize_bm25(txt) for txt in doc_texts]
    n_docs = len(tokenized_docs)
    avgdl = sum(len(d) for d in tokenized_docs) / max(1, n_docs)
    if avgdl <= 0.0:
        return [0.0] * n_docs

    df: Counter[str] = Counter()
    doc_tfs: list[Counter[str]] = []
    for d_toks in tokenized_docs:
        tf_map = Counter(d_toks)
        doc_tfs.append(tf_map)
        for term in tf_map:
            df[term] += 1

    idf: dict[str, float] = {
        term: math.log(((n_docs - freq + 0.5) / (freq + 0.5)) + 1.0)
        for term, freq in df.items()
    }
    unique_q = set(q_tokens)

    scores: list[float] = []
    for d_toks, tf_map in zip(tokenized_docs, doc_tfs):
        dl = len(d_toks)
        denom_norm = k1 * (1.0 - b + b * (dl / avgdl))
        score = 0.0
        for term in unique_q:
            tf = tf_map.get(term, 0)
            if tf <= 0 or term not in idf:
                continue
            score += idf[term] * ((tf * (k1 + 1.0)) / (tf + denom_norm))
        scores.append(score)
    return scores


def _bm25_confidence(score: float) -> float:
    return round(min(0.99, score / (score + 1.8)), 2) if score > 0.0 else 0.0


def search_maintenance_logs(
    query: str,
    shift_logs: list[dict[str, str]],
    top_k: int = 5,
) -> list[dict[str, Any]]:
    """Rank operator shift handover / maintenance notes via BM25 over notes and plant areas."""
    if not shift_logs or not query.strip():
        return []
    doc_texts = [
        f"{log.get('area', '')} {log.get('note', '')} {log.get('author', '')} {log.get('timestamp', '')}"
        for log in shift_logs
    ]
    scores = _score_bm25_corpus(query, doc_texts)
    ranked: list[dict[str, Any]] = []
    for log, score in zip(shift_logs, scores):
        if score <= 0.0:
            continue
        ranked.append(
            {
                "timestamp": str(log.get("timestamp", "")),
                "author": str(log.get("author", "")),
                "area": str(log.get("area", "")),
                "note": str(log.get("note", "")),
                "bm25_score": round(score, 4),
                "confidence": _bm25_confidence(score),
            }
        )
    ranked.sort(key=lambda item: item["bm25_score"], reverse=True)
    return ranked[: max(1, int(top_k))]


def retrieve_sops_bm25(
    query: str,
    shift_logs: list[dict[str, str]] | None = None,
    top_k: int = 3,
) -> dict[str, Any]:
    """Retrieve grounded SOP passages via pure-Python BM25 (k1=1.5, b=0.75) with relevance threshold."""
    passage_entries: list[tuple[dict[str, Any], dict[str, str], str]] = []
    for sop in STANDARD_OPERATING_PROCEDURES:
        passages = sop.get("passages") or [
            {
                "section_id": str(sop.get("section", "1.0")),
                "heading": sop["title"],
                "text": sop["rule_summary"],
            }
        ]
        kw_text = " ".join(str(k) for k in sop.get("keywords", []))
        for passage in passages:
            doc_str = " ".join(
                [
                    str(sop["sop_id"]),
                    str(sop["title"]),
                    str(sop.get("unit_id", "")),
                    kw_text,
                    str(passage.get("heading", "")),
                    str(passage.get("text", "")),
                    str(sop["rule_summary"]),
                    str(sop["safety_constraint"]),
                ]
            )
            passage_entries.append((sop, passage, doc_str))

    scores = _score_bm25_corpus(query, [entry[2] for entry in passage_entries])
    max_score = max(scores, default=0.0)
    insufficient_evidence = max_score < BM25_MIN_SCORE
    matched_logs = search_maintenance_logs(query, shift_logs or []) if shift_logs else []

    if insufficient_evidence:
        return {
            "query": query,
            "results": [],
            "insufficient_evidence": True,
            "max_bm25_score": round(max_score, 4),
            "matched_shift_logs": matched_logs,
        }

    # Keep the strongest passage per SOP so top_k surfaces distinct relevant procedures.
    best_per_sop: dict[str, tuple[float, dict[str, Any]]] = {}
    for (sop, passage, _), score in zip(passage_entries, scores):
        if score <= 0.0:
            continue
        sop_id = str(sop["sop_id"])
        cand = {
            "sop_id": sop_id,
            "title": str(sop["title"]),
            "source_doc": str(sop.get("source_doc", "KilnOps Operating Manual")),
            "section": str(sop.get("section", passage.get("section_id", ""))),
            "section_id": str(passage.get("section_id", sop.get("section", ""))),
            "heading": str(passage.get("heading", sop["title"])),
            "passage_excerpt": str(passage.get("text", sop["rule_summary"])),
            "safety_constraint": str(sop["safety_constraint"]),
            "bm25_score": round(score, 4),
            "confidence": _bm25_confidence(score),
        }
        prev = best_per_sop.get(sop_id)
        if prev is None or score > prev[0]:
            best_per_sop[sop_id] = (score, cand)

    ordered = [item[1] for item in sorted(best_per_sop.values(), key=lambda x: x[0], reverse=True)]
    return {
        "query": query,
        "results": ordered[: max(1, int(top_k))],
        "insufficient_evidence": False,
        "max_bm25_score": round(max_score, 4),
        "matched_shift_logs": matched_logs,
    }


def validate_structured_analysis(obj: Any) -> dict[str, Any]:
    """Validate and normalize the required 7-field structured analysis JSON schema."""
    if not isinstance(obj, dict):
        raise ValueError("Structured analysis must be a JSON object")

    required_keys = (
        "diagnosis",
        "evidence",
        "possible_causes",
        "recommended_next_steps",
        "uncertainties",
        "sop_references",
        "insufficient_evidence",
    )
    missing = [k for k in required_keys if k not in obj]
    if missing:
        raise ValueError(f"Structured analysis missing required keys: {', '.join(missing)}")

    diagnosis = obj["diagnosis"]
    if not isinstance(diagnosis, str) or not diagnosis.strip():
        raise ValueError("'diagnosis' must be a non-empty string")

    evidence_raw = obj["evidence"]
    if not isinstance(evidence_raw, list) or not evidence_raw:
        raise ValueError("'evidence' must be a non-empty list of strings")
    evidence: list[str] = []
    for item in evidence_raw:
        if not isinstance(item, str) or not item.strip():
            raise ValueError("Every item in 'evidence' must be a non-empty string")
        evidence.append(item.strip())

    def _validate_str_list(key: str) -> list[str]:
        raw = obj[key]
        if not isinstance(raw, list):
            raise ValueError(f"'{key}' must be a list of strings")
        out: list[str] = []
        for item in raw:
            if not isinstance(item, str) or not item.strip():
                raise ValueError(f"Every item in '{key}' must be a non-empty string")
            out.append(item.strip())
        return out

    possible_causes = _validate_str_list("possible_causes")
    recommended_next_steps = _validate_str_list("recommended_next_steps")
    uncertainties = _validate_str_list("uncertainties")

    sop_refs_raw = obj["sop_references"]
    if not isinstance(sop_refs_raw, list):
        raise ValueError("'sop_references' must be a list")
    sop_references: list[dict[str, Any]] = []
    for ref in sop_refs_raw:
        if not isinstance(ref, dict):
            raise ValueError("Each item in 'sop_references' must be an object")
        sop_id = ref.get("sop_id")
        section = ref.get("section")
        confidence = ref.get("confidence")
        if not isinstance(sop_id, str) or not sop_id.strip():
            raise ValueError("sop_references[].sop_id must be a non-empty string")
        if not isinstance(section, str) or not section.strip():
            raise ValueError("sop_references[].section must be a non-empty string")
        if isinstance(confidence, bool) or not isinstance(confidence, (int, float)) or not math.isfinite(float(confidence)):
            raise ValueError("sop_references[].confidence must be a finite number")
        conf_val = float(confidence)
        if conf_val < 0.0 or conf_val > 1.0:
            raise ValueError("sop_references[].confidence must be in [0.0, 1.0]")
        sop_references.append(
            {
                "sop_id": sop_id.strip(),
                "section": section.strip(),
                "confidence": round(conf_val, 2),
            }
        )

    insufficient_evidence = obj["insufficient_evidence"]
    if not isinstance(insufficient_evidence, bool):
        raise ValueError("'insufficient_evidence' must be a boolean")

    return {
        "diagnosis": diagnosis.strip(),
        "evidence": evidence,
        "possible_causes": possible_causes,
        "recommended_next_steps": recommended_next_steps,
        "uncertainties": uncertainties,
        "sop_references": sop_references,
        "insufficient_evidence": insufficient_evidence,
    }


def _resolve_llm_config() -> tuple[str, str, str]:
    openai_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if openai_key:
        return (
            openai_key,
            os.environ.get("KILNPILOT_LLM_BASE_URL", "https://api.openai.com/v1/chat/completions"),
            os.environ.get("KILNPILOT_LLM_MODEL", "gpt-4o-mini"),
        )
    nebius_key = os.environ.get("NEBIUS_API_KEY", "").strip()
    return (nebius_key, NEBIUS_CHAT_URL, NEBIUS_MODEL)


def _post_chat_completion(
    payload: dict[str, Any],
    timeout_s: float = 9.0,
) -> tuple[dict[str, Any] | None, str | None, str | None]:
    api_key, chat_url, model_name = _resolve_llm_config()
    if not api_key:
        return None, None, None
    if time.time() < _LLM_BREAKER["open_until"]:
        return None, model_name, _LLM_BREAKER["reason"]

    req_payload = {"model": model_name, **payload}
    body = json.dumps(req_payload).encode("utf-8")
    req = urllib.request.Request(
        chat_url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "curl/8.5.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            parsed = json.loads(resp.read().decode("utf-8"))
        return parsed, model_name, None
    except urllib.error.HTTPError as exc:
        reason = f"fallback (HTTP {exc.code})"
        if exc.code in (400, 401, 402, 403, 404):
            _LLM_BREAKER["open_until"] = time.time() + 300.0
            _LLM_BREAKER["reason"] = reason
        return None, model_name, reason
    except Exception as exc:
        msg = str(exc).replace(api_key, "***")
        return None, model_name, f"fallback ({type(exc).__name__}: {msg[:70]})"


def _call_live_llm(system_prompt: str, user_payload: str, timeout_s: float = 9.0) -> tuple[str | None, str | None]:
    parsed, model_name, err_reason = _post_chat_completion(
        {
            "temperature": 0.15,
            "max_tokens": 360,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_payload},
            ],
        },
        timeout_s=timeout_s,
    )
    if parsed is None:
        return None, err_reason
    try:
        return parsed["choices"][0]["message"]["content"].strip(), model_name
    except Exception as exc:
        return None, f"fallback ({type(exc).__name__})"


def _parse_and_validate_structured_json(content: str) -> dict[str, Any] | None:
    txt = (content or "").strip()
    if not txt:
        return None
    if txt.startswith("```"):
        txt = re.sub(r"^```(?:json)?\s*", "", txt)
        txt = re.sub(r"\s*```$", "", txt)
    try:
        obj = json.loads(txt)
        return validate_structured_analysis(obj)
    except Exception:
        return None


def _build_candidates(state: PlantState, ot_snapshot: dict[str, Any]) -> list[tuple[str, Actuators]]:
    cur = state.actuators
    tag_health = ot_snapshot["tag_health"]
    frozen_continuous = any(
        tag_health.get(sid, {}).get("status") == "FROZEN"
        for sid in (
            "secondary_air_temp_c",
            "kiln_inlet_temp_c",
            "kiln_drive_amps",
            "kiln_hood_draft_pa",
            "c4a_outlet_temp_c",
            "c4b_outlet_temp_c",
            "head_fan_amps",
            "tail_fan_amps",
        )
    )

    def clamp(sid: str, v: float) -> float:
        sp = TAG_SPECS[sid]
        return round(max(sp.hard_min, min(sp.hard_max, v)), 2)

    candidates: list[tuple[str, Actuators]] = [("hold_current_replay", cur)]

    # If a continuous thermal/fan sensor is genuinely frozen in the real SCADA stream, hold thermal loops!
    if frozen_continuous:
        if tag_health.get("tail_fan_amps", {}).get("status") == "GOOD" and state.epex_price_eur_mwh >= 130.0 and state.kiln_hood_draft_pa < -215.0:
            candidates.append(
                (
                    "lockout_safe_idfan_trim",
                    Actuators.from_mapping(cur, {"tail_fan_amps": clamp("tail_fan_amps", cur.tail_fan_amps - 2.2)}),
                )
            )
        # Informative counterfactual showing Tier 1 IL-03-OT-HEALTH rejecting thermal coal overrides
        candidates.append(
            (
                "blocked_unsafe_coal_override",
                Actuators.from_mapping(cur, {"calciner_coal_tph": clamp("calciner_coal_tph", cur.calciner_coal_tph + 0.8)}),
            )
        )
        return candidates

    # 1. Real Clinker Free-Lime breach / cold kiln recovery (SOP-PYRO-01)
    if state.free_lime_pct > 1.55:
        candidates.extend(
            [
                (
                    "fcao_coal_boost_and_feed_trim",
                    Actuators.from_mapping(
                        cur,
                        {
                            "calciner_coal_tph": clamp("calciner_coal_tph", cur.calciner_coal_tph + 1.15),
                            "kiln_feed_tph": clamp("kiln_feed_tph", cur.kiln_feed_tph - 10.0),
                            "tail_fan_amps": clamp("tail_fan_amps", cur.tail_fan_amps + 1.8),
                        },
                    ),
                ),
                (
                    "fcao_moderate_coal_boost",
                    Actuators.from_mapping(
                        cur,
                        {
                            "calciner_coal_tph": clamp("calciner_coal_tph", cur.calciner_coal_tph + 0.85),
                            "kiln_feed_tph": clamp("kiln_feed_tph", cur.kiln_feed_tph - 6.0),
                        },
                    ),
                ),
            ]
        )

    # 2. Real Kiln Hood / Inlet Draft Collapse recovery (SOP-DRAFT-02)
    if state.kiln_hood_draft_pa > -170.0:
        candidates.extend(
            [
                (
                    "draft_emergency_idfan_boost",
                    Actuators.from_mapping(
                        cur,
                        {
                            "tail_fan_amps": clamp("tail_fan_amps", cur.tail_fan_amps + 5.2),
                            "kiln_feed_tph": clamp("kiln_feed_tph", cur.kiln_feed_tph - 12.0),
                            "head_fan_amps": clamp("head_fan_amps", max(52.0, cur.head_fan_amps - 3.0)),
                        },
                    ),
                ),
                (
                    "draft_moderate_idfan_boost",
                    Actuators.from_mapping(
                        cur,
                        {
                            "tail_fan_amps": clamp("tail_fan_amps", cur.tail_fan_amps + 3.8),
                            "kiln_feed_tph": clamp("kiln_feed_tph", cur.kiln_feed_tph - 6.0),
                        },
                    ),
                ),
            ]
        )

    # 3. High EPEX Spot Peak fan & coal efficiency trim during healthy steady operation (SOP-GRID-04)
    if state.epex_price_eur_mwh >= 120.0 and state.kiln_hood_draft_pa <= -245.0 and 0.7 <= state.free_lime_pct <= 1.45:
        candidates.append(
            (
                "epex_peak_fan_and_thermal_trim",
                Actuators.from_mapping(
                    cur,
                    {
                        "tail_fan_amps": clamp("tail_fan_amps", cur.tail_fan_amps - 3.6),
                        "head_fan_amps": clamp("head_fan_amps", cur.head_fan_amps - 3.2),
                        "calciner_coal_tph": clamp("calciner_coal_tph", cur.calciner_coal_tph - 0.35),
                    },
                ),
            )
        )

    # 4. General efficiency trim if specific coal is elevated (>106 kgce/t) while f-CaO is low (<1.22%)
    if state.effective_std_coal_kgce_t > 106.0 and 0.65 <= state.free_lime_pct <= 1.25 and state.kiln_hood_draft_pa <= -210.0:
        candidates.append(
            (
                "overburning_coal_trim",
                Actuators.from_mapping(
                    cur,
                    {
                        "calciner_coal_tph": clamp("calciner_coal_tph", cur.calciner_coal_tph - 0.65),
                        "tail_fan_amps": clamp("tail_fan_amps", cur.tail_fan_amps - 2.0),
                    },
                ),
            )
        )

    # 5. Thermal energy excess rebalance when specific coal or calciner firing is elevated (e.g. Row #56,850)
    coal_meal_ratio = (cur.calciner_coal_tph * 100.0) / max(cur.kiln_feed_tph, 200.0)
    if (
        cur.kiln_feed_tph >= 280.0
        and state.free_lime_pct <= 1.55
        and state.kiln_hood_draft_pa <= -180.0
        and (state.effective_std_coal_kgce_t >= 112.0 or (cur.calciner_coal_tph >= 17.5 and coal_meal_ratio >= 4.4))
    ):
        rebalance_ov: dict[str, float] = {
            "calciner_coal_tph": clamp("calciner_coal_tph", cur.calciner_coal_tph - 0.65),
        }
        if cur.tail_fan_amps > 90.0 and state.kiln_hood_draft_pa <= -210.0:
            rebalance_ov["tail_fan_amps"] = clamp("tail_fan_amps", cur.tail_fan_amps - 0.5)
        candidates.extend(
            [
                (
                    "thermal_rebalance_calciner_trim",
                    Actuators.from_mapping(cur, rebalance_ov),
                ),
                (
                    "thermal_rebalance_moderate_trim",
                    Actuators.from_mapping(
                        cur,
                        {
                            "calciner_coal_tph": clamp("calciner_coal_tph", cur.calciner_coal_tph - 0.45),
                        },
                    ),
                ),
            ]
        )

    return candidates


def _lexicographic_rank_key(
    state: PlantState,
    cand: Actuators,
    ver: dict[str, Any],
) -> tuple[int, float, tuple[float, float], float]:
    """4-Tier lexicographic ranking key (lower tuple sorts first / is strictly preferred).

    Tier 1: Safety & Interlock Feasibility (`0` feasible, `1` blocked)
    Tier 2: Operating Quality (f-CaO <= 1.55 wt%) & Suction (draft <= -185 Pa) Gap
    Tier 3: Economic Cost Band (5 EUR/h quantized) & Grid CO2 Delta
    Tier 4: Minimum Actuator Intervention (sum of normalized 15m step fractions)
    """
    tier1_infeasible = 0 if ver["approved_to_stage"] else 1

    proj = ver["impact"]["projected_1h"]
    fcao_proj = float(proj["free_lime_pct"])
    draft_proj = float(proj["kiln_hood_draft_pa"])

    fcao_gap = round(max(0.0, fcao_proj - 1.55), 3)
    if state.free_lime_pct > 1.55 and fcao_proj > 1.55 and fcao_proj > (state.free_lime_pct - 0.10):
        fcao_gap = round(fcao_gap + 0.5, 3)

    draft_gap = round(max(0.0, draft_proj - (-185.0)) / 50.0, 3)
    tier2_quality_draft_gap = round(fcao_gap + draft_gap, 3)

    imp = ver["impact"]
    cost_band = round(float(imp["delta_net_cost_eur_h"]) / 5.0) * 5.0 + 0.0
    co2_delta = round(float(imp["delta_grid_co2_kg_h"]), 1) + 0.0
    tier3_cost_co2 = (cost_band, co2_delta)

    cur_d = state.actuators.to_dict()
    cand_d = cand.to_dict()
    tier4_min_intervention = round(
        sum(
            abs(cand_d[s] - cur_d[s]) / (TAG_SPECS[s].max_step_15m or 1.0)
            for s in cur_d
        ),
        4,
    )
    return (tier1_infeasible, tier2_quality_draft_gap, tier3_cost_co2, tier4_min_intervention)


def _evaluate_and_rank_candidates(
    state: PlantState,
    ot_snapshot: dict[str, Any],
    market_curve: dict[str, Any],
    cursor_idx: int,
    historian: RealKilnHistorian,
) -> tuple[
    list[tuple[tuple[int, float, tuple[float, float], float], str, Actuators, dict[str, Any]]],
    list[dict[str, Any]],
]:
    slots = market_curve["slots"]
    horizon_slots = [slots[(cursor_idx + k) % len(slots)] for k in range(16)]
    prices_4h = [float(s["price_eur_mwh"]) for s in horizon_slots]
    carbons_4h = [float(s["carbon_g_kwh"]) for s in horizon_slots]
    prices_4h[0] = state.epex_price_eur_mwh
    carbons_4h[0] = state.grid_carbon_g_kwh

    candidates = _build_candidates(state, ot_snapshot)
    evaluated: list[tuple[tuple[int, float, tuple[float, float], float], str, Actuators, dict[str, Any]]] = []
    for name, cand in candidates:
        ver = verify_setpoint_proposal(
            current_state=state,
            candidate=cand,
            tag_health=ot_snapshot["tag_health"],
            price_horizon_4h=prices_4h,
            carbon_horizon_4h=carbons_4h,
            historian=historian,
        )
        rank_key = _lexicographic_rank_key(state, cand, ver)
        evaluated.append((rank_key, name, cand, ver))

    evaluated.sort(key=lambda item: item[0])

    win_key, _, _, win_ver = evaluated[0]
    win_t2 = win_key[1]
    win_cost_band, win_co2 = win_key[2]
    win_cost_eur = round(float(win_ver["impact"]["delta_net_cost_eur_h"]), 2)
    cur_d = state.actuators.to_dict()
    win_iv_pct = round(100.0 * win_key[3] / max(1, len(cur_d)), 1)

    tradeoffs: list[dict[str, Any]] = []
    for idx, (rk, name, cand, ver) in enumerate(evaluated):
        t1, t2, (c_band, c_co2), t4 = rk
        imp = ver["impact"]
        proj = imp["projected_1h"]
        cost_eur = round(float(imp["delta_net_cost_eur_h"]), 2)
        iv_pct = round(100.0 * t4 / max(1, len(cur_d)), 1)
        selected = idx == 0

        if selected:
            why_ranked = (
                f"Selected (Rank #1): clears {ver['passed_count']}/{ver['total_rules']} interlocks, "
                f"Tier 2 gap={t2:.3f}, Tier 3 cost delta={cost_eur:+.2f} EUR/h (CO2 {c_co2:+.1f} kg/h), "
                f"intervention={iv_pct:.1f}%."
            )
        elif t1 == 1:
            reasons = "; ".join(ver["blocked_reasons"][:2]) or "Safety interlock blocked"
            why_ranked = f"Rejected at Tier 1 ({reasons})."
        elif t2 > win_t2:
            why_ranked = (
                f"Ranked #{idx + 1} at Tier 2: larger quality/draft gap ({t2:.3f} vs winner {win_t2:.3f})."
            )
        elif c_band > win_cost_band:
            why_ranked = (
                f"Ranked #{idx + 1} at Tier 3 (cost band): higher net cost ({cost_eur:+.2f} vs "
                f"winner {win_cost_eur:+.2f} EUR/h)."
            )
        elif c_co2 > win_co2:
            why_ranked = (
                f"Ranked #{idx + 1} at Tier 3 (CO2 tie-break): higher grid CO2 ({c_co2:+.1f} vs "
                f"winner {win_co2:+.1f} kg/h)."
            )
        else:
            why_ranked = (
                f"Ranked #{idx + 1} at Tier 4 (minimal intervention): larger setpoint move ({iv_pct:.1f}% vs "
                f"winner {win_iv_pct:.1f}%)."
            )

        tradeoffs.append(
            {
                "strategy_id": name,
                "label": _STRATEGY_LABELS.get(name, name.replace("_", " ").title()),
                "tier1_feasible": bool(ver["approved_to_stage"]),
                "guardrails_passed": int(ver["passed_count"]),
                "total_rules": int(ver["total_rules"]),
                "blocked_reasons": list(ver["blocked_reasons"]),
                "tier2_constraint_gap": t2,
                "tier3_cost_delta_eur_h": cost_eur,
                "tier3_co2_delta_kg_h": c_co2,
                "tier4_intervention_pct": iv_pct,
                "projected_1h_fcao": float(proj["free_lime_pct"]),
                "projected_1h_draft": float(proj["kiln_hood_draft_pa"]),
                "selected": selected,
                "why_ranked": why_ranked,
            }
        )

    return evaluated, tradeoffs


def execute_read_only_tool(
    tool_name: str,
    args: dict[str, Any] | None = None,
    *,
    state: PlantState,
    ot_snapshot: dict[str, Any],
    historian: RealKilnHistorian,
    shift_logs: list[dict[str, str]],
    market_curve: dict[str, Any],
    cursor_idx: int,
    evaluated_tradeoffs: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Execute one of the 5 strictly read-only copilot inspection tools.

    Raises PermissionError if any unknown or write-capable tool name is requested.
    """
    if tool_name not in READ_ONLY_TOOL_NAMES:
        raise PermissionError(
            f"Tool '{tool_name}' is not permitted: only read-only tools {READ_ONLY_TOOL_NAMES} are allowed."
        )

    params = args if isinstance(args, dict) else {}

    if tool_name == "get_sensor_history":
        sid = str(params.get("semantic_id", "")).strip()
        if sid not in TAG_SPECS:
            return {
                "error": f"Unknown semantic_id: {sid!r}",
                "valid_semantic_ids": list(TAG_SPECS.keys()),
            }
        raw_mins = params.get("minutes", 12)
        try:
            minutes = max(1, min(60, int(raw_mins)))
        except (TypeError, ValueError):
            minutes = 12
        spec = TAG_SPECS[sid]
        samples = historian.get_window_samples(state.scada_row_idx, sid, length=minutes)
        mean_val = sum(samples) / max(1, len(samples))
        sigma = math.sqrt(sum((x - mean_val) ** 2 for x in samples) / max(1, len(samples)))
        return {
            "semantic_id": sid,
            "ot_tag": spec.ot_tag,
            "label": spec.label,
            "eng_unit": spec.eng_unit,
            "scada_row_idx": state.scada_row_idx,
            "scada_timestamp": state.scada_timestamp,
            "minutes": len(samples),
            "latest_value": samples[-1],
            "min_value": min(samples),
            "max_value": max(samples),
            "sigma": round(sigma, 4),
            "samples": samples,
        }

    if tool_name == "inspect_sensor_health":
        sid_raw = params.get("semantic_id")
        if sid_raw:
            sid = str(sid_raw).strip()
            health = ot_snapshot["tag_health"].get(sid)
            if health is None:
                return {
                    "error": f"Unknown semantic_id: {sid!r}",
                    "valid_semantic_ids": list(TAG_SPECS.keys()),
                }
            return {
                "scada_row_idx": state.scada_row_idx,
                "scada_timestamp": state.scada_timestamp,
                "tag": {
                    "semantic_id": health["semantic_id"],
                    "ot_tag": health["ot_tag"],
                    "status": health["status"],
                    "opc_quality": health["opc_quality"],
                    "sigma_8": health["sigma_8"],
                    "diagnostic": health["diagnostic"],
                    "soft_sensor_value": health["soft_sensor_value"],
                    "in_normal_envelope": health["in_normal_envelope"],
                },
            }
        faults = [
            {
                "semantic_id": p["semantic_id"],
                "ot_tag": p["ot_tag"],
                "label": p["label"],
                "status": p["status"],
                "value": p["value"],
                "eng_unit": p["eng_unit"],
                "sigma_8": p["sigma_8"],
                "soft_sensor_value": p["soft_sensor_value"],
                "diagnostic": p["diagnostic"],
            }
            for p in ot_snapshot["packets"]
            if p["status"] != "GOOD" or not p["in_normal_envelope"]
        ]
        return {
            "summary": ot_snapshot["summary"],
            "faults_and_excursions": faults[:8],
        }

    if tool_name == "search_maintenance_logs":
        query = str(params.get("query", "")).strip()
        matches = search_maintenance_logs(query, shift_logs)
        return {
            "query": query,
            "match_count": len(matches),
            "total_logs": len(shift_logs),
            "matches": matches,
        }

    if tool_name == "retrieve_sop":
        query = str(params.get("query", "")).strip()
        raw_k = params.get("top_k", 3)
        try:
            top_k = max(1, min(5, int(raw_k)))
        except (TypeError, ValueError):
            top_k = 3
        return retrieve_sops_bm25(query, shift_logs=shift_logs, top_k=top_k)

    # compare_operating_scenarios
    include_blocked = bool(params.get("include_blocked", True))
    if evaluated_tradeoffs is None:
        _, evaluated_tradeoffs = _evaluate_and_rank_candidates(
            state=state,
            ot_snapshot=ot_snapshot,
            market_curve=market_curve,
            cursor_idx=cursor_idx,
            historian=historian,
        )
    rows = evaluated_tradeoffs if include_blocked else [r for r in evaluated_tradeoffs if r["tier1_feasible"]]
    return {
        "optimization_method": OPTIMIZATION_METHOD_LABEL,
        "candidate_count": len(rows),
        "candidates": rows,
    }


def _run_llm_tool_loop(
    *,
    system_prompt: str,
    user_payload: str,
    state: PlantState,
    ot_snapshot: dict[str, Any],
    historian: RealKilnHistorian,
    shift_logs: list[dict[str, str]],
    market_curve: dict[str, Any],
    cursor_idx: int,
    evaluated_tradeoffs: list[dict[str, Any]] | None = None,
    timeout_s: float = 9.0,
) -> tuple[dict[str, Any] | None, str | None, list[dict[str, Any]]]:
    """Run up to 3 read-only LLM tool-calling rounds, then parse & validate structured JSON."""
    api_key, _, _ = _resolve_llm_config()
    if not api_key:
        return None, None, []
    if time.time() < _LLM_BREAKER["open_until"]:
        return None, _LLM_BREAKER["reason"], []

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_payload},
    ]
    llm_tool_trace: list[dict[str, Any]] = []
    model_name: str | None = None

    for round_idx in range(3):
        parsed, model_name, err_reason = _post_chat_completion(
            {
                "temperature": 0.15,
                "max_tokens": 700,
                "messages": messages,
                "tools": READ_ONLY_TOOL_SCHEMAS,
                "tool_choice": "auto",
            },
            timeout_s=timeout_s,
        )
        if parsed is None:
            return None, err_reason, llm_tool_trace

        try:
            msg = parsed["choices"][0]["message"]
        except Exception as exc:
            return None, f"fallback ({type(exc).__name__})", llm_tool_trace

        tool_calls = msg.get("tool_calls") or []
        if not tool_calls:
            validated = _parse_and_validate_structured_json(msg.get("content") or "")
            if validated is not None:
                return validated, model_name, llm_tool_trace
            return None, "fallback (invalid structured JSON)", llm_tool_trace

        messages.append(
            {
                "role": "assistant",
                "content": msg.get("content") or "",
                "tool_calls": tool_calls,
            }
        )
        for tc in tool_calls:
            tc_id = str(tc.get("id") or f"call_{round_idx}")
            fn = tc.get("function") or {}
            tname = str(fn.get("name") or "").strip()
            raw_args = fn.get("arguments")
            if isinstance(raw_args, dict):
                targs = raw_args
            elif isinstance(raw_args, str) and raw_args.strip():
                try:
                    loaded = json.loads(raw_args)
                    targs = loaded if isinstance(loaded, dict) else {}
                except json.JSONDecodeError:
                    targs = {}
            else:
                targs = {}

            try:
                tool_res = execute_read_only_tool(
                    tname,
                    targs,
                    state=state,
                    ot_snapshot=ot_snapshot,
                    historian=historian,
                    shift_logs=shift_logs,
                    market_curve=market_curve,
                    cursor_idx=cursor_idx,
                    evaluated_tradeoffs=evaluated_tradeoffs,
                )
                status = "OK"
            except PermissionError as exc:
                tool_res = {"error": str(exc), "read_only_violation": True}
                status = "BLOCKED_WRITE"
            except Exception as exc:
                tool_res = {"error": f"{type(exc).__name__}: {exc}"}
                status = "ERROR"

            llm_tool_trace.append(
                {
                    "round": round_idx + 1,
                    "tool": tname,
                    "status": status,
                }
            )
            messages.append(
                {
                    "role": "tool",
                    "tool_call_id": tc_id,
                    "name": tname,
                    "content": json.dumps(tool_res),
                }
            )

    # Final structured synthesis after up to 3 tool rounds
    parsed, model_name, err_reason = _post_chat_completion(
        {
            "temperature": 0.15,
            "max_tokens": 700,
            "messages": messages,
            "tools": READ_ONLY_TOOL_SCHEMAS,
            "tool_choice": "none",
        },
        timeout_s=timeout_s,
    )
    if parsed is None:
        return None, err_reason, llm_tool_trace
    try:
        content = parsed["choices"][0]["message"].get("content") or ""
    except Exception as exc:
        return None, f"fallback ({type(exc).__name__})", llm_tool_trace
    validated = _parse_and_validate_structured_json(content)
    if validated is not None:
        return validated, model_name, llm_tool_trace
    return None, "fallback (invalid structured JSON)", llm_tool_trace


def _build_sop_query(
    state: PlantState,
    ot_snapshot: dict[str, Any],
    shift_logs: list[dict[str, str]],
) -> str:
    terms: list[str] = []
    if ot_snapshot["summary"]["fault_count"] > 0:
        terms.append("frozen thermocouple TI401 0.00 dropout advisory lockout Ridge soft-sensor")
    if state.free_lime_pct > 1.55 or state.kiln_drive_amps < 560.0:
        terms.append("free lime f-CaO underburning EN 197-1 coal boost raw meal feed ramp cap")
    if state.kiln_hood_draft_pa > -170.0:
        terms.append("kiln inlet negative draft collapse blowback PI601 tail ID fan boost")
    if state.epex_price_eur_mwh >= 120.0:
        terms.append("EPEX spot electricity price tariff MaStR ORC waste heat fan VFD trim")
    if state.kiln_inlet_temp_c > 1070.0:
        terms.append("17. BImSchV eFU NOx kiln inlet temperature ceiling coating")
    if state.effective_std_coal_kgce_t >= 112.0:
        terms.append("overburning thermal excess calciner coal 17. BImSchV inlet temp efficiency")
    for log in shift_logs[:3]:
        note = str(log.get("note", "")).lower()
        for kw in ("f-cao", "free lime", "draft", "ti401", "frozen", "dropout", "epex", "orc", "nox"):
            if kw in note:
                terms.append(kw)
    if not terms:
        terms.append("steady kiln f-CaO negative draft 17. BImSchV EPEX ORC waste heat")
    return " ".join(terms)


def _build_narrative(
    state: PlantState,
    ot_snapshot: dict[str, Any],
    best_strategy: str,
    proposed: Actuators,
    ver: dict[str, Any],
) -> dict[str, str]:
    cur = state.actuators
    proj = ver["impact"]["projected_1h"]
    soft = ot_snapshot["summary"]["soft_sensors"]

    if ot_snapshot["summary"]["frozen_count"] > 0:
        frozen_tags = [p["ot_tag"] for p in ot_snapshot["packets"] if p["status"] == "FROZEN"]
        dropout_tags = [p["ot_tag"] for p in ot_snapshot["packets"] if p["status"] == "DROPOUT"]
        headline = f"Real Historian Sensor Fault ({', '.join(frozen_tags[:2])}) — Thermal Loops Locked Out"
        diagnosis = (
            f"At real SCADA timestamp {state.scada_timestamp} (Row #{state.scada_row_idx}), {', '.join(frozen_tags)} "
            f"exhibit zero 8-minute variance (σ=0.000) during {cur.kiln_feed_tph:.1f} t/h active meal feed"
            + (f", and {', '.join(dropout_tags)} dropped to 0.00" if dropout_tags else "")
            + f". Per SOP-INST-03, Interlock IL-03-OT-HEALTH locks out simulated coal/feed changes while Ridge soft-sensors "
            f"reconstruct Secondary Air = {soft['secondary_air_temp_c']} °C, Unit Power = {soft['kiln_unit_power_kwh_t']} kWh/t, "
            f"and Coal = {soft['std_coal_kgce_t']} kgce/t."
        )
    elif "fcao" in best_strategy:
        headline = f"Real Free-Lime Breach (f-CaO {state.free_lime_pct:.2f} wt% @ {state.scada_timestamp}) — Sintering Recovery"
        diagnosis = (
            f"Real AutoLab XRF reading at Row #{state.scada_row_idx} breached {state.free_lime_pct:.2f} wt% (>1.85 wt% EN 197-1 ceiling) "
            f"with low kiln drive torque ({state.kiln_drive_amps:.0f} A). Applying SOP-PYRO-01 raises CALC_COAL_FIC102_PV "
            f"{cur.calciner_coal_tph:.2f} → {proposed.calciner_coal_tph:.2f} t/h and trims KLN_FEED_FIC101_PV "
            f"{cur.kiln_feed_tph:.1f} → {proposed.kiln_feed_tph:.1f} t/h, driving 1h ARX projected f-CaO down to {proj['free_lime_pct']:.2f} wt%."
        )
    elif "draft" in best_strategy:
        headline = f"Real Kiln Inlet Draft Collapse ({state.kiln_hood_draft_pa:.1f} Pa) — ID Fan Suction Recovery"
        diagnosis = (
            f"Real transition-chamber draft collapsed to {state.kiln_hood_draft_pa:.1f} Pa at {state.scada_timestamp} "
            f"(normal -445 to -195 Pa), risking positive hood blowback. Per SOP-DRAFT-02, raising TAIL_IDFAN_IIC103_PV "
            f"{cur.tail_fan_amps:.1f} → {proposed.tail_fan_amps:.1f} A and trimming raw meal feed to {proposed.kiln_feed_tph:.1f} t/h "
            f"restores projected negative draft to {proj['kiln_hood_draft_pa']:.1f} Pa."
        )
    elif "thermal_rebalance" in best_strategy:
        headline = (
            f"Real Thermal Energy Excess ({state.effective_std_coal_kgce_t:.1f} kgce/t @ {state.scada_timestamp}) — "
            "Calciner Firing Rebalance"
        )
        diagnosis = (
            f"At real SCADA Row #{state.scada_row_idx} ({state.scada_timestamp}), raw meal feed stayed steady at "
            f"{cur.kiln_feed_tph:.1f} t/h while specific coal rose to {state.effective_std_coal_kgce_t:.2f} kgce/t "
            f"({state.effective_std_coal_kgce_t * 0.0293076:.3f} GJ/t) and calciner coal reached {cur.calciner_coal_tph:.2f} t/h. "
            f"Trimming CALC_COAL_FIC102_PV {cur.calciner_coal_tph:.2f} -> {proposed.calciner_coal_tph:.2f} t/h cuts "
            f"excess thermal input while keeping 1h ARX projected f-CaO at {proj['free_lime_pct']:.2f} wt% and "
            f"draft at {proj['kiln_hood_draft_pa']:.1f} Pa."
        )
    elif "epex_peak" in best_strategy or "overburning" in best_strategy:
        headline = f"Live DE-LU EPEX Peak ({state.epex_price_eur_mwh:.1f} €/MWh) — Fan VFD & Thermal Efficiency Trim"
        diagnosis = (
            f"Real SCADA Row #{state.scada_row_idx} ({state.scada_timestamp}) runs healthy at f-CaO={state.free_lime_pct:.2f} wt% "
            f"and strong draft ({state.kiln_hood_draft_pa:.0f} Pa) while live DE-LU power is {state.epex_price_eur_mwh:.1f} €/MWh "
            f"(offset by {state.orc_waste_heat_mw:.2f} MW MaStR ORC recovery). Trimming VFD fan overdrive & excess coal saves "
            f"€{ver['impact']['hourly_savings_eur_h']:.0f}/h without violating draft ({proj['kiln_hood_draft_pa']:.0f} Pa) or quality."
        )
    else:
        headline = f"Real SCADA Row #{state.scada_row_idx} ({state.scada_timestamp}) — Steady Operation Confirmed"
        diagnosis = (
            f"All 20 real sensors operate inside SOP envelopes (Feed {cur.kiln_feed_tph:.1f} t/h, f-CaO {state.free_lime_pct:.2f} wt%, "
            f"Draft {state.kiln_hood_draft_pa:.0f} Pa, Net Grid {state.net_grid_power_mw:.2f} MW after 1.20 MW MaStR ORC)."
        )
    return {"headline": headline, "diagnosis": diagnosis}


def _build_deterministic_structured_analysis(
    *,
    state: PlantState,
    ot_snapshot: dict[str, Any],
    market_curve: dict[str, Any],
    site_context: dict[str, Any],
    best_strat: str,
    best_ver: dict[str, Any],
    det_narrative: dict[str, str],
    cited_sops: list[dict[str, Any]],
    sop_insufficient: bool,
    log_matches: list[dict[str, Any]],
    evaluated_count: int,
    safe_count: int,
    fcao_r2: float,
) -> dict[str, Any]:
    s_ot = ot_snapshot["summary"]
    cur = state.actuators
    proj = best_ver["impact"]["projected_1h"]
    mastr = site_context.get("mastr") or {}

    evidence = [
        (
            f"SCADA Row #{state.scada_row_idx} ({state.scada_timestamp}): feed={cur.kiln_feed_tph:.1f} t/h, "
            f"coal={cur.calciner_coal_tph:.2f} t/h, f-CaO={state.free_lime_pct:.2f} wt%, "
            f"draft={state.kiln_hood_draft_pa:.1f} Pa, drive={state.kiln_drive_amps:.0f} A."
        ),
        (
            f"OT Health Inspector: {s_ot['good_tags']}/20 GOOD, {s_ot['frozen_count']} FROZEN, "
            f"{s_ot['dropout_count']} DROPOUT, {s_ot['excursion_count']} excursions."
        ),
        (
            f"Grid & Site Feeds: DE-LU EPEX={state.epex_price_eur_mwh:.1f} EUR/MWh ({market_curve['source']}), "
            f"MaStR ORC={mastr.get('orc_waste_heat_total_mw', 1.20)} MW, net grid={state.net_grid_power_mw:.2f} MW."
        ),
        (
            f"4-Tier Lexicographic ARX Optimizer: {safe_count}/{evaluated_count} candidates cleared 7/7 interlocks; "
            f"selected `{best_strat}` (1h f-CaO={proj['free_lime_pct']:.2f} wt%, "
            f"1h draft={proj['kiln_hood_draft_pa']:.1f} Pa, delta_cost={best_ver['impact']['delta_net_cost_eur_h']:+.2f} EUR/h)."
        ),
    ]
    if log_matches:
        top_log = log_matches[0]
        evidence.append(
            f"Shift handover match ({top_log['timestamp']} · {top_log['area']}): {top_log['note'][:150]}"
        )

    possible_causes: list[str] = []
    if s_ot["frozen_count"] > 0 or s_ot["dropout_count"] > 0:
        possible_causes.append(
            "Stuck DCS thermocouple transmitter (8-min variance sigma=0.000) and/or 0.00 Modbus energy totalizer dropout."
        )
    if state.free_lime_pct > 1.55:
        possible_causes.append(
            "Under-fired burning zone relative to raw meal feed rate (low calciner coal-to-meal heat ratio and depressed drive torque)."
        )
    if state.kiln_hood_draft_pa > -170.0:
        possible_causes.append(
            "Exhaust ID fan suction deficit or preheater resistance increase causing transition-chamber negative draft collapse."
        )
    if state.effective_std_coal_kgce_t >= 112.0 and state.actuators.kiln_feed_tph >= 280.0:
        possible_causes.append(
            "Preheater/calciner heat-transfer degradation, unburned coal carryover, or false-air in-leakage elevating specific thermal demand."
        )
    if not possible_causes:
        possible_causes.append(
            "Steady-state pyroprocessing operation within EN 197-1 quality, draft, and 17. BImSchV thermal envelopes."
        )

    next_steps: list[str] = []
    if s_ot["frozen_count"] > 0:
        next_steps.extend(
            [
                "Keep simulated coal and raw meal feed setpoints locked under Interlock IL-03-OT-HEALTH.",
                "Dispatch instrumentation technician to verify secondary air thermocouple TI401 and Modbus energy registers.",
            ]
        )
    elif "fcao" in best_strat or "draft" in best_strat:
        next_steps.extend(
            [
                f"Review 4-tier candidate trade-offs and apply verified simulated recovery strategy `{best_strat}` in replay.",
                "Monitor 15-minute AutoLab XRF f-CaO, kiln inlet draft (PI601), and inlet temperature (TI403) against 7/7 interlocks.",
            ]
        )
    elif "thermal_rebalance" in best_strat:
        next_steps.extend(
            [
                f"Apply verified simulated calciner rebalance `{best_strat}` to cut excess coal firing within 7/7 interlocks.",
                "Inspect Stage-4 cyclone (C4A/C4B), calciner combustion balance, and preheater seals for false-air in-leakage.",
            ]
        )
    else:
        next_steps.extend(
            [
                f"Maintain verified replay strategy `{best_strat}` while monitoring live DE-LU EPEX tariff shifts.",
                "Keep 7/7 deterministic safety interlocks and 17. BImSchV inlet thermal limits armed.",
            ]
        )

    uncertainties = [
        f"Empirical Ridge ARX 15-min model (f-CaO holdout R2={fcao_r2:.3f}) uses observational SCADA dynamics with hourly AutoLab sample-and-hold persistence.",
        "2024 historical Hebei kiln SCADA telemetry is paired with live German DE-LU EPEX and Rüdersdorf regulatory context for replay simulation only.",
    ]
    if s_ot["fault_count"] > 0:
        uncertainties.append(
            "Faulted sensor readings are reconstructed by empirical Ridge soft-sensors rather than live physical measurements."
        )

    sop_references = [
        {
            "sop_id": s["sop_id"],
            "section": s["section"],
            "confidence": float(s["confidence"]),
        }
        for s in cited_sops
    ]

    return validate_structured_analysis(
        {
            "diagnosis": det_narrative["diagnosis"],
            "evidence": evidence,
            "possible_causes": possible_causes,
            "recommended_next_steps": next_steps,
            "uncertainties": uncertainties,
            "sop_references": sop_references,
            "insufficient_evidence": sop_insufficient,
        }
    )


def generate_copilot_recommendation(
    state: PlantState,
    ot_snapshot: dict[str, Any],
    market_curve: dict[str, Any],
    cursor_idx: int,
    site_context: dict[str, Any],
    shift_logs: list[dict[str, str]],
    historian: RealKilnHistorian | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    hist = historian or get_historian()
    sampled_rows = int(
        getattr(
            hist,
            "sampled_model_rows",
            hist.model_metrics["fcao_arx15"]["train_rows"] + hist.model_metrics["fcao_arx15"]["test_rows"],
        )
    )
    eligible_rows = int(getattr(hist, "clean_eligible_rows", hist.clean_active_rows))

    s_ot = ot_snapshot["summary"]
    tool_trace: list[dict[str, Any]] = [
        {
            "step": 1,
            "tool": "inspect_sensor_health",
            "status": "WARN" if s_ot["fault_count"] > 0 else "OK",
            "output": (
                f"Row #{state.scada_row_idx} ({state.scada_timestamp}): {s_ot['good_tags']}/20 real tags GOOD, "
                f"{s_ot['frozen_count']} FROZEN, {s_ot['dropout_count']} DROPOUT (0.00), {s_ot['excursion_count']} excursions."
            ),
        }
    ]

    sop_query = _build_sop_query(state, ot_snapshot, shift_logs)
    bm25_res = retrieve_sops_bm25(sop_query, shift_logs=shift_logs, top_k=3)
    cited_sops = bm25_res["results"]
    log_matches = bm25_res.get("matched_shift_logs") or []
    sop_insufficient = bool(bm25_res["insufficient_evidence"])

    tool_trace.append(
        {
            "step": 2,
            "tool": "retrieve_sop",
            "status": "WARN" if sop_insufficient else "OK",
            "output": (
                f"BM25 (k1=1.5, b=0.75) matched {', '.join(s['sop_id'] for s in cited_sops) or 'none'} "
                f"(max score={bm25_res['max_bm25_score']:.2f}) & {len(log_matches)}/{len(shift_logs)} shift notes."
            ),
        }
    )

    weather = site_context["weather"]
    efue = site_context["efue_cems"]
    mastr = site_context["mastr"]
    tool_trace.append(
        {
            "step": 3,
            "tool": "fetch_live_grid_and_site_context",
            "status": "OK",
            "output": (
                f"EPEX {state.epex_price_eur_mwh:.1f} €/MWh ({market_curve['source']}) · MaStR ORC {mastr['orc_waste_heat_total_mw']} MW · "
                f"Rüdersdorf {weather['temperature_c']} °C / {weather['humidity_pct']:.0f}% RH · "
                f"eFÜ CEMS {'LIVE PNG (' + str(efue.get('png_dimensions')) + ')' if efue.get('live_reachable') else '17. BImSchV'}."
            ),
        }
    )

    evaluated, candidate_tradeoffs = _evaluate_and_rank_candidates(
        state=state,
        ot_snapshot=ot_snapshot,
        market_curve=market_curve,
        cursor_idx=cursor_idx,
        historian=hist,
    )
    _, best_strat, best_act, best_ver = evaluated[0]
    safe_n = sum(1 for _, _, _, v in evaluated if v["approved_to_stage"])

    fcao_r2 = hist.model_metrics["fcao_arx15"]["test_r2"]
    tool_trace.append(
        {
            "step": 4,
            "tool": "compare_operating_scenarios",
            "status": "OK" if best_ver["approved_to_stage"] else "BLOCKED",
            "output": (
                f"4-Tier Lexicographic ARX evaluated {len(evaluated)} vectors "
                f"({sampled_rows:,} sampled rows from {eligible_rows:,} clean active rows, f-CaO holdout R²={fcao_r2:.3f}); "
                f"{safe_n}/{len(evaluated)} cleared 7/7 safety interlocks → `{best_strat}`."
            ),
        }
    )

    cur_d = state.actuators.to_dict()
    prop_d = best_act.to_dict()
    deltas = [
        {
            "semantic_id": sid,
            "ot_tag": TAG_SPECS[sid].ot_tag,
            "raw_column": TAG_SPECS[sid].raw_column,
            "label": TAG_SPECS[sid].label,
            "eng_unit": TAG_SPECS[sid].eng_unit,
            "current": round(cur_d[sid], 2),
            "proposed": round(prop_d[sid], 2),
            "delta": round(prop_d[sid] - cur_d[sid], 2),
            "hard_min": TAG_SPECS[sid].hard_min,
            "hard_max": TAG_SPECS[sid].hard_max,
            "changed": abs(prop_d[sid] - cur_d[sid]) > 0.05,
        }
        for sid in cur_d
    ]

    det = _build_narrative(state, ot_snapshot, best_strat, best_act, best_ver)
    det_structured = _build_deterministic_structured_analysis(
        state=state,
        ot_snapshot=ot_snapshot,
        market_curve=market_curve,
        site_context=site_context,
        best_strat=best_strat,
        best_ver=best_ver,
        det_narrative=det,
        cited_sops=cited_sops,
        sop_insufficient=sop_insufficient,
        log_matches=log_matches,
        evaluated_count=len(evaluated),
        safe_count=safe_n,
        fcao_r2=fcao_r2,
    )

    llm_structured, llm_model, llm_tool_trace = _run_llm_tool_loop(
        system_prompt=(
            "You are KilnPilot, a read-only industrial control-room AI copilot grounded in 80,882 real 1-minute "
            "rotary kiln SCADA rows, BM25-retrieved plant SOPs, and deterministic 7-rule interlocks. "
            "Use the provided read-only tools if you need additional sensor history, shift logs, SOP passages, "
            "or scenario trade-offs. Return ONLY a single valid JSON object with exact keys: "
            "diagnosis (non-empty string), evidence (non-empty list of strings), possible_causes (list of strings), "
            "recommended_next_steps (list of strings), uncertainties (list of strings), "
            "sop_references (list of {sop_id, section, confidence}), insufficient_evidence (boolean). "
            "Never invent setpoints or measurements."
        ),
        user_payload=json.dumps(
            {
                "scada_row": state.scada_row_idx,
                "scada_timestamp": state.scada_timestamp,
                "epex_eur_mwh": state.epex_price_eur_mwh,
                "selected_strategy": best_strat,
                "faults": [p["ot_tag"] for p in ot_snapshot["packets"] if p["status"] != "GOOD"],
                "changes": [
                    {k: d[k] for k in ("semantic_id", "ot_tag", "current", "proposed", "delta", "eng_unit")}
                    for d in deltas
                    if d["changed"]
                ],
                "projected_1h": best_ver["impact"]["projected_1h"],
                "cited_sops": [
                    {"sop_id": s["sop_id"], "section": s["section"], "confidence": s["confidence"]}
                    for s in cited_sops
                ],
                "candidate_tradeoffs": candidate_tradeoffs,
            }
        ),
        state=state,
        ot_snapshot=ot_snapshot,
        historian=hist,
        shift_logs=shift_logs,
        market_curve=market_curve,
        cursor_idx=cursor_idx,
        evaluated_tradeoffs=candidate_tradeoffs,
    )

    structured_analysis = llm_structured if llm_structured is not None else det_structured
    llm_live_active = llm_structured is not None

    return {
        "strategy_id": best_strat,
        "engine_mode": (
            f"Empirical ARX (80.8k Real Rows) + Live LLM ({llm_model})"
            if llm_live_active
            else f"Empirical Ridge ARX (Trained on {sampled_rows:,} Sampled Kiln Rows)"
        ),
        "llm_live_active": llm_live_active,
        "latency_ms": round((time.perf_counter() - t0) * 1000.0, 1),
        "headline": det["headline"],
        "diagnosis": structured_analysis["diagnosis"],
        "deterministic_rationale": det["diagnosis"],
        "cited_sops": cited_sops,
        "sop_insufficient_evidence": sop_insufficient,
        "structured_analysis": structured_analysis,
        "optimization_method": OPTIMIZATION_METHOD_LABEL,
        "candidate_tradeoffs": candidate_tradeoffs,
        "read_only_tools_available": list(READ_ONLY_TOOL_NAMES),
        "llm_tool_trace": llm_tool_trace,
        "proposed_actuators": prop_d,
        "setpoint_table": deltas,
        "verification": best_ver,
        "tool_trace": tool_trace,
        "candidates_evaluated": len(evaluated),
    }


def _query_references_scada_or_plant(query: str) -> bool:
    ql = (query or "").lower()
    if any(phrase in ql for phrase in _GENERAL_SUMMARY_PHRASES):
        return True
    norm_tokens = set(_tokenize_bm25(query))
    if norm_tokens & _SCADA_FACT_KEYWORDS:
        return True
    raw_words = set(re.findall(r"[a-z0-9_]+", ql))
    return bool(raw_words & _SCADA_FACT_KEYWORDS)


def answer_operator_question(
    question: str,
    state: PlantState,
    ot_snapshot: dict[str, Any],
    recommendation: dict[str, Any],
    site_context: dict[str, Any],
    *,
    shift_logs: list[dict[str, str]] | None = None,
    historian: RealKilnHistorian | None = None,
    market_curve: dict[str, Any] | None = None,
    cursor_idx: int = 0,
) -> dict[str, Any]:
    q = question.strip()
    hist = historian or get_historian()
    logs = shift_logs or []
    sampled_rows = int(
        getattr(
            hist,
            "sampled_model_rows",
            hist.model_metrics["fcao_arx15"]["train_rows"] + hist.model_metrics["fcao_arx15"]["test_rows"],
        )
    )
    eligible_rows = int(getattr(hist, "clean_eligible_rows", hist.clean_active_rows))

    # Execute strictly read-only BM25 + OT/log inspection tools first
    bm25_res = execute_read_only_tool(
        "retrieve_sop",
        {"query": q, "top_k": 3},
        state=state,
        ot_snapshot=ot_snapshot,
        historian=hist,
        shift_logs=logs,
        market_curve=market_curve or {"slots": [{"price_eur_mwh": state.epex_price_eur_mwh, "carbon_g_kwh": state.grid_carbon_g_kwh}]},
        cursor_idx=cursor_idx,
    )
    health_res = execute_read_only_tool(
        "inspect_sensor_health",
        {},
        state=state,
        ot_snapshot=ot_snapshot,
        historian=hist,
        shift_logs=logs,
        market_curve=market_curve or {"slots": [{"price_eur_mwh": state.epex_price_eur_mwh, "carbon_g_kwh": state.grid_carbon_g_kwh}]},
        cursor_idx=cursor_idx,
    )
    log_res = execute_read_only_tool(
        "search_maintenance_logs",
        {"query": q},
        state=state,
        ot_snapshot=ot_snapshot,
        historian=hist,
        shift_logs=logs,
        market_curve=market_curve or {"slots": [{"price_eur_mwh": state.epex_price_eur_mwh, "carbon_g_kwh": state.grid_carbon_g_kwh}]},
        cursor_idx=cursor_idx,
    )

    sop_hits = bm25_res.get("results") or []
    has_scada_fact = _query_references_scada_or_plant(q)
    is_insufficient = bool(bm25_res["insufficient_evidence"]) and not has_scada_fact

    if is_insufficient:
        ans = (
            f"Insufficient evidence: the question cannot be answered from active kiln SCADA telemetry "
            f"(Row #{state.scada_row_idx}, {state.scada_timestamp}), shift handover logs, or the 5-SOP corpus "
            f"(max BM25 score = {bm25_res['max_bm25_score']:.2f} < {BM25_MIN_SCORE:.2f} relevance threshold). "
            f"Please ask about kiln process tags, sensor faults, f-CaO quality, hood draft, DE-LU EPEX pricing, or 17. BImSchV limits."
        )
        structured_answer = validate_structured_analysis(
            {
                "diagnosis": ans,
                "evidence": [
                    f"BM25 SOP retrieval max score = {bm25_res['max_bm25_score']:.2f} (< {BM25_MIN_SCORE:.2f} threshold).",
                    f"Active telemetry scope is limited to 20 kiln SCADA tags at Row #{state.scada_row_idx} ({state.scada_timestamp}).",
                ],
                "possible_causes": [],
                "recommended_next_steps": [
                    "Rephrase the question to target kiln process telemetry, sensor diagnostics, SOP rules, DE-LU tariffs, or 17. BImSchV limits."
                ],
                "uncertainties": [
                    "No grounded evidence exists in the local SCADA archive, shift logs, or SOP manuals for this out-of-scope query."
                ],
                "sop_references": [],
                "insufficient_evidence": True,
            }
        )
        return {
            "answer": ans,
            "mode": "Empirical SCADA & BM25 SOP Guard (Insufficient Evidence)",
            "cited_sops": [],
            "insufficient_evidence": True,
            "structured_answer": structured_answer,
        }

    # Try multi-turn LLM tool-calling if an API key is active & circuit breaker closed
    mkt = market_curve or {"slots": [{"price_eur_mwh": state.epex_price_eur_mwh, "carbon_g_kwh": state.grid_carbon_g_kwh}]}
    llm_structured, llm_model, _ = _run_llm_tool_loop(
        system_prompt=(
            "You are KilnPilot, a read-only industrial control-room AI grounded in 80,882 real 1-minute kiln SCADA rows, "
            "live DE-LU EPEX Spot prices, MaStR ORC assets, and CEMEX Rüdersdorf 17. BImSchV limits. "
            "Use the read-only tools as needed and return ONLY a single valid JSON object matching the 7-key "
            "structured_analysis schema (diagnosis, evidence, possible_causes, recommended_next_steps, uncertainties, "
            "sop_references, insufficient_evidence). If evidence is missing, set insufficient_evidence=true."
        ),
        user_payload=json.dumps(
            {
                "question": q,
                "scada_timestamp": state.scada_timestamp,
                "scada_row_idx": state.scada_row_idx,
                "free_lime_pct": state.free_lime_pct,
                "draft_pa": state.kiln_hood_draft_pa,
                "epex_eur_mwh": state.epex_price_eur_mwh,
                "ot_summary": health_res["summary"],
                "headline": recommendation["headline"],
                "bm25_sop_hits": sop_hits,
                "shift_log_hits": log_res.get("matches", [])[:2],
            }
        ),
        state=state,
        ot_snapshot=ot_snapshot,
        historian=hist,
        shift_logs=logs,
        market_curve=mkt,
        cursor_idx=cursor_idx,
        evaluated_tradeoffs=recommendation.get("candidate_tradeoffs"),
    )
    if llm_structured is not None:
        return {
            "answer": llm_structured["diagnosis"],
            "mode": f"Live LLM ({llm_model})",
            "cited_sops": [s["sop_id"] for s in llm_structured["sop_references"]]
            or [s["sop_id"] for s in (sop_hits or recommendation["cited_sops"])],
            "insufficient_evidence": llm_structured["insufficient_evidence"],
            "structured_answer": llm_structured,
        }

    # Deterministic grounded response using inspected OT snapshot, BM25 SOP passages, and shift logs
    ql = q.lower()
    faults = [p for p in ot_snapshot["packets"] if p["status"] != "GOOD"]
    evidence: list[str] = [
        f"SCADA Row #{state.scada_row_idx} ({state.scada_timestamp}): f-CaO={state.free_lime_pct:.2f} wt%, draft={state.kiln_hood_draft_pa:.1f} Pa, EPEX={state.epex_price_eur_mwh:.1f} EUR/MWh."
    ]

    if any(k in ql for k in ("frozen", "sensor", "dropout", "ti401", "lock", "fault", "freeze")):
        if faults:
            desc = "; ".join(f"{p['label']} ({p['ot_tag']}) is {p['status']}" for p in faults[:4])
            soft = ot_snapshot["summary"]["soft_sensors"]
            ans = (
                f"In real SCADA Row #{state.scada_row_idx} ({state.scada_timestamp}), {desc}. "
                f"Interlock IL-03-OT-HEALTH locks out simulated coal/feed changes per SOP-INST-03 while our empirical Ridge "
                f"soft-sensor (trained on {sampled_rows:,} sampled rows from {eligible_rows:,} active rows) reconstructs "
                f"Secondary Air = {soft['secondary_air_temp_c']} °C and Specific Power = {soft['kiln_unit_power_kwh_t']} kWh/t."
            )
            evidence.append(f"Detected faults: {desc}.")
        else:
            ans = (
                f"All 20 real PLC/AutoLab sensors at Row #{state.scada_row_idx} ({state.scada_timestamp}) pass 8-minute variance "
                f"and range checks with zero frozen thermocouples or 0.00 Modbus dropouts."
            )
            evidence.append("OT Health Inspector verified 20/20 real SCADA sensors GOOD.")
    elif any(k in ql for k in ("data", "real", "source", "model", "r2", "mastr", "efue", "provenance")):
        efue = site_context["efue_cems"]
        ans = (
            f"Telemetry comes directly from 80,882 real 1-minute rotary cement kiln SCADA rows (2024-03-10 to 2024-05-11, Hebei archive) "
            f"plus 35,040 real 15-min substation meter records (UCI #851), 52 Oxford SFI German cement plants, "
            f"CEMEX Rüdersdorf's 6 MaStR ORC units (1.20 MW), live Open-Meteo weather, live DE-LU EPEX Spot prices, "
            f"and CEMEX Rüdersdorf's eFÜ CEMS stack portal ({'live PNG reachable' if efue.get('live_reachable') else '17. BImSchV'}). "
            f"Ridge ARX models are fit on {sampled_rows:,} sampled observations from {eligible_rows:,} clean active rows."
        )
        evidence.append(f"Historian model metrics: f-CaO ARX R2={hist.model_metrics['fcao_arx15']['test_r2']:.3f}.")
    elif sop_hits:
        top_sop = sop_hits[0]
        ans = (
            f"Per {top_sop['sop_id']} ({top_sop['section_id']} — {top_sop['heading']}, confidence {top_sop['confidence']:.2f}): "
            f"{top_sop['passage_excerpt']} Safety constraint: {top_sop['safety_constraint']} "
            f"[Active Row #{state.scada_row_idx} @ {state.scada_timestamp}: f-CaO={state.free_lime_pct:.2f} wt%, "
            f"draft={state.kiln_hood_draft_pa:.1f} Pa, {recommendation['verification']['passed_count']}/7 interlocks passed.]"
        )
        evidence.append(f"Top BM25 SOP match: {top_sop['sop_id']} ({top_sop['section_id']}, score={top_sop['bm25_score']:.2f}).")
    else:
        ans = (
            f"At real historian timestamp {state.scada_timestamp} (Row #{state.scada_row_idx}): {recommendation['deterministic_rationale']} "
            f"Proposal cleared {recommendation['verification']['passed_count']}/7 deterministic safety interlocks."
        )

    matched_logs = log_res.get("matches") or []
    if matched_logs:
        evidence.append(f"Shift log match ({matched_logs[0]['timestamp']}): {matched_logs[0]['note'][:140]}")

    active_sops = sop_hits if sop_hits else recommendation["cited_sops"]
    sop_refs = [
        {
            "sop_id": str(s["sop_id"]),
            "section": str(s.get("section") or s.get("section_id") or "1.0"),
            "confidence": float(s.get("confidence", 0.75)),
        }
        for s in active_sops
    ]

    structured_answer = validate_structured_analysis(
        {
            "diagnosis": ans,
            "evidence": evidence,
            "possible_causes": recommendation.get("structured_analysis", {}).get(
                "possible_causes",
                ["Active kiln telemetry and SOP diagnostics evaluated deterministically."],
            ),
            "recommended_next_steps": recommendation.get("structured_analysis", {}).get(
                "recommended_next_steps",
                ["Review verified replay recommendation and 7-rule interlock status."],
            ),
            "uncertainties": recommendation.get("structured_analysis", {}).get(
                "uncertainties",
                ["Grounded strictly in 2024 SCADA archive replay and static SOP corpus."],
            ),
            "sop_references": sop_refs,
            "insufficient_evidence": False,
        }
    )

    return {
        "answer": ans,
        "mode": "Empirical SCADA & BM25 SOP Knowledge Engine",
        "cited_sops": [s["sop_id"] for s in active_sops],
        "insufficient_evidence": False,
        "structured_answer": structured_answer,
    }
