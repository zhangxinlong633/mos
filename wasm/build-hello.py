#!/usr/bin/env python3
"""生成 hello.wasm：_start 先打印一行，再调用宿主导入 dos.neo。"""
import pathlib
import struct

PROMPT = "用一句话说明你是谁".encode()
MARK = b"wasm-calls-neo\n"


def sleb(n: int) -> bytes:
    out = bytearray()
    more = True
    while more:
        byte = n & 0x7F
        n >>= 7
        if (n == 0 and (byte & 0x40) == 0) or (n == -1 and (byte & 0x40) != 0):
            more = False
        else:
            byte |= 0x80
        out.append(byte)
    return bytes(out)


def iconst(n: int) -> bytes:
    return bytes([0x41]) + sleb(n)


def uleb(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def section(sid: int, data: bytes) -> bytes:
    return bytes([sid]) + uleb(len(data)) + data


def vec(items: list[bytes]) -> bytes:
    return uleb(len(items)) + b"".join(items)


def imp(module: bytes, field: bytes, type_index: int) -> bytes:
    return uleb(len(module)) + module + uleb(len(field)) + field + bytes([0x00, type_index])


def exp(name: str, kind: int, index: int) -> bytes:
    raw = name.encode()
    return uleb(len(raw)) + raw + bytes([kind]) + uleb(index)


type_sec = section(1, vec([
    bytes([0x60]) + vec([b"\x7f", b"\x7f", b"\x7f", b"\x7f"]) + vec([b"\x7f"]),
    bytes([0x60]) + vec([b"\x7f", b"\x7f"]) + vec([b"\x7f"]),
    bytes([0x60]) + vec([]) + vec([]),
]))
import_sec = section(2, vec([
    imp(b"wasi_snapshot_preview1", b"fd_write", 0),
    imp(b"dos", b"neo", 1),
]))
func_sec = section(3, vec([bytes([2])]))
mem_sec = section(5, vec([bytes([0x00, 0x01])]))
export_sec = section(7, vec([exp("memory", 2, 0), exp("_start", 0, 2)]))
mark_at = 8
prompt_at = 64
body = b"".join([
    iconst(0),
    iconst(mark_at),
    bytes([0x36, 0x02, 0x00]),
    iconst(4),
    iconst(len(MARK)),
    bytes([0x36, 0x02, 0x00]),
    iconst(1),
    iconst(0),
    iconst(1),
    iconst(32),
    bytes([0x10, 0x00, 0x1A]),
    iconst(prompt_at),
    iconst(len(PROMPT)),
    bytes([0x10, 0x01, 0x1A, 0x0B]),
])
code_entry = uleb(len(bytes([0x00]) + body)) + bytes([0x00]) + body
code_sec = section(10, vec([code_entry]))
data = bytearray(prompt_at + len(PROMPT))
data[mark_at:mark_at + len(MARK)] = MARK
data[prompt_at:] = PROMPT
data_seg = bytes([0x00, 0x41, 0x00, 0x0B]) + uleb(len(data)) + bytes(data)
data_sec = section(11, vec([data_seg]))
blob = b"\0asm" + struct.pack("<I", 1) + type_sec + import_sec + func_sec + mem_sec + export_sec + code_sec + data_sec
path = pathlib.Path(__file__).with_name("hello.wasm")
path.write_bytes(blob)
print(f"wrote {path} {len(blob)} bytes")
