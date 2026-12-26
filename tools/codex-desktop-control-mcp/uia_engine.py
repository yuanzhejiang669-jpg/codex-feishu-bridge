from __future__ import annotations

import threading
from workflow_runtime import workflow_checkpoint
import time
from collections import OrderedDict
from typing import Any

INTERACTIVE_CONTROL_TYPES = frozenset({
    'ButtonControl',
    'CheckBoxControl',
    'ComboBoxControl',
    'DataItemControl',
    'DocumentControl',
    'EditControl',
    'HyperlinkControl',
    'ListItemControl',
    'MenuItemControl',
    'RadioButtonControl',
    'ScrollBarControl',
    'SliderControl',
    'SpinnerControl',
    'SplitButtonControl',
    'TabItemControl',
    'ThumbControl',
    'TreeItemControl',
})

TEXT_CONTROL_TYPES = frozenset({
    'TextControl',
    'TitleBarControl',
    'HeaderItemControl',
    'StatusBarControl',
})

CONTAINER_CONTROL_TYPES = frozenset({
    'WindowControl',
    'PaneControl',
    'GroupControl',
    'CustomControl',
    'ToolBarControl',
    'MenuBarControl',
    'MenuControl',
    'TabControl',
    'ListControl',
    'TreeControl',
    'TableControl',
    'DataGridControl',
    'HeaderControl',
    'DocumentControl',
    'ScrollBarControl',
})

_TOGGLE_STATE_NAMES = {
    0: 'off',
    1: 'on',
    2: 'indeterminate',
}

_EXPAND_STATE_NAMES = {
    0: 'collapsed',
    1: 'expanded',
    2: 'partially_expanded',
    3: 'leaf',
}


def safe_uia_attr(control: Any, attr: str, default: Any = None) -> Any:
    try:
        return getattr(control, attr)
    except Exception:
        return default


def parse_uia_rect(rect: Any) -> list[float] | None:
    if not rect:
        return None
    try:
        vals = [float(rect.left), float(rect.top), float(rect.right), float(rect.bottom)]
    except Exception:
        try:
            seq = list(rect)
            if len(seq) < 4:
                return None
            vals = [float(seq[0]), float(seq[1]), float(seq[2]), float(seq[3])]
        except Exception:
            return None
    if vals[2] <= vals[0] or vals[3] <= vals[1]:
        return None
    return vals


def _runtime_id_of(control: Any) -> list[int] | None:
    try:
        rid = control.GetRuntimeId()
        if rid:
            return [int(x) for x in rid]
    except Exception:
        pass
    return None


def _try_pattern(control: Any, getter_name: str) -> Any | None:
    getter = getattr(control, getter_name, None)
    if not callable(getter):
        return None
    try:
        return getter()
    except Exception:
        return None


def extract_control_semantics(control: Any, depth: int = 0, *, include_patterns: bool = True) -> dict[str, Any]:
    rect = parse_uia_rect(safe_uia_attr(control, 'BoundingRectangle'))
    center = [(rect[0] + rect[2]) / 2.0, (rect[1] + rect[3]) / 2.0] if rect else None
    control_type = str(safe_uia_attr(control, 'ControlTypeName', '') or '')
    name = str(safe_uia_attr(control, 'Name', '') or '')
    automation_id = str(safe_uia_attr(control, 'AutomationId', '') or '')
    class_name = str(safe_uia_attr(control, 'ClassName', '') or '')
    native_hwnd = int(safe_uia_attr(control, 'NativeWindowHandle', 0) or 0)
    is_enabled = bool(safe_uia_attr(control, 'IsEnabled', True))
    is_offscreen = bool(safe_uia_attr(control, 'IsOffscreen', False))
    has_focus = bool(safe_uia_attr(control, 'HasKeyboardFocus', False))
    is_password = bool(safe_uia_attr(control, 'IsPassword', False))
    runtime_id = _runtime_id_of(control)

    patterns: list[str] = []
    value: str | None = None
    toggle_state: str | None = None
    is_selected: bool | None = None
    expand_state: str | None = None

    if include_patterns:
        if control_type in INTERACTIVE_CONTROL_TYPES or control_type in {'CustomControl', 'PaneControl', 'GroupControl'}:
            if _try_pattern(control, 'GetInvokePattern') is not None:
                patterns.append('invoke')
            vp = _try_pattern(control, 'GetValuePattern')
            if vp is not None:
                patterns.append('value')
                try:
                    raw_val = vp.Value
                    if raw_val is not None:
                        value = '••••' if is_password else str(raw_val)[:300]
                except Exception:
                    pass
            tp = _try_pattern(control, 'GetTogglePattern')
            if tp is not None:
                patterns.append('toggle')
                try:
                    toggle_state = _TOGGLE_STATE_NAMES.get(int(tp.ToggleState))
                except Exception:
                    pass
            sp = _try_pattern(control, 'GetSelectionItemPattern')
            if sp is not None:
                patterns.append('select')
                try:
                    is_selected = bool(sp.IsSelected)
                except Exception:
                    pass
            ep = _try_pattern(control, 'GetExpandCollapsePattern')
            if ep is not None:
                patterns.append('expand_collapse')
                try:
                    expand_state = _EXPAND_STATE_NAMES.get(int(ep.ExpandCollapseState))
                except Exception:
                    pass
            if _try_pattern(control, 'GetScrollPattern') is not None:
                patterns.append('scroll')

    has_area = bool(rect and (rect[2] - rect[0]) >= 4.0 and (rect[3] - rect[1]) >= 4.0)
    is_interactive = has_area and not is_offscreen and (
        control_type in INTERACTIVE_CONTROL_TYPES
        or any(p in patterns for p in ('invoke', 'value', 'toggle', 'select', 'expand_collapse'))
    )

    return {
        'depth': int(depth),
        'name': name,
        'automation_id': automation_id,
        'class_name': class_name,
        'control_type': control_type,
        'native_window_handle': native_hwnd,
        'runtime_id': runtime_id,
        'rect': rect,
        'center': center,
        'is_enabled': is_enabled,
        'is_offscreen': is_offscreen,
        'has_keyboard_focus': has_focus,
        'is_password': is_password,
        'value': value,
        'toggle_state': toggle_state,
        'is_selected': is_selected,
        'expand_state': expand_state,
        'patterns': patterns,
        'interactive': is_interactive,
        'coordinate_system': 'virtual_screen_physical_pixels' if center else None,
    }


def _rect_intersects(a: list[float], b: list[float]) -> bool:
    return not (a[2] <= b[0] or a[0] >= b[2] or a[3] <= b[1] or a[1] >= b[3])


def collect_pruned_controls(
    root_control: Any,
    *,
    window_rect: list[float] | None = None,
    max_depth: int = 12,
    max_controls: int = 120,
    max_visited: int = 1200,
    timeout_ms: int = 2500,
    include_text: bool = False,
) -> dict[str, Any]:
    """Traverse a Windows UIA tree with aggressive container pruning and time/visit caps.

    Returns compact interactive controls (plus optional labeled text nodes) suitable for
    fusion with OCR + YOLO into a Set-of-Marks desktop snapshot.
    """
    started = time.monotonic()
    deadline = started + max(0.1, float(timeout_ms) / 1000.0)
    max_depth = max(1, min(int(max_depth), 20))
    max_controls = max(1, min(int(max_controls), 400))
    max_visited = max(50, min(int(max_visited), 5000))

    collected: list[dict[str, Any]] = []
    visited = 0
    truncated_reason: str | None = None

    # BFS keeps top-level and shallower controls prioritized if budget expires.
    queue: list[tuple[Any, int]] = [(root_control, 0)]
    q_index = 0
    while q_index < len(queue):
        if visited >= max_visited:
            truncated_reason = 'max_visited'
            break
        if len(collected) >= max_controls:
            truncated_reason = 'max_controls'
            break
        if time.monotonic() >= deadline:
            truncated_reason = 'timeout'
            break

        control, depth = queue[q_index]
        q_index += 1
        visited += 1

        # Quick skip of root itself from collected list, always descend into root.
        if depth > 0:
            control_type = str(safe_uia_attr(control, 'ControlTypeName', '') or '')
            rect = parse_uia_rect(safe_uia_attr(control, 'BoundingRectangle'))
            is_offscreen = bool(safe_uia_attr(control, 'IsOffscreen', False))

            # Prune completely invisible non-container leaf nodes early to avoid expensive pattern calls.
            is_container = control_type in CONTAINER_CONTROL_TYPES
            in_window = True
            if rect and window_rect and not _rect_intersects(rect, window_rect):
                in_window = False

            if rect and not is_offscreen and in_window:
                w = rect[2] - rect[0]
                h = rect[3] - rect[1]
                if w >= 4.0 and h >= 4.0:
                    should_inspect = (
                        control_type in INTERACTIVE_CONTROL_TYPES
                        or (include_text and control_type in TEXT_CONTROL_TYPES)
                        or (not is_container and bool(safe_uia_attr(control, 'Name', '')))
                    )
                    if should_inspect:
                        payload = extract_control_semantics(control, depth=depth, include_patterns=True)
                        if payload['interactive'] or (include_text and control_type in TEXT_CONTROL_TYPES and payload['name'].strip()):
                            collected.append({'control': control, 'payload': payload})
            elif not is_container:
                # Non-container with no valid rect or offscreen: don't descend further.
                continue

        if depth < max_depth:
            try:
                children = control.GetChildren()
            except Exception:
                children = []
            for child in children:
                queue.append((child, depth + 1))

    return {
        'items': collected,
        'visited': visited,
        'elapsed_ms': int((time.monotonic() - started) * 1000),
        'truncated': truncated_reason is not None,
        'truncated_reason': truncated_reason,
    }


def perform_uia_action(
    control: Any,
    action: str,
    *,
    value: str | None = None,
    scroll_direction: str = 'down',
    prefer_semantic: bool = True,
) -> dict[str, Any]:
    """Execute a semantic UIA pattern action on a live control without moving the physical mouse.

    When a control does not expose the requested UIA pattern, returns
    `{'ok': False, 'fallback_needed': True, ...}` so the caller can cleanly fall back to
    physical SendInput coordinates.
    """
    act = str(action or 'invoke').strip().lower()
    payload = extract_control_semantics(control, depth=0, include_patterns=False)

    if act == 'focus':
        try:
            workflow_checkpoint()
            control.SetFocus()
            return {'ok': True, 'method': 'uia_set_focus', 'control': payload}
        except Exception as exc:
            return {'ok': False, 'fallback_needed': False, 'code': 'ACTION_UNCONFIRMED', 'reason': f'SetFocus failed: {exc}', 'control': payload}

    if act in {'invoke', 'click'}:
        if not prefer_semantic:
            return {'ok': False, 'fallback_needed': True, 'reason': 'semantic_disabled', 'control': payload}
        ctype = payload.get('control_type') or ''
        # 1. Explicit Toggle controls (CheckBox) prefer TogglePattern
        if ctype == 'CheckBoxControl':
            tp = _try_pattern(control, 'GetTogglePattern')
            if tp is not None:
                try:
                    before = _TOGGLE_STATE_NAMES.get(int(tp.ToggleState))
                    workflow_checkpoint()
                    tp.Toggle()
                    after = _TOGGLE_STATE_NAMES.get(int(tp.ToggleState))
                    return {'ok': True, 'method': 'uia_toggle_pattern', 'before': before, 'after': after, 'control': payload}
                except Exception as exc:
                    return {'ok': False, 'fallback_needed': False, 'code': 'ACTION_UNCONFIRMED', 'reason': f'TogglePattern failed: {exc}', 'control': payload}
        # 2. InvokePattern (Buttons, Hyperlinks, MenuItems)
        ip = _try_pattern(control, 'GetInvokePattern')
        if ip is not None:
            try:
                workflow_checkpoint()
                ip.Invoke()
                return {'ok': True, 'method': 'uia_invoke_pattern', 'control': payload}
            except Exception as exc:
                return {'ok': False, 'fallback_needed': False, 'code': 'ACTION_UNCONFIRMED', 'reason': f'InvokePattern failed: {exc}', 'control': payload}
        # 3. SelectionItemPattern (TabItem, RadioButton, ListItem)
        sp = _try_pattern(control, 'GetSelectionItemPattern')
        if sp is not None:
            try:
                workflow_checkpoint()
                sp.Select()
                return {'ok': True, 'method': 'uia_selection_item_pattern', 'control': payload}
            except Exception as exc:
                return {'ok': False, 'fallback_needed': False, 'code': 'ACTION_UNCONFIRMED', 'reason': f'SelectionItemPattern failed: {exc}', 'control': payload}
        # 4. TogglePattern fallback for toggle buttons
        tp = _try_pattern(control, 'GetTogglePattern')
        if tp is not None:
            try:
                workflow_checkpoint()
                tp.Toggle()
                return {'ok': True, 'method': 'uia_toggle_pattern', 'control': payload}
            except Exception as exc:
                return {'ok': False, 'fallback_needed': False, 'code': 'ACTION_UNCONFIRMED', 'reason': f'TogglePattern failed: {exc}', 'control': payload}
        # 5. ExpandCollapsePattern for ComboBox / TreeItem
        ep = _try_pattern(control, 'GetExpandCollapsePattern')
        if ep is not None:
            try:
                state = int(ep.ExpandCollapseState)
                if state == 0:
                    workflow_checkpoint()
                    ep.Expand()
                    return {'ok': True, 'method': 'uia_expand_pattern', 'control': payload}
                workflow_checkpoint()
                ep.Collapse()
                return {'ok': True, 'method': 'uia_collapse_pattern', 'control': payload}
            except Exception as exc:
                return {'ok': False, 'fallback_needed': False, 'code': 'ACTION_UNCONFIRMED', 'reason': f'ExpandCollapsePattern failed: {exc}', 'control': payload}
        return {'ok': False, 'fallback_needed': True, 'reason': 'no_silent_invoke_pattern', 'control': payload}

    if act == 'set_value':
        if value is None:
            return {'ok': False, 'fallback_needed': False, 'code': 'VALIDATION_ERROR', 'reason': 'set_value requires value'}
        if prefer_semantic:
            vp = _try_pattern(control, 'GetValuePattern')
            if vp is not None:
                try:
                    is_ro = bool(getattr(vp, 'IsReadOnly', False))
                except Exception:
                    is_ro = False
                if is_ro:
                    return {"ok": False, "fallback_needed": False, "reason": "read-only control", "code": "VALIDATION_ERROR"}
                else:
                    try:
                        try:
                            workflow_checkpoint()
                            control.SetFocus()
                        except Exception:
                            pass
                        workflow_checkpoint()
                        vp.SetValue(str(value))
                        return {'ok': True, 'method': 'uia_value_pattern', 'length': len(str(value)), 'control': payload}
                    except Exception as exc:
                        return {'ok': False, 'fallback_needed': False, 'code': 'ACTION_UNCONFIRMED', 'reason': f'ValuePattern.SetValue failed: {exc}', 'control': payload}
        return {'ok': False, 'fallback_needed': True, 'reason': 'value_pattern_unavailable', 'control': payload}

    if act == 'toggle':
        tp = _try_pattern(control, 'GetTogglePattern')
        if tp is not None:
            try:
                before = _TOGGLE_STATE_NAMES.get(int(tp.ToggleState))
                workflow_checkpoint()
                tp.Toggle()
                after = _TOGGLE_STATE_NAMES.get(int(tp.ToggleState))
                return {'ok': True, 'method': 'uia_toggle_pattern', 'before': before, 'after': after, 'control': payload}
            except Exception as exc:
                return {'ok': False, 'fallback_needed': False, 'code': 'ACTION_UNCONFIRMED', 'reason': f'TogglePattern failed: {exc}', 'control': payload}
        return {'ok': False, 'fallback_needed': True, 'reason': 'toggle_pattern_unavailable', 'control': payload}

    if act == 'select':
        sp = _try_pattern(control, 'GetSelectionItemPattern')
        if sp is not None:
            try:
                workflow_checkpoint()
                sp.Select()
                return {'ok': True, 'method': 'uia_selection_item_pattern', 'control': payload}
            except Exception as exc:
                return {'ok': False, 'fallback_needed': False, 'code': 'ACTION_UNCONFIRMED', 'reason': f'SelectionItemPattern failed: {exc}', 'control': payload}
        return {'ok': False, 'fallback_needed': True, 'reason': 'selection_item_pattern_unavailable', 'control': payload}

    if act in {'expand', 'collapse'}:
        ep = _try_pattern(control, 'GetExpandCollapsePattern')
        if ep is not None:
            try:
                if act == 'expand':
                    workflow_checkpoint()
                    ep.Expand()
                else:
                    workflow_checkpoint()
                    ep.Collapse()
                after = _EXPAND_STATE_NAMES.get(int(ep.ExpandCollapseState))
                return {'ok': True, 'method': f'uia_{act}_pattern', 'expand_state': after, 'control': payload}
            except Exception as exc:
                return {'ok': False, 'fallback_needed': False, 'code': 'ACTION_UNCONFIRMED', 'reason': f'ExpandCollapsePattern failed: {exc}', 'control': payload}
        return {'ok': False, 'fallback_needed': True, 'reason': 'expand_collapse_pattern_unavailable', 'control': payload}

    if act == 'scroll':
        scr = _try_pattern(control, 'GetScrollPattern')
        if scr is not None:
            direction = str(scroll_direction or 'down').strip().lower()
            # UIA ScrollAmount: 0=LargeDecrement, 1=SmallDecrement, 2=NoAmount, 3=LargeIncrement, 4=SmallIncrement
            h_amt, v_amt = 2, 2
            if direction == 'up':
                v_amt = 0
            elif direction == 'down':
                v_amt = 3
            elif direction == 'left':
                h_amt = 0
            elif direction == 'right':
                h_amt = 3
            try:
                workflow_checkpoint()
                scr.Scroll(h_amt, v_amt)
                return {'ok': True, 'method': 'uia_scroll_pattern', 'direction': direction, 'control': payload}
            except Exception as exc:
                return {'ok': False, 'fallback_needed': False, 'code': 'ACTION_UNCONFIRMED', 'reason': f'ScrollPattern failed: {exc}', 'control': payload}
        return {'ok': False, 'fallback_needed': True, 'reason': 'scroll_pattern_unavailable', 'control': payload}

    return {'ok': False, 'fallback_needed': True, 'reason': f'requires_physical_input:{act}', 'control': payload}


def matches_snapshot_control(control: Any, element: dict[str, Any]) -> bool:
    if control is None:
        return False
    rid = element.get('runtime_id')
    if rid and _runtime_id_of(control) != rid:
        return False
    for prop, attr in (('control_type', 'ControlTypeName'), ('automation_id', 'AutomationId')):
        if element.get(prop) and safe_uia_attr(control, attr, '') != element[prop]:
            return False
    if rid:
        return True
    bounds = parse_uia_rect(safe_uia_attr(control, 'BoundingRectangle'))
    expected = element.get('screen_rect') or element.get('rect')
    return bool(bounds and expected and list(bounds) == list(expected) and (
        element.get('automation_id') or (element.get('name') and safe_uia_attr(control, 'Name', '') == element['name'])
    ))


def relink_control_by_locator(
    root_control: Any,
    locator: dict[str, Any],
    *,
    max_depth: int = 12,
    max_visited: int = 1200,
    timeout_ms: int = 1500,
) -> Any | None:
    # Do not route an input to a neighbouring control when the original disappeared.
    target_rid = locator.get('runtime_id')
    deadline = time.monotonic() + max(0.1, float(timeout_ms) / 1000.0)
    queue: list[tuple[Any, int]] = [(root_control, 0)]
    q_index = 0
    visited = 0
    best_match = None
    ambiguous = False

    while q_index < len(queue) and visited < max_visited and time.monotonic() < deadline:
        control, depth = queue[q_index]
        q_index += 1
        visited += 1

        if depth > 0:
            if matches_snapshot_control(control, locator):
                if target_rid:
                    return control
                if best_match is not None:
                    ambiguous = True
                best_match = control
        if depth < max_depth:
            try:
                children = control.GetChildren()
            except Exception:
                children = []
            for child in children:
                queue.append((child, depth + 1))

    return None if ambiguous or q_index < len(queue) else best_match


class SnapshotRefRegistry:
    """Thread-safe LRU registry storing snapshot element references (`e1..eN`) for `desktop_act`."""

    def __init__(self, max_snapshots: int = 12) -> None:
        self._lock = threading.Lock()
        self._max_snapshots = max(1, int(max_snapshots))
        self._snapshots: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._counter = 0
        self._reused: set[str] = set()

    def register(
        self,
        *,
        hwnd: int | None,
        elements: list[dict[str, Any]],
        live_controls: dict[str, Any] | None = None,
        owners: dict[str, tuple[int, int]] | None = None,
        static: bool = False,
    ) -> str:
        with self._lock:
            self._counter += 1
            snapshot_id = f'snap_{self._counter}_{time.time_ns() % 1_000_000}'
            by_ref = {str(el['ref']): el for el in elements if el.get('ref')}
            if self._snapshots:
                prev = next(reversed(self._snapshots.values()))
                for ref, old in prev['by_ref'].items():
                    if (hwnd != prev['hwnd'] or prev['owners'].get(ref) != (owners or {}).get(ref)
                            or old != by_ref.get(ref) or static != prev['static']):
                        self._reused.add(ref)
            self._snapshots[snapshot_id] = {
                'owners': dict(owners or {}),
                'static': static,
                'snapshot_id': snapshot_id,
                'hwnd': hwnd,
                'created_at': time.time(),
                'by_ref': by_ref,
                'live_controls': dict(live_controls or {}),
            }
            while len(self._snapshots) > self._max_snapshots:
                self._snapshots.popitem(last=False)
            return snapshot_id

    def resolve(self, ref: str, *, snapshot_id: str | None = None) -> tuple[dict[str, Any] | None, Any | None, dict[str, Any] | None]:
        normalized = str(ref or '').strip().lstrip('@')
        if normalized.isdigit():
            normalized = f'e{normalized}'
        with self._lock:
            if snapshot_id:
                snap = self._snapshots.get(snapshot_id)
                if not snap:
                    return None, None, None
                entry = snap['by_ref'].get(normalized)
                if not entry:
                    return None, None, snap
                return entry, snap['live_controls'].get(normalized), snap
            if not self._snapshots or normalized in self._reused:
                return None, None, None
            snap = next(reversed(self._snapshots.values()))
            entry = snap['by_ref'].get(normalized)
            return entry, snap['live_controls'].get(normalized) if entry else None, snap
