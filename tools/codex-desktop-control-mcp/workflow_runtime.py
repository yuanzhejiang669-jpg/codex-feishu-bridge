from __future__ import annotations

import math
import re
import time
from concurrent.futures import ThreadPoolExecutor, wait
from typing import Any, Callable


MAX_WORKFLOW_STEPS = 50
_EXACT_REF_RE = re.compile(r'^\$(\d+)(?:\.(.+))?$')
_INLINE_REF_RE = re.compile(r'\$(\d+)\.([A-Za-z0-9_$.\[\]-]+)')


def _path_get(value: Any, path_text: str = '') -> Any:
    if not path_text:
        return value
    cursor = value
    normalized = re.sub(r'\[(\d+)\]', r'.\1', str(path_text))
    for part in [p for p in normalized.split('.') if p]:
        if cursor is None:
            return None
        if isinstance(cursor, (list, tuple)):
            if not part.isdigit():
                return None
            idx = int(part)
            cursor = cursor[idx] if 0 <= idx < len(cursor) else None
        elif isinstance(cursor, dict):
            cursor = cursor.get(part)
        else:
            cursor = getattr(cursor, part, None)
    return cursor


def resolve_workflow_refs(value: Any, results: list[dict[str, Any]]) -> Any:
    """Resolve `$0.result.foo` / `$1.result.elements[0].ref` placeholders from prior workflow steps."""
    if isinstance(value, str):
        exact = _EXACT_REF_RE.match(value)
        if exact:
            step_idx = int(exact.group(1))
            if 0 <= step_idx < len(results):
                return _path_get(results[step_idx], exact.group(2) or '')
            return None

        def _replace(match: re.Match[str]) -> str:
            step_idx = int(match.group(1))
            if 0 <= step_idx < len(results):
                resolved = _path_get(results[step_idx], match.group(2))
                return '' if resolved is None else str(resolved)
            return ''

        return _INLINE_REF_RE.sub(_replace, value)
    if isinstance(value, list):
        return [resolve_workflow_refs(item, results) for item in value]
    if isinstance(value, dict):
        return {k: resolve_workflow_refs(v, results) for k, v in value.items()}
    return value


def compare_images(before, after, *, threshold: int = 12) -> dict[str, Any]:
    """Return compact, resolution-independent visual change metrics."""
    from PIL import ImageChops, ImageStat

    before_size = before.size
    after_size = after.size
    resized = before_size != after_size
    if resized:
        after = after.resize(before.size)
    left = before.convert('RGB')
    right = after.convert('RGB')
    diff = ImageChops.difference(left, right)
    grayscale = diff.convert('L')
    mask = grayscale.point(lambda value: 255 if value >= max(0, min(int(threshold), 255)) else 0)
    histogram = mask.histogram()
    changed_pixels = int(histogram[255])
    total_pixels = max(1, left.width * left.height)
    stat = ImageStat.Stat(diff)
    rms = math.sqrt(sum(value * value for value in stat.rms) / max(1, len(stat.rms)))
    bbox = mask.getbbox()
    return {
        'changed': changed_pixels > 0,
        'changed_pixels': changed_pixels,
        'total_pixels': total_pixels,
        'changed_ratio': changed_pixels / total_pixels,
        'rms_difference': float(rms),
        'changed_bbox': list(bbox) if bbox else None,
        'threshold': int(threshold),
        'size': [left.width, left.height],
        'before_size': list(before_size),
        'after_size': list(after_size),
        'resized_for_comparison': resized,
    }


def execute_workflow(
    steps: list[dict[str, Any]],
    dispatch: Callable[[str, dict[str, Any]], dict[str, Any]],
    *,
    continue_on_error: bool = False,
    timeout_seconds: float | None = 120.0,
    step_timeout_seconds: float | None = 30.0,
    on_step_failure: Callable[[int, str, dict[str, Any]], dict[str, Any] | None] | None = None,
) -> dict[str, Any]:
    if not isinstance(steps, list) or not steps:
        raise ValueError('steps must be a non-empty list')
    if len(steps) > MAX_WORKFLOW_STEPS:
        raise ValueError(f'workflow supports at most {MAX_WORKFLOW_STEPS} steps')

    started = time.monotonic()
    def bounded(value, default):
        return value if value and math.isfinite(value) and value > 0 else default

    deadline = started + bounded(timeout_seconds, 120.0)
    step_limit = bounded(step_timeout_seconds, 30.0)
    timed_out = False
    results: list[dict[str, Any]] = []
    for index, step in enumerate(steps):
        if not isinstance(step, dict):
            raise ValueError(f'step {index} must be an object')
        action = str(step.get('action') or '').strip()
        if not action:
            raise ValueError(f'step {index} is missing action')
        raw_arguments = step.get('arguments') or {}
        if not isinstance(raw_arguments, dict):
            raise ValueError(f'step {index} arguments must be an object')
        arguments = resolve_workflow_refs(raw_arguments, results)
        step_started = time.monotonic()
        end = min(deadline, step_started + step_limit)
        executor = ThreadPoolExecutor(max_workers=1)
        try:
            future = executor.submit(dispatch, action, arguments) if time.monotonic() < end else None
            if future is None or not wait([future], timeout=max(0, end - time.monotonic())).done:
                timed_out = True
                scope = 'workflow' if end == deadline else 'step'
                result = {'ok': False, 'code': 'TIMEOUT', 'error': f'{scope} timeout at step {index} ({action})'}
            else:
                result = future.result()
        except Exception as exc:
            result = {'ok': False, 'code': 'TOOL_ERROR', 'error': str(exc)}
        finally:
            # A context manager would wait for a blocked native call on exit.
            executor.shutdown(wait=False, cancel_futures=True)
        if not isinstance(result, dict):
            result = {
                'ok': False,
                'code': 'TOOL_ERROR',
                'error': f'action returned {type(result).__name__}, expected object',
            }
        item: dict[str, Any] = {
            'index': index,
            'action': action,
            'ok': bool(result.get('ok')),
            'elapsed_ms': int((time.monotonic() - step_started) * 1000),
            'result': result,
        }
        if not item['ok'] and callable(on_step_failure):
            try:
                evidence = on_step_failure(index, action, result)
                if evidence:
                    item['failure_evidence'] = evidence
            except Exception:
                pass
        results.append(item)
        if timed_out or (not item['ok'] and not continue_on_error):
            break

    completed = len(results) == len(steps)
    ok = completed and all(item['ok'] for item in results)
    return {
        'ok': ok,
        'completed': completed,
        'timed_out': timed_out,
        'requested_steps': len(steps),
        'executed_steps': len(results),
        'elapsed_ms': int((time.monotonic() - started) * 1000),
        'results': results,
    }
