from __future__ import annotations

import sys
from threading import Event
from unittest.mock import MagicMock, patch
from pathlib import Path

from PIL import Image, ImageDraw


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from workflow_runtime import compare_images, execute_workflow  # noqa: E402


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> None:
    import server

    gui, ui, dll = MagicMock(), MagicMock(), MagicMock()
    gui.GetWindowRect.return_value = (100, 200, 180, 270)
    bitmap = ui.CreateBitmap.return_value
    bitmap.GetInfo.return_value = {'bmWidth': 80, 'bmHeight': 70}
    bitmap.GetBitmapBits.return_value = bytes([0, 0, 255, 0]) * (80 * 70)
    with patch.multiple(server, IS_MACOS=False, IS_LINUX=False,
                        _import_win32=lambda: (None, None, gui, ui, None, dll),
                        _client_rect_on_screen=lambda _: (105, 232, 175, 265),
                        _is_probably_blank_image=lambda _: False), patch.object(Image.Image, 'crop', autospec=True) as crop:
        require(server._capture_window(7).size == (80, 70), 'full window bounds')
        crop.assert_not_called()
        server._capture_window(7, client_area=True)
        require(crop.call_count == 1 and crop.call_args.args[1] == (5, 32, 75, 65), 'client crop')
        require([c.args[2] for c in dll.user32.PrintWindow.call_args_list] == [2, 2], 'PrintWindow flags')

    for total, step, scope in [(0.05, 1, 'workflow'), (1, 0.05, 'step')]:
        gate, failure = Event(), MagicMock(return_value=None)
        try:
            out = execute_workflow([{'action': 'block'}, {'action': 'skip'}],
                                   lambda *_: gate.wait(2), timeout_seconds=total,
                                   step_timeout_seconds=step, continue_on_error=True, on_step_failure=failure)
            error = out['results'][0]['result']
            require(out['timed_out'] and not out['ok'] and out['executed_steps'] == 1, str(out))
            require(error['code'] == 'TIMEOUT' and scope in error['error'] and out['elapsed_ms'] < 1000, str(out))
            failure.assert_called_once_with(0, 'block', error)
        finally:
            gate.set()
    require(execute_workflow([{'action': 'ok'}], lambda *_: {'ok': True},
                             timeout_seconds=None, step_timeout_seconds=0)['ok'], 'timeout defaults')

    before = Image.new('RGB', (100, 80), 'white')
    after = before.copy()
    ImageDraw.Draw(after).rectangle([20, 10, 39, 29], fill='black')
    difference = compare_images(before, after)
    require(difference['changed'] is True, f'change was not detected: {difference}')
    require(difference['changed_bbox'] == [20, 10, 40, 30], f'unexpected change bbox: {difference}')
    require(abs(difference['changed_ratio'] - 0.05) < 0.001, f'unexpected change ratio: {difference}')
    resized = compare_images(before, Image.new('RGB', (50, 40), 'white'))
    require(resized['resized_for_comparison'] is True, f'resized comparison was not disclosed: {resized}')

    calls: list[tuple[str, dict]] = []

    def dispatch(action: str, arguments: dict):
        calls.append((action, arguments))
        if action == 'fail':
            return {'ok': False, 'error': 'synthetic'}
        return {'ok': True, 'value': arguments.get('value')}

    stopped = execute_workflow([
        {'action': 'first', 'arguments': {'value': 1}},
        {'action': 'fail'},
        {'action': 'third'},
    ], dispatch)
    require(stopped['ok'] is False and stopped['executed_steps'] == 2, f'workflow did not stop: {stopped}')

    continued = execute_workflow([
        {'action': 'first'},
        {'action': 'fail'},
        {'action': 'third'},
    ], dispatch, continue_on_error=True)
    require(continued['executed_steps'] == 3 and continued['ok'] is False, f'workflow did not continue: {continued}')

    try:
        execute_workflow([], dispatch)
    except ValueError:
        pass
    else:
        raise AssertionError('empty workflow should fail validation')

    invalid_result = execute_workflow([{'action': 'invalid'}], lambda _action, _arguments: None)
    require(invalid_result['results'][0]['result']['code'] == 'TOOL_ERROR', f'non-object action result was not contained: {invalid_result}')

    if sys.platform == 'win32':
        import windows_input

        original_move = windows_input.move_mouse
        original_mouse_event = windows_input.win32api.mouse_event
        mouse_events: list[int] = []
        move_count = 0

        def failing_move(_x: int, _y: int, **_kwargs) -> None:
            nonlocal move_count
            move_count += 1
            if move_count > 1:
                raise RuntimeError('synthetic drag interruption')

        try:
            windows_input.move_mouse = failing_move
            windows_input.win32api.mouse_event = lambda event, *_args: mouse_events.append(event)
            try:
                windows_input.drag(1, 1, 2, 2)
            except RuntimeError:
                pass
            else:
                raise AssertionError('interrupted drag should propagate its error')
            expected_up = windows_input.win32con.MOUSEEVENTF_LEFTUP
            require(mouse_events and mouse_events[-1] == expected_up, f'interrupted drag did not release the mouse button: {mouse_events}')
        finally:
            windows_input.move_mouse = original_move
            windows_input.win32api.mouse_event = original_mouse_event

    print('OK: workflow execution and visual change detection succeeded.')


if __name__ == '__main__':
    main()
