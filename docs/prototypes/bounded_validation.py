"""Shared bounded and strict JSON primitives for isolated Recursive Earth prototypes.

These limits are conservative test defaults, not production capacity settings.
"""
from __future__ import annotations

import json
import math

DEFAULT_MAX_BYTES = 16 * 1024 * 1024
DEFAULT_MAX_DEPTH = 32
DEFAULT_MAX_ITEMS = 100_000


class BoundedJsonError(ValueError):
    pass


def _reject_constant(value):
    raise BoundedJsonError(f"Non-finite JSON number is forbidden: {value}")


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise BoundedJsonError("Duplicate JSON object key")
        result[key] = value
    return result


def _check_depth(raw: str, max_depth: int) -> None:
    depth = 0
    in_string = False
    escaped = False
    for char in raw:
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char in "[{":
            depth += 1
            if depth > max_depth:
                raise BoundedJsonError("JSON nesting limit exceeded")
        elif char in "]}":
            depth -= 1
            if depth < 0:
                raise BoundedJsonError("Malformed JSON structure")
    if in_string or depth != 0:
        raise BoundedJsonError("Malformed JSON structure")


def _validate_tree(value, max_items: int) -> None:
    pending = [value]
    seen = 0
    while pending:
        current = pending.pop()
        seen += 1
        if seen > max_items:
            raise BoundedJsonError("JSON item-count limit exceeded")
        if isinstance(current, float) and not math.isfinite(current):
            raise BoundedJsonError("Non-finite number is forbidden")
        if isinstance(current, dict):
            pending.extend(current.keys())
            pending.extend(current.values())
        elif isinstance(current, (list, tuple)):
            pending.extend(current)
        elif isinstance(current, str):
            try:
                current.encode("utf-8")
            except UnicodeEncodeError as exc:
                raise BoundedJsonError("Invalid Unicode string") from exc


def bounded_json_loads(raw: str, *, max_bytes: int = DEFAULT_MAX_BYTES,
                       max_depth: int = DEFAULT_MAX_DEPTH,
                       max_items: int = DEFAULT_MAX_ITEMS):
    if not isinstance(raw, str):
        raise BoundedJsonError("JSON input must be text")
    try:
        size = len(raw.encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise BoundedJsonError("JSON input is not valid UTF-8 text") from exc
    if size > max_bytes:
        raise BoundedJsonError("JSON input byte limit exceeded")
    _check_depth(raw, max_depth)
    try:
        value = json.loads(raw, parse_constant=_reject_constant,
                           object_pairs_hook=_unique_object)
    except (json.JSONDecodeError, RecursionError) as exc:
        raise BoundedJsonError("Malformed or excessively nested JSON") from exc
    _validate_tree(value, max_items)
    return value


def bounded_json_dumps(value, *, max_bytes: int = DEFAULT_MAX_BYTES) -> str:
    encoder = json.JSONEncoder(sort_keys=True, separators=(",", ":"),
                               ensure_ascii=True, allow_nan=False)
    parts = []
    size = 0
    try:
        for part in encoder.iterencode(value):
            size += len(part.encode("utf-8"))
            if size > max_bytes:
                raise BoundedJsonError("JSON output byte limit exceeded")
            parts.append(part)
    except (TypeError, ValueError, OverflowError) as exc:
        if isinstance(exc, BoundedJsonError):
            raise
        raise BoundedJsonError("Value cannot be encoded as strict JSON") from exc
    return "".join(parts)


def require_int(value, *, minimum: int | None = None, maximum: int | None = None,
                field: str = "integer") -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise BoundedJsonError(f"{field} must be an integer")
    if minimum is not None and value < minimum:
        raise BoundedJsonError(f"{field} is below its minimum")
    if maximum is not None and value > maximum:
        raise BoundedJsonError(f"{field} exceeds its maximum")
    return value
