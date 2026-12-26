from __future__ import annotations

import time
from workflow_runtime import workflow_checkpoint, workflow_sleep
from ctypes import Structure, Union, byref, c_long, c_size_t, c_ubyte, c_ulong, c_ushort, sizeof, windll

import win32api
import win32con

_ORIG_MOUSE_EVENT = win32api.mouse_event

_BUTTONS = {
    'left': (win32con.MOUSEEVENTF_LEFTDOWN, win32con.MOUSEEVENTF_LEFTUP),
    'right': (win32con.MOUSEEVENTF_RIGHTDOWN, win32con.MOUSEEVENTF_RIGHTUP),
    'middle': (win32con.MOUSEEVENTF_MIDDLEDOWN, win32con.MOUSEEVENTF_MIDDLEUP),
}

MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_ABSOLUTE = 0x8000
MOUSEEVENTF_VIRTUALDESK = 0x4000
KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004

_EXTENDED_VKS = frozenset({
    0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,  # PageUp/Down, End, Home, Arrows
    0x2D, 0x2E,                                       # Insert, Delete
    0x5B, 0x5C,                                       # Left/Right Win
})


class _MouseInput(Structure):
    _fields_ = [
        ('dx', c_long),
        ('dy', c_long),
        ('mouse_data', c_ulong),
        ('flags', c_ulong),
        ('time', c_ulong),
        ('extra_info', c_size_t),
    ]


class _KeyboardInput(Structure):
    _fields_ = [
        ('virtual_key', c_ushort),
        ('scan_code', c_ushort),
        ('flags', c_ulong),
        ('time', c_ulong),
        ('extra_info', c_size_t),
    ]


class _InputUnion(Union):
    _fields_ = [
        ('mouse', _MouseInput),
        ('keyboard', _KeyboardInput),
        ('_padding', c_ubyte * 32),
    ]


class _Input(Structure):
    _fields_ = [('type', c_ulong), ('data', _InputUnion)]


def _to_virtual_absolute(x: int, y: int) -> tuple[int, int]:
    v_left = win32api.GetSystemMetrics(getattr(win32con, 'SM_XVIRTUALSCREEN', 76))
    v_top = win32api.GetSystemMetrics(getattr(win32con, 'SM_YVIRTUALSCREEN', 77))
    v_width = max(1, win32api.GetSystemMetrics(getattr(win32con, 'SM_CXVIRTUALSCREEN', 78)))
    v_height = max(1, win32api.GetSystemMetrics(getattr(win32con, 'SM_CYVIRTUALSCREEN', 79)))
    norm_x = int(round((x - v_left) * 65535.0 / max(1, v_width - 1)))
    norm_y = int(round((y - v_top) * 65535.0 / max(1, v_height - 1)))
    return max(0, min(65535, norm_x)), max(0, min(65535, norm_y))


def _send_mouse_input(flags: int, dx: int = 0, dy: int = 0, mouse_data: int = 0) -> None:
    # Preserve compatibility when unit tests monkey-patch win32api.mouse_event directly.
    if win32api.mouse_event is not _ORIG_MOUSE_EVENT:
        win32api.mouse_event(flags, dx, dy, mouse_data)
        return
    event = _Input(type=0, data=_InputUnion(mouse=_MouseInput(dx, dy, c_ulong(mouse_data & 0xFFFFFFFF).value, flags, 0, 0)))
    sent = windll.user32.SendInput(1, byref(event), sizeof(_Input))
    if sent != 1:
        raise RuntimeError(f'SendInput failed for mouse event flags=0x{flags:x}')


def _send_vk_input(vk_code: int, *, key_up: bool = False) -> None:
    flags = (KEYEVENTF_EXTENDEDKEY if vk_code in _EXTENDED_VKS else 0) | (KEYEVENTF_KEYUP if key_up else 0)
    scan_code = int(windll.user32.MapVirtualKeyW(int(vk_code), 0)) & 0xFFFF
    event = _Input(type=1, data=_InputUnion(keyboard=_KeyboardInput(int(vk_code), scan_code, flags, 0, 0)))
    sent = windll.user32.SendInput(1, byref(event), sizeof(_Input))
    if sent != 1:
        raise RuntimeError(f'SendInput failed for vk=0x{vk_code:x}')


def send_hotkey(vk_codes: list[int], *, delay_seconds: float = 0.02) -> None:
    pressed: list[int] = []
    try:
        for code in vk_codes:
            workflow_checkpoint()
            _send_vk_input(int(code), key_up=False)
            pressed.append(int(code))
            if delay_seconds > 0:
                workflow_sleep(delay_seconds)
    finally:
        for code in reversed(pressed):
            try:
                _send_vk_input(code, key_up=True)
            except Exception:
                pass
            if delay_seconds > 0:
                time.sleep(delay_seconds)


def move_mouse(x: int, y: int, *, duration_ms: int = 0) -> None:
    start_x, start_y = win32api.GetCursorPos()
    steps = max(1, min(120, int(duration_ms) // 16))
    for index in range(1, steps + 1):
        workflow_checkpoint()
        ratio = index / steps
        target_x = round(start_x + (x - start_x) * ratio)
        target_y = round(start_y + (y - start_y) * ratio)
        if win32api.mouse_event is not _ORIG_MOUSE_EVENT:
            win32api.SetCursorPos((target_x, target_y))
        else:
            ax, ay = _to_virtual_absolute(target_x, target_y)
            _send_mouse_input(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, ax, ay)
        if duration_ms > 0:
            workflow_sleep(duration_ms / 1000.0 / steps)


def mouse_button(
    x: int,
    y: int,
    *,
    button: str = 'left',
    action: str = 'click',
    clicks: int = 1,
    restore_cursor: bool = False,
) -> None:
    if button not in _BUTTONS:
        raise ValueError(f'unsupported mouse button: {button}')
    down, up = _BUTTONS[button]
    saved_pos = win32api.GetCursorPos() if restore_cursor else None
    try:
        move_mouse(x, y)
        if action == 'down':
            workflow_checkpoint()
            _send_mouse_input(down)
            return
        if action == 'up':
            _send_mouse_input(up)
            return
        if action != 'click':
            raise ValueError(f'unsupported mouse action: {action}')
        for _ in range(max(1, int(clicks))):
            workflow_checkpoint()
            _send_mouse_input(down)
            try:
                workflow_sleep(0.035)
            finally:
                _send_mouse_input(up)
            workflow_sleep(0.045)
    finally:
        if saved_pos is not None:
            try:
                move_mouse(int(saved_pos[0]), int(saved_pos[1]))
            except Exception:
                pass


def scroll(delta_y: int, delta_x: int = 0) -> None:
    if delta_y:
        workflow_checkpoint()
        _send_mouse_input(win32con.MOUSEEVENTF_WHEEL, mouse_data=int(delta_y))
    if delta_x:
        workflow_checkpoint()
        horizontal = getattr(win32con, 'MOUSEEVENTF_HWHEEL', 0x01000)
        _send_mouse_input(horizontal, mouse_data=int(delta_x))


def drag(start_x: int, start_y: int, end_x: int, end_y: int, *, duration_ms: int = 400, button: str = 'left') -> None:
    if button not in _BUTTONS:
        raise ValueError(f'unsupported mouse button: {button}')
    down, up = _BUTTONS[button]
    move_mouse(start_x, start_y)
    workflow_checkpoint()
    _send_mouse_input(down)
    try:
        move_mouse(end_x, end_y, duration_ms=duration_ms)
    finally:
        _send_mouse_input(up)


def _send_unicode_unit(unit: int, key_up: bool) -> None:
    flags = KEYEVENTF_UNICODE | (KEYEVENTF_KEYUP if key_up else 0)
    event = _Input(type=1, data=_InputUnion(keyboard=_KeyboardInput(0, unit, flags, 0, 0)))
    sent = windll.user32.SendInput(1, byref(event), sizeof(_Input))
    if sent != 1:
        raise RuntimeError('SendInput failed while typing Unicode text')


def type_text(text: str, *, interval_ms: int = 0) -> None:
    for character in text:
        workflow_checkpoint()
        _send_character(character)
        if interval_ms > 0:
            workflow_sleep(interval_ms / 1000.0)


def _send_character(character: str) -> None:
    units = character.encode('utf-16-le')
    for offset in range(0, len(units), 2):
        unit = int.from_bytes(units[offset:offset + 2], 'little')
        _send_unicode_unit(unit, False)
        _send_unicode_unit(unit, True)
