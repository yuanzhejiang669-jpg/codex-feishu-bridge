from __future__ import annotations

import hashlib
import json
from collections import OrderedDict
from typing import Any


def rect_area(rect: list[float]) -> float:
    return max(0.0, float(rect[2]) - float(rect[0])) * max(0.0, float(rect[3]) - float(rect[1]))


def rect_intersection_area(a: list[float], b: list[float]) -> float:
    x1 = max(float(a[0]), float(b[0]))
    y1 = max(float(a[1]), float(b[1]))
    x2 = min(float(a[2]), float(b[2]))
    y2 = min(float(a[3]), float(b[3]))
    if x2 <= x1 or y2 <= y1:
        return 0.0
    return (x2 - x1) * (y2 - y1)


def rect_iou(a: list[float], b: list[float]) -> float:
    inter = rect_intersection_area(a, b)
    if inter <= 0.0:
        return 0.0
    union = rect_area(a) + rect_area(b) - inter
    return inter / union if union > 0.0 else 0.0


def rect_containment(inner: list[float], outer: list[float]) -> float:
    area = rect_area(inner)
    if area <= 0.0:
        return 0.0
    return rect_intersection_area(inner, outer) / area


def _clip_local_rect(rect: list[float], width: int, height: int) -> list[float] | None:
    x1 = max(0.0, min(float(width), float(rect[0])))
    y1 = max(0.0, min(float(height), float(rect[1])))
    x2 = max(0.0, min(float(width), float(rect[2])))
    y2 = max(0.0, min(float(height), float(rect[3])))
    if x2 - x1 < 4.0 or y2 - y1 < 4.0:
        return None
    return [round(x1, 1), round(y1, 1), round(x2, 1), round(y2, 1)]


def _to_screen(local_rect: list[float], origin: list[float], coordinate_space: str) -> dict[str, Any]:
    cx = round((local_rect[0] + local_rect[2]) / 2.0, 1)
    cy = round((local_rect[1] + local_rect[3]) / 2.0, 1)
    if coordinate_space != 'virtual_screen_physical_pixels':
        return {
            'rect': local_rect,
            'center': [cx, cy],
            'screen_rect': None,
            'screen_center': None,
        }
    ox, oy = float(origin[0]), float(origin[1])
    srect = [
        round(ox + local_rect[0], 1),
        round(oy + local_rect[1], 1),
        round(ox + local_rect[2], 1),
        round(oy + local_rect[3], 1),
    ]
    return {
        'rect': local_rect,
        'center': [cx, cy],
        'screen_rect': srect,
        'screen_center': [round(ox + cx, 1), round(oy + cy, 1)],
    }


def fuse_desktop_elements(
    *,
    image_size: tuple[int, int],
    origin: list[float],
    coordinate_space: str,
    uia_items: list[dict[str, Any]] | None = None,
    ocr_details: list[dict[str, Any]] | None = None,
    yolo_detections: list[dict[str, Any]] | None = None,
    max_elements: int = 100,
    iou_merge_threshold: float = 0.45,
    stats: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Fuse UIA controls + OCR lines + YOLO icon detections into a unified Set-of-Marks element list.

    Priority order:
      1. UIA interactive semantic controls (preserves patterns, state, automation_id, runtime_id).
      2. OCR text lines (enriches unlabeled UIA controls; remaining lines become clickable text targets).
      3. YOLO icon detections (enriches matching UIA/OCR boxes; remaining boxes become pure icon targets).

    Returns `(elements, live_controls_by_ref)`.
    """
    width, height = int(image_size[0]), int(image_size[1])
    ox, oy = float(origin[0]), float(origin[1])
    candidates: list[dict[str, Any]] = []

    # 1. Normalize UIA controls into window/image-local coordinates
    for entry in (uia_items or []):
        payload = entry.get('payload', entry)
        screen_rect = payload.get('rect')
        if not screen_rect or len(screen_rect) != 4:
            continue
        local = _clip_local_rect(
            [screen_rect[0] - ox, screen_rect[1] - oy, screen_rect[2] - ox, screen_rect[3] - oy],
            width,
            height,
        )
        if not local:
            continue
        # Drop huge full-window backdrop panes that aren't true atomic controls
        area_ratio = rect_area(local) / max(1.0, float(width * height))
        ctype = str(payload.get('control_type') or '')
        if area_ratio > 0.85 and ctype not in {'DocumentControl', 'EditControl'}:
            continue
        # Deduplicate near-identical UIA boxes (prefer deeper/more specific or named control)
        duplicate_idx = None
        for idx, existing in enumerate(candidates):
            if rect_iou(local, existing['rect']) >= 0.85 and existing['control_type'] == ctype:
                duplicate_idx = idx
                break
        item = {
            'source': 'uia',
            'role': ctype.replace('Control', '').lower() or 'control',
            'control_type': ctype,
            'name': str(payload.get('name') or '').strip(),
            'automation_id': str(payload.get('automation_id') or '').strip(),
            'class_name': str(payload.get('class_name') or '').strip(),
            'runtime_id': payload.get('runtime_id'),
            'is_enabled': bool(payload.get('is_enabled', True)),
            'has_keyboard_focus': bool(payload.get('has_keyboard_focus', False)),
            'is_password': bool(payload.get('is_password', False)),
            'value': payload.get('value'),
            'toggle_state': payload.get('toggle_state'),
            'is_selected': payload.get('is_selected'),
            'expand_state': payload.get('expand_state'),
            'patterns': list(payload.get('patterns') or []),
            '_control': entry.get('control'),
            **_to_screen(local, origin, coordinate_space),
        }
        if duplicate_idx is not None:
            prev = candidates[duplicate_idx]
            if (item['name'] and not prev['name']) or len(item['patterns']) > len(prev['patterns']):
                candidates[duplicate_idx] = item
        else:
            candidates.append(item)

    # 2. Fuse OCR text boxes: enrich existing UIA elements or add standalone OCR text targets
    ocr_standalone: list[dict[str, Any]] = []
    for detail in (ocr_details or []):
        text = str(detail.get('text') or '').strip()
        if not text:
            continue
        raw_rect = detail.get('rect')
        if not raw_rect and detail.get('bbox'):
            pts = detail['bbox']
            xs = [float(p[0]) for p in pts]
            ys = [float(p[1]) for p in pts]
            raw_rect = [min(xs), min(ys), max(xs), max(ys)]
        if not raw_rect or len(raw_rect) != 4:
            continue
        local = _clip_local_rect(raw_rect, width, height)
        if not local:
            continue

        matched_uia = None
        best_overlap = 0.0
        for cand in candidates:
            contain = rect_containment(local, cand['rect'])
            iou = rect_iou(local, cand['rect'])
            score = max(contain, iou)
            if score >= 0.55 and score > best_overlap:
                best_overlap = score
                matched_uia = cand
        if matched_uia is not None:
            if not matched_uia['name']:
                matched_uia['name'] = text
            elif text.lower() not in matched_uia['name'].lower() and len(matched_uia['name']) < 80:
                matched_uia['ocr_text'] = text
            continue

        ocr_standalone.append({
            'source': 'ocr',
            'role': 'text',
            'control_type': 'OcrText',
            'name': text,
            'confidence': round(float(detail.get('confidence', 1.0)), 3),
            'is_enabled': True,
            'patterns': [],
            '_control': None,
            **_to_screen(local, origin, coordinate_space),
        })

    # 3. Fuse YOLO icon detections: enrich matching UIA/OCR boxes or add pure icon targets
    yolo_standalone: list[dict[str, Any]] = []
    for det in (yolo_detections or []):
        raw_rect = det.get('rect')
        if not raw_rect or len(raw_rect) != 4:
            continue
        local = _clip_local_rect(raw_rect, width, height)
        if not local:
            continue
        area_ratio = rect_area(local) / max(1.0, float(width * height))
        if area_ratio > 0.5:
            continue
        conf = round(float(det.get('confidence', 0.0)), 3)

        # Skip if already represented by a UIA interactive control
        covered_by_uia = False
        for cand in candidates:
            if rect_iou(local, cand['rect']) >= iou_merge_threshold or rect_containment(local, cand['rect']) >= 0.78:
                cand['visual_confidence'] = max(float(cand.get('visual_confidence', 0.0)), conf)
                covered_by_uia = True
                break
        if covered_by_uia:
            continue

        # Check if a standalone OCR text lives inside this YOLO box -> merge them into one rich icon/button
        attached_label = ''
        for ocr_item in ocr_standalone:
            if rect_containment(ocr_item['rect'], local) >= 0.6 or rect_iou(ocr_item['rect'], local) >= 0.5:
                attached_label = ocr_item['name']
                ocr_item['_merged_into_yolo'] = True
                break

        yolo_standalone.append({
            'source': det.get('detector') or 'yolo',
            'role': 'icon_button' if attached_label else 'icon',
            'control_type': 'VisualIcon',
            'name': attached_label,
            'confidence': conf,
            'is_enabled': True,
            'patterns': [],
            '_control': None,
            **_to_screen(local, origin, coordinate_space),
        })

    merged = candidates + [o for o in ocr_standalone if not o.get('_merged_into_yolo')] + yolo_standalone

    # Sort deterministically in natural reading order (row bands of 16px, then left-to-right)
    merged.sort(key=lambda item: (int(item['rect'][1] // 16), item['rect'][0], 0 if item['source'] == 'uia' else 1))

    cap = max(1, int(max_elements))
    selected = merged[:cap]
    if stats is not None:
        stats.update(total_candidates=len(merged), truncated=len(selected) < len(merged))

    final_elements: list[dict[str, Any]] = []
    live_controls: dict[str, Any] = {}
    for index, item in enumerate(selected, start=1):
        ref = f'e{index}'
        ctrl = item.pop('_control', None)
        item.pop('_merged_into_yolo', None)
        if ctrl is not None:
            live_controls[ref] = ctrl
        compact: dict[str, Any] = {
            'ref': ref,
            'source': item['source'],
            'role': item['role'],
            'name': item['name'],
            'rect': item['rect'],
            'center': item['center'],
            'screen_rect': item['screen_rect'],
            'screen_center': item['screen_center'],
        }
        # Only include optional semantic metadata when present to keep token footprint minimal
        for key in (
            'control_type',
            'automation_id',
            'runtime_id',
            'is_enabled',
            'has_keyboard_focus',
            'is_password',
            'value',
            'toggle_state',
            'is_selected',
            'expand_state',
            'patterns',
            'ocr_text',
            'confidence',
            'visual_confidence',
        ):
            val = item.get(key)
            if val is None or val == '' or val == [] or val is False:
                if key == 'is_enabled' and val is False:
                    compact[key] = False
                continue
            if key == 'is_enabled' and val is True:
                continue
            compact[key] = val
        final_elements.append(compact)

    return final_elements, live_controls


def _element_signature(el: dict[str, Any]) -> str:
    rect = el.get('rect') or [0, 0, 0, 0]
    qrect = [int(round(v / 8.0)) for v in rect]
    return f"{el.get('source','')}|{el.get('role','')}|{el.get('automation_id','')}|{el.get('name','')}|{qrect}"


def _element_state_hash(el: dict[str, Any]) -> str:
    state = {
        'name': el.get('name', ''),
        'value': el.get('value'),
        'toggle_state': el.get('toggle_state'),
        'is_selected': el.get('is_selected'),
        'expand_state': el.get('expand_state'),
        'is_enabled': el.get('is_enabled', True),
        'has_keyboard_focus': el.get('has_keyboard_focus', False),
    }
    return hashlib.sha256(json.dumps(state, sort_keys=True, ensure_ascii=False).encode('utf-8')).hexdigest()[:16]


class DesktopSnapshotCache:
    """Tracks per-window/target element snapshots and produces compact incremental diffs."""

    def __init__(self, max_entries: int = 40) -> None:
        self._max_entries = max(1, int(max_entries))
        self._entries: OrderedDict[str, dict[str, Any]] = OrderedDict()

    def clear(self, key: str | None = None) -> None:
        if key is None:
            self._entries.clear()
        else:
            self._entries.pop(str(key), None)

    def compare(self, key: str, elements: list[dict[str, Any]]) -> dict[str, Any]:
        cache_key = str(key)
        current_map = {_element_signature(el): (el, _element_state_hash(el)) for el in elements}
        digest = hashlib.sha256(
            json.dumps(sorted((k, v[1]) for k, v in current_map.items()), ensure_ascii=False).encode('utf-8')
        ).hexdigest()[:20]

        previous = self._entries.get(cache_key)
        if cache_key in self._entries:
            self._entries.move_to_end(cache_key)
        self._entries[cache_key] = {'hash': digest, 'map': current_map}
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)

        if previous is None:
            return {'baseline': True, 'changed': True, 'hash': digest}
        if previous['hash'] == digest:
            return {
                'baseline': False,
                'changed': False,
                'hash': digest,
                'previous_hash': previous['hash'],
                'added': [],
                'removed': [],
                'modified': [],
                'unchanged_count': len(current_map),
            }

        prev_map = previous['map']
        added: list[dict[str, Any]] = []
        modified: list[dict[str, Any]] = []
        removed: list[dict[str, Any]] = []
        unchanged = 0

        for sig, (el, shash) in current_map.items():
            if sig not in prev_map:
                added.append(el)
            elif prev_map[sig][1] != shash:
                modified.append({'before': prev_map[sig][0], 'after': el})
            else:
                unchanged += 1
        for sig, (el, _shash) in prev_map.items():
            if sig not in current_map:
                removed.append({'ref': el.get('ref'), 'role': el.get('role'), 'name': el.get('name', '')})

        return {
            'baseline': False,
            'changed': True,
            'hash': digest,
            'previous_hash': previous['hash'],
            'added': added,
            'removed': removed,
            'modified': modified,
            'unchanged_count': unchanged,
        }
