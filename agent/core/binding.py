import re
from typing import Any, Dict, List, Optional


class BindingResolutionError(ValueError):
    """Raised when a dynamic step parameter reference cannot be resolved."""


_INDEX_TOKEN_RE = re.compile(r"^([a-zA-Z_][a-zA-Z0-9_]*)\[(\d+)\]$")


def _extract_path(obj: Any, path_parts: List[str]) -> Any:
    """Traverse a nested dict/list structure using path segments like ['data[0]', 'email_id']."""
    cur = obj
    for part in path_parts:
        m = _INDEX_TOKEN_RE.match(part)
        if m:
            key, idx = m.group(1), int(m.group(2))
            if not isinstance(cur, dict) or key not in cur:
                raise BindingResolutionError(f"Missing key '{key}' during parameter binding.")
            seq = cur[key]
            if not isinstance(seq, list) or idx >= len(seq):
                raise BindingResolutionError(f"Index [{idx}] out of range for '{key}'.")
            cur = seq[idx]
        elif part.isdigit():
            idx = int(part)
            if not isinstance(cur, list) or idx >= len(cur):
                raise BindingResolutionError(f"List index [{idx}] out of range during parameter binding.")
            cur = cur[idx]
        else:
            if not isinstance(cur, dict) or part not in cur:
                raise BindingResolutionError(f"Missing field '{part}' during parameter binding.")
            cur = cur[part]
    return cur


def _parse_reference(expr: str) -> tuple[Optional[str], List[str]]:
    """
    Parse expressions like:
      - '$$.step_1.data[0].email_id' -> ('step_1', ['data[0]', 'email_id'])
      - '$$.step_1.email_id'         -> ('step_1', ['email_id'])
      - '{{step_1.data.event_id}}'   -> ('step_1', ['data', 'event_id'])
      - '$$.email_id'                -> (None, ['email_id'])
    """
    cleaned = expr.strip()
    if cleaned.startswith("{{") and cleaned.endswith("}}"):
        cleaned = cleaned[2:-2].strip()
    elif cleaned.startswith("$$."):
        cleaned = cleaned[3:]
    elif cleaned.startswith("$."):
        cleaned = cleaned[2:]
    elif cleaned.startswith("$"):
        cleaned = cleaned[1:]

    parts = [p for p in cleaned.split(".") if p]
    if not parts:
        raise BindingResolutionError(f"Empty binding expression '{expr}'.")

    if parts[0].startswith("step_"):
        return parts[0], parts[1:]
    return None, parts


def _resolve_from_step_record(step_record: Dict[str, Any], path_parts: List[str]) -> Any:
    """Resolve path against a step record (checking both step_record and step_record['data'])."""
    if not path_parts:
        return step_record.get("data")

    # Try resolving directly on step_record (e.g. 'data[0].email_id')
    try:
        return _extract_path(step_record, path_parts)
    except BindingResolutionError:
        pass

    # Try resolving inside step_record['data'] (e.g. 'email_id' or '0.email_id')
    data = step_record.get("data")
    if isinstance(data, list) and data and path_parts[0] not in {"0"} and not path_parts[0].isdigit():
        # Shorthand like $$.email_id when data is a non-empty list of dicts
        if isinstance(data[0], dict) and len(path_parts) == 1 and path_parts[0] in data[0]:
            return data[0][path_parts[0]]
    return _extract_path(data, path_parts)


def resolve_step_parameters(
    raw_params: Dict[str, Any],
    execution_history: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """
    Resolve dynamic step parameter references deterministically.
    Raises BindingResolutionError rather than silently picking an unrelated ID.
    """
    resolved = dict(raw_params)
    for key, val in raw_params.items():
        if not isinstance(val, str):
            continue
        is_ref = val.startswith("$$.") or val.startswith("$.") or (val.startswith("{{") and val.endswith("}}"))
        if not is_ref:
            continue

        step_id, path_parts = _parse_reference(val)

        if step_id is not None:
            # Match by explicit step_id if recorded, otherwise match step index order (step_1 -> index 0)
            matching_record = next(
                (r for r in execution_history if r.get("step_id") == step_id),
                None,
            )
            if matching_record is None and step_id.startswith("step_"):
                suffix = step_id.split("_", 1)[1]
                if suffix.isdigit():
                    idx = int(suffix) - 1
                    if 0 <= idx < len(execution_history):
                        matching_record = execution_history[idx]
            if matching_record is None:
                raise BindingResolutionError(f"Referenced step '{step_id}' has not executed yet.")
            resolved[key] = _resolve_from_step_record(matching_record, path_parts)
        else:
            found = False
            for prev in reversed(execution_history):
                try:
                    resolved[key] = _resolve_from_step_record(prev, path_parts)
                    found = True
                    break
                except BindingResolutionError:
                    continue
            if not found:
                raise BindingResolutionError(
                    f"Could not resolve parameter '{key}' from expression '{val}' across prior steps."
                )

    return resolved
