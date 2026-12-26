"""Local delegates and simulated controls only. Do not send real input."""
import sys
import unittest
from threading import Event
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch, Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server
from workflow_runtime import execute_workflow, workflow_checkpoint, workflow_sleep
from uia_engine import SnapshotRefRegistry, matches_snapshot_control
from vision_fusion import fuse_desktop_elements


class ActionTests(unittest.TestCase):
    def test_outdated_element_and_recycled_numbers(self):
        registry = SnapshotRefRegistry(max_snapshots=2)
        a = registry.register(hwnd=2, elements=[{'ref': 'e1', 'name': 'A'}, {'ref': 'e2', 'name': 'B'}])
        b = registry.register(hwnd=2, elements=[{'ref': 'e1', 'name': 'B'}])
        self.assertIsNone(registry.resolve('e1')[0])
        self.assertIsNone(registry.resolve('e2')[0])
        self.assertEqual(registry.resolve('e1', snapshot_id=a)[0]['name'], 'A')
        self.assertEqual(registry.resolve('e1', snapshot_id=b)[0]['name'], 'B')
        self.assertFalse(matches_snapshot_control(SimpleNamespace(GetRuntimeId=lambda: [2]), {'runtime_id': [1]}))

    def test_window_focus_must_match_immediately_before_physical_action(self):
        registry = SnapshotRefRegistry()
        elem = {'ref': 'e1', 'screen_center': [13, 24], 'source': 'ocr'}
        snap = registry.register(hwnd=77, elements=[elem], owners={'e1': (77, 12)})
        def owner(hwnd=None, point=None):
            return (88, 21) if hwnd == 88 else (77, 12)
        with patch.multiple(server, IS_WINDOWS=True, _REF_REGISTRY=registry, _activate=Mock(),
                            _windows_owner=owner, _foreground_window_info=lambda: {'hwnd': 88},
                            _click_payload=Mock(side_effect=AssertionError("must not click"))):
            reply = server.codex_desktop_control_act("e1", snapshot_id=snap)
            self.assertFalse(reply['ok'])
            self.assertEqual(reply['code'], 'STALE_REFERENCE')
            server._click_payload.assert_not_called()

    def test_exact_matches_a_whole_field_and_never_clamps_an_index(self):
        prop = {'name': 'Save', 'automation_id': 'button', 'class_name': 'button'}
        self.assertTrue(server._matches_uia_payload(prop, query='Save', exact=True))
        self.assertFalse(server._matches_uia_payload(prop, query='Sav', exact=True))
        self.assertTrue(server._matches_uia_payload(prop, query='Sav'))
        with patch.multiple(server, IS_MACOS=False, IS_LINUX=False, _uia_click_control=Mock(),
                            _uia_find_controls=lambda **_: [{'control': None, 'payload': prop}]):
            for i in [-1, 1, 9]:
                reply = server.codex_desktop_control_uia_click(query='Save', index=i)
                self.assertFalse(reply['ok'])
            server._uia_click_control.assert_not_called()

    def test_hidden_requires_a_successful_observation(self):
        kwargs = dict(query='fixture', state='hidden', timeout_ms=0)
        with patch.multiple(server, IS_MACOS=False, IS_LINUX=False, _uia_root=Mock(side_effect=RuntimeError("unavailable"))):
            state = server.codex_desktop_control_wait_for_uia(**kwargs)
            self.assertFalse(state['ok'])
            self.assertEqual(state.get('observation'), 'unknown')
        with patch.multiple(server, IS_MACOS=False, IS_LINUX=False, _uia_find_controls=lambda **_: []):
            self.assertTrue(server.codex_desktop_control_wait_for_uia(**kwargs)['ok'])

    def test_unconfirmed_semantic_action_must_not_repeat_as_a_click(self):
        pattern = SimpleNamespace(Invoke=Mock(side_effect=RuntimeError("unconfirmed")))
        control = SimpleNamespace(GetInvokePattern=lambda: pattern, ControlTypeName='ButtonControl', Click=Mock())
        self.assertFalse(server._uia_click_control(control)['ok'])
        control.Click.assert_not_called()
        self.assertEqual(pattern.Invoke.call_count, 1)

    def test_late_action_is_cancelled_and_cannot_continue_to_the_next_step(self):
        moves = []
        def step(*_):
            moves.append('first')
            workflow_sleep(2)
            moves.append('second')
        reply = execute_workflow([{'action': 'a'}, {'action': 'b'}], step, continue_on_error=True, step_timeout_seconds=0.08)
        self.assertEqual(moves, ['first'])
        self.assertTrue(reply['timed_out'])
        self.assertEqual(reply['executed_steps'], 1)
        self.assertTrue(reply['results'][0]['result']['stop_confirmed'])

    def test_blocked_os_call_is_never_reported_as_a_confirmed_stop(self):
        gate, done = Event(), Event()
        calls = []
        def step(*_):
            try:
                gate.wait(2)
                workflow_checkpoint()
                calls.append("late input")
            finally:
                done.set()
        try:
            reply = execute_workflow([{'action': 'a'}], step, step_timeout_seconds=0.05)
            detail = reply['results'][0]['result']
            self.assertFalse(detail['stop_confirmed'])
            self.assertFalse(detail['retry_safe'])
        finally:
            gate.set()
        self.assertTrue(done.wait(1))
        self.assertEqual(calls, [])

    def test_caps_are_visible(self):
        stats = {}
        items = [{'rect': [20*i, 0, 20*i+15, 18], 'confidence': 0.95, 'detector': 'yolo'} for i in range(4)]
        elements, _ = fuse_desktop_elements(image_size=(120, 90), origin=[0, 0], coordinate_space='screen',
                                            yolo_detections=items, max_elements=2, stats=stats)
        self.assertEqual(len(elements), 2)
        self.assertEqual(stats, {'total_candidates': 4, 'truncated': True})


if __name__ == '__main__':
    unittest.main()
