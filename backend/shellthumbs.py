"""Windows Shell thumbnails, in memory only.

Uses IShellItemImageFactory (the same thumbnail cache Explorer uses) to get a
small thumbnail bitmap for an image file without writing any extra file to
disk.  Returns JPEG bytes, or None when unavailable (non-Windows / API error)
so callers can fall back to decoding the image themselves.
"""
from __future__ import annotations

import ctypes
import io
import os
import sys
import uuid
from typing import Optional

SIIGBF_BIGGERSIZEOK = 0x01
SIIGBF_THUMBNAILONLY = 0x08

_IID_ISHELL_ITEM_IMAGE_FACTORY = "bcc18b79-ba16-442f-80c4-8a59c30c463b"
_TILE_BG = (30, 33, 37)


if os.name == "nt":
    from ctypes import wintypes as wt

    _ole32 = ctypes.WinDLL("ole32", use_last_error=True)
    _shell32 = ctypes.WinDLL("shell32", use_last_error=True)
    _gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
    _user32 = ctypes.WinDLL("user32", use_last_error=True)

    class _GUID(ctypes.Structure):
        _fields_ = [
            ("Data1", wt.DWORD),
            ("Data2", wt.WORD),
            ("Data3", wt.WORD),
            ("Data4", ctypes.c_ubyte * 8),
        ]

    class _SIZE(ctypes.Structure):
        _fields_ = [("cx", wt.LONG), ("cy", wt.LONG)]

    class _BITMAP(ctypes.Structure):
        _fields_ = [
            ("bmType", wt.LONG),
            ("bmWidth", wt.LONG),
            ("bmHeight", wt.LONG),
            ("bmWidthBytes", wt.LONG),
            ("bmPlanes", wt.WORD),
            ("bmBitsPixel", wt.WORD),
            ("bmBits", ctypes.c_void_p),
        ]

    class _BITMAPINFOHEADER(ctypes.Structure):
        _fields_ = [
            ("biSize", wt.DWORD),
            ("biWidth", wt.LONG),
            ("biHeight", wt.LONG),
            ("biPlanes", wt.WORD),
            ("biBitCount", wt.WORD),
            ("biCompression", wt.DWORD),
            ("biSizeImage", wt.DWORD),
            ("biXPelsPerMeter", wt.LONG),
            ("biYPelsPerMeter", wt.LONG),
            ("biClrUsed", wt.DWORD),
            ("biClrImportant", wt.DWORD),
        ]

    _shell32.SHCreateItemFromParsingName.argtypes = [
        wt.LPCWSTR,
        ctypes.c_void_p,
        ctypes.POINTER(_GUID),
        ctypes.POINTER(ctypes.c_void_p),
    ]
    _shell32.SHCreateItemFromParsingName.restype = ctypes.c_long

    _GetImageFn = ctypes.WINFUNCTYPE(
        ctypes.c_long, ctypes.c_void_p, _SIZE, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p)
    )
    _ReleaseFn = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)
    _QueryInterfaceFn = ctypes.WINFUNCTYPE(
        ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p)
    )

    _gdi32.GetObjectW.argtypes = [wt.HANDLE, ctypes.c_int, ctypes.c_void_p]
    _gdi32.GetObjectW.restype = ctypes.c_int
    _gdi32.GetDIBits.argtypes = [
        wt.HDC, wt.HBITMAP, wt.UINT, wt.UINT, ctypes.c_void_p, ctypes.c_void_p, wt.UINT
    ]
    _gdi32.GetDIBits.restype = ctypes.c_int
    _gdi32.DeleteObject.argtypes = [wt.HANDLE]
    _gdi32.DeleteObject.restype = wt.BOOL
    _user32.GetDC.argtypes = [wt.HWND]
    _user32.GetDC.restype = wt.HDC
    _user32.ReleaseDC.argtypes = [wt.HWND, wt.HDC]
    _user32.ReleaseDC.restype = ctypes.c_int


def _guid(text: str):
    return _GUID.from_buffer_copy(uuid.UUID(text).bytes_le)


def _hbitmap_to_rgb(hbm, size: int, quality: int) -> Optional[bytes]:
    from PIL import Image

    bmp = _BITMAP()
    if not _gdi32.GetObjectW(hbm, ctypes.sizeof(bmp), ctypes.byref(bmp)):
        return None
    w, h = int(bmp.bmWidth), abs(int(bmp.bmHeight))
    if w <= 0 or h <= 0 or w > 4096 or h > 4096:
        return None

    bih = _BITMAPINFOHEADER()
    bih.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
    bih.biWidth = w
    bih.biHeight = -h  # top-down rows
    bih.biPlanes = 1
    bih.biBitCount = 32
    bih.biCompression = 0  # BI_RGB
    buf = ctypes.create_string_buffer(w * h * 4)
    hdc = _user32.GetDC(None)
    if not hdc:
        return None
    try:
        rows = _gdi32.GetDIBits(hdc, hbm, 0, h, buf, ctypes.byref(bih), 0)
    finally:
        _user32.ReleaseDC(None, hdc)
    if rows != h:
        return None

    im = Image.frombuffer("RGBA", (w, h), buf.raw, "raw", "BGRA", 0, 1).copy()
    alpha = im.getchannel("A")
    lo, hi = alpha.getextrema()
    if hi == 0:
        im = im.convert("RGB")  # alpha not meaningful on this bitmap
    elif lo < 255:
        bg = Image.new("RGB", (w, h), _TILE_BG)
        bg.paste(im.convert("RGB"), mask=im.getchannel("A"))
        im = bg
    else:
        im = im.convert("RGB")
    if max(w, h) > size:
        im.thumbnail((size, size), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    im.save(out, "JPEG", quality=quality, optimize=True, progressive=True)
    return out.getvalue()


def shell_thumbnail_jpeg(path: str, size: int = 160, quality: int = 80) -> Optional[bytes]:
    """Return a JPEG thumbnail via the Windows shell cache, or None."""
    if os.name != "nt":
        return None
    try:
        path = os.path.abspath(path)
        if not os.path.isfile(path):
            return None
        size = max(64, min(512, int(size)))
        com_hr = _ole32.CoInitializeEx(None, 0x2)  # COINIT_APARTMENTTHREADED
        obj = ctypes.c_void_p()
        com_inited = com_hr in (0, 1)  # S_OK / S_FALSE
        try:
            iid = _guid(_IID_ISHELL_ITEM_IMAGE_FACTORY)
            hr = _shell32.SHCreateItemFromParsingName(
                os.path.normpath(path), None, ctypes.byref(iid), ctypes.byref(obj)
            )
            if hr != 0 or not obj.value:
                return None
            vtable = ctypes.cast(obj, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
            get_image = _GetImageFn(vtable[3])
            release = _ReleaseFn(vtable[2])
            hbm = ctypes.c_void_p()
            try:
                hr = get_image(
                    obj,
                    _SIZE(size, size),
                    SIIGBF_THUMBNAILONLY | SIIGBF_BIGGERSIZEOK,
                    ctypes.byref(hbm),
                )
                if hr != 0 or not hbm.value:
                    return None
                try:
                    return _hbitmap_to_rgb(hbm, size, quality)
                finally:
                    _gdi32.DeleteObject(hbm)
            finally:
                release(obj)
        finally:
            if com_inited:
                _ole32.CoUninitialize()
    except Exception:  # noqa: BLE001
        return None
