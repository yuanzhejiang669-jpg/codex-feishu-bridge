from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.setdefault('CODEX_DESKTOP_CONTROL_OUTPUT_DIR', str(Path(tempfile.gettempdir()) / 'codex-desktop-control-t0-test'))

from som_renderer import render_som_image  # noqa: E402
from uia_engine import SnapshotRefRegistry, extract_control_semantics, perform_uia_action  # noqa: E402
from vision_fusion import DesktopSnapshotCache, fuse_desktop_elements  # noqa: E402
from workflow_runtime import execute_workflow, resolve_workflow_refs  # noqa: E402


def require(cond: bool, msg: str) -> None:
    if not cond:
        raise AssertionError(msg)


class _FakeRect:
    def __init__(self, l: float, t: float, r: float, b: float) -> None:
        self.left, self.top, self.right, self.bottom = l, t, r, b


class _FakeInvokePattern:
    def __init__(self, calls: list[str]) -> None:
        self.calls = calls

    def Invoke(self) -> None:
        self.calls.append('invoke')


class _FakeValuePattern:
    def __init__(self, initial: str = '', read_only: bool = False) -> None:
        self.Value = initial
        self.IsReadOnly = read_only

    def SetValue(self, val: str) -> None:
        self.Value = val


class _FakeTogglePattern:
    def __init__(self, state: int = 0) -> None:
        self.ToggleState = state

    def Toggle(self) -> None:
        self.ToggleState = 1 if self.ToggleState == 0 else 0


class _FakeSelectPattern:
    def __init__(self, selected: bool = False) -> None:
        self.IsSelected = selected

    def Select(self) -> None:
        self.IsSelected = True


class _FakeExpandPattern:
    def __init__(self, state: int = 0) -> None:
        self.ExpandCollapseState = state

    def Expand(self) -> None:
        self.ExpandCollapseState = 1

    def Collapse(self) -> None:
        self.ExpandCollapseState = 0


class _FakeScrollPattern:
    def __init__(self, calls: list[tuple[int, int]]) -> None:
        self.calls = calls

    def Scroll(self, h: int, v: int) -> None:
        self.calls.append((h, v))


class _FakeControl:
    def __init__(
        self,
        *,
        name: str = '',
        control_type: str = 'ButtonControl',
        automation_id: str = '',
        rect: tuple[float, float, float, float] = (10, 10, 110, 46),
        is_password: bool = False,
        invoke_pat=None,
        value_pat=None,
        toggle_pat=None,
        select_pat=None,
        expand_pat=None,
        scroll_pat=None,
    ) -> None:
        self.Name = name
        self.ControlTypeName = control_type
        self.AutomationId = automation_id
        self.ClassName = 'FakeClass'
        self.NativeWindowHandle = 12345
        self.BoundingRectangle = _FakeRect(*rect)
        self.IsEnabled = True
        self.IsOffscreen = False
        self.HasKeyboardFocus = False
        self.IsPassword = is_password
        self._invoke = invoke_pat
        self._value = value_pat
        self._toggle = toggle_pat
        self._select = select_pat
        self._expand = expand_pat
        self._scroll = scroll_pat
        self.focused = False

    def GetRuntimeId(self):
        return [42, 7]

    def SetFocus(self):
        self.focused = True

    def GetInvokePattern(self):
        return self._invoke

    def GetValuePattern(self):
        return self._value

    def GetTogglePattern(self):
        return self._toggle

    def GetSelectionItemPattern(self):
        return self._select

    def GetExpandCollapsePattern(self):
        return self._expand

    def GetScrollPattern(self):
        return self._scroll


def test_uia_semantics_and_patterns() -> None:
    calls: list[str] = []
    btn = _FakeControl(name='确定', control_type='ButtonControl', automation_id='btn_ok', invoke_pat=_FakeInvokePattern(calls))
    sem = extract_control_semantics(btn)
    require(sem['interactive'] is True and 'invoke' in sem['patterns'], f'unexpected button semantics: {sem}')
    inv = perform_uia_action(btn, 'invoke')
    require(inv['ok'] is True and inv['method'] == 'uia_invoke_pattern' and calls == ['invoke'], f'invoke failed: {inv}')

    vp = _FakeValuePattern(initial='secret123')
    pwd = _FakeControl(name='密码', control_type='EditControl', is_password=True, value_pat=vp)
    pwd_sem = extract_control_semantics(pwd)
    require(pwd_sem['value'] == '••••', f'password value must be redacted: {pwd_sem}')

    edit_vp = _FakeValuePattern(initial='old')
    edit = _FakeControl(name='文件名', control_type='EditControl', value_pat=edit_vp)
    set_res = perform_uia_action(edit, 'set_value', value='报奖材料.docx')
    require(set_res['ok'] is True and set_res['method'] == 'uia_value_pattern' and edit_vp.Value == '报奖材料.docx', f'set_value failed: {set_res}')

    cb = _FakeControl(name='记住选择', control_type='CheckBoxControl', toggle_pat=_FakeTogglePattern(0))
    tog = perform_uia_action(cb, 'click')
    require(tog['ok'] is True and tog['before'] == 'off' and tog['after'] == 'on', f'checkbox toggle failed: {tog}')

    tab = _FakeControl(name='高级设置', control_type='TabItemControl', select_pat=_FakeSelectPattern(False))
    sel = perform_uia_action(tab, 'select')
    require(sel['ok'] is True and sel['method'] == 'uia_selection_item_pattern', f'select failed: {sel}')

    combo = _FakeControl(name='字号', control_type='ComboBoxControl', expand_pat=_FakeExpandPattern(0))
    exp = perform_uia_action(combo, 'expand')
    require(exp['ok'] is True and exp['expand_state'] == 'expanded', f'expand failed: {exp}')

    scroll_calls: list[tuple[int, int]] = []
    lst = _FakeControl(name='列表', control_type='ListControl', scroll_pat=_FakeScrollPattern(scroll_calls))
    scr = perform_uia_action(lst, 'scroll', scroll_direction='down')
    require(scr['ok'] is True and scroll_calls == [(2, 3)], f'scroll failed: {scr}')

    # Control without patterns requests clean physical fallback
    plain = _FakeControl(name='自定义区', control_type='CustomControl')
    fb = perform_uia_action(plain, 'invoke')
    require(fb['ok'] is False and fb.get('fallback_needed') is True, f'expected graceful fallback: {fb}')


def test_fusion_som_and_diff_cache() -> None:
    # UIA BoundingRectangle is in virtual screen coordinates; with origin=[100, 200], local rect is [120, 60, 220, 100]
    btn = _FakeControl(name='', control_type='ButtonControl', automation_id='save_btn', rect=(220, 260, 320, 300))
    uia_items = [{'control': btn, 'payload': extract_control_semantics(btn, depth=2)}]
    ocr_details = [
        # Inside UIA button -> enriches empty UIA button name instead of duplicating
        {'text': '保存', 'bbox': [[135, 70], [205, 70], [205, 92], [135, 92]], 'confidence': 0.99},
        # Standalone clickable text
        {'text': '导出 PDF', 'bbox': [[260, 68], [340, 68], [340, 92], [260, 92]], 'confidence': 0.96},
    ]
    yolo_detections = [
        # Overlaps UIA button -> merged into UIA with visual_confidence
        {'rect': [118, 58, 222, 102], 'confidence': 0.91, 'detector': 'yolo'},
        # Distinct pure icon (no text) -> kept as icon candidate
        {'rect': [20, 60, 56, 96], 'confidence': 0.88, 'detector': 'yolo'},
    ]
    elements, live = fuse_desktop_elements(
        image_size=(800, 600),
        origin=[100.0, 200.0],
        coordinate_space='virtual_screen_physical_pixels',
        uia_items=uia_items,
        ocr_details=ocr_details,
        yolo_detections=yolo_detections,
    )
    require(len(elements) == 3, f'expected 3 fused non-duplicate elements, got {len(elements)}: {elements}')
    # Reading order: x=20 icon (e1), x=120 UIA button (e2), x=260 OCR text (e3)
    require(elements[0]['ref'] == 'e1' and elements[0]['source'] == 'yolo' and elements[0]['role'] == 'icon', f'e1 mismatch: {elements[0]}')
    require(elements[1]['ref'] == 'e2' and elements[1]['source'] == 'uia' and elements[1]['name'] == '保存' and elements[1].get('visual_confidence') == 0.91, f'e2 mismatch: {elements[1]}')
    require(elements[1]['screen_center'] == [270.0, 280.0], f'screen_center offset wrong: {elements[1]}')
    require('e2' in live and live['e2'] is btn, 'live UIA handle missing from registry map')
    require(elements[2]['ref'] == 'e3' and elements[2]['source'] == 'ocr' and elements[2]['name'] == '导出 PDF', f'e3 mismatch: {elements[2]}')

    # Ref registry resolution supports e2, @e2, and 2
    reg = SnapshotRefRegistry()
    snap_id = reg.register(hwnd=999, elements=elements, live_controls=live)
    for alias in ('e2', '@e2', '2'):
        el, ctrl, _s = reg.resolve(alias, snapshot_id=snap_id)
        require(el is not None and el['name'] == '保存' and ctrl is btn, f'failed to resolve alias {alias}')

    # SoM image rendering & scaling
    img = Image.new('RGB', (2400, 1500), 'white')
    draw = ImageDraw.Draw(img)
    draw.rectangle([120, 60, 220, 100], outline='black', width=2)
    som_img, scale = render_som_image(img, elements, max_width=1200)
    require(som_img.width == 1200 and abs(scale - 0.5) < 0.001, f'unexpected SoM scale: {som_img.size}, {scale}')

    # Incremental snapshot diff cache
    cache = DesktopSnapshotCache()
    d1 = cache.compare('hwnd:1', elements)
    require(d1['baseline'] is True and d1['changed'] is True, f'd1 unexpected: {d1}')
    d2 = cache.compare('hwnd:1', elements)
    require(d2['baseline'] is False and d2['changed'] is False and d2['unchanged_count'] == 3, f'd2 unexpected: {d2}')
    elements_next = [dict(elements[0]), {**elements[1], 'value': 'updated'}, {
        'ref': 'e4', 'source': 'uia', 'role': 'button', 'name': '取消', 'rect': [400, 60, 480, 100],
    }]
    d3 = cache.compare('hwnd:1', elements_next)
    require(d3['changed'] is True and len(d3['added']) == 1 and len(d3['modified']) == 1 and len(d3['removed']) == 1, f'd3 unexpected: {d3}')


def test_workflow_ref_chaining_and_failure_evidence() -> None:
    resolved = resolve_workflow_refs(
        {'ref': '$0.result.elements[1].ref', 'note': 'id=$0.result.snapshot_id'},
        [{'ok': True, 'result': {'snapshot_id': 'snap_9', 'elements': [{'ref': 'e1'}, {'ref': 'e2'}]}}],
    )
    require(resolved == {'ref': 'e2', 'note': 'id=snap_9'}, f'unexpected resolved refs: {resolved}')

    seen_args: list[dict] = []

    def dispatch(action: str, arguments: dict) -> dict:
        seen_args.append(arguments)
        if action == 'snap':
            return {'ok': True, 'elements': [{'ref': 'e7'}]}
        if action == 'act':
            return {'ok': True, 'used_ref': arguments.get('ref')}
        return {'ok': False, 'error': 'boom'}

    wf = execute_workflow(
        [
            {'action': 'snap'},
            {'action': 'act', 'arguments': {'ref': '$0.result.elements[0].ref'}},
            {'action': 'fail_step'},
        ],
        dispatch,
        on_step_failure=lambda idx, act, _res: {'captured_step': idx, 'captured_action': act},
    )
    require(wf['ok'] is False and wf['executed_steps'] == 3, f'workflow count wrong: {wf}')
    require(seen_args[1] == {'ref': 'e7'}, f'chained ref not passed: {seen_args}')
    require(wf['results'][2].get('failure_evidence') == {'captured_step': 2, 'captured_action': 'fail_step'}, f'missing failure evidence: {wf}')


def main() -> None:
    test_uia_semantics_and_patterns()
    test_fusion_som_and_diff_cache()
    test_workflow_ref_chaining_and_failure_evidence()
    print('OK: T0 UIA patterns, vision fusion, SoM renderer, diff cache, and workflow ref chaining passed.')


if __name__ == '__main__':
    main()
