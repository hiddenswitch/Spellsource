#!/usr/bin/env python3
"""Framing-preserving stdio <-> ws://127.0.0.1:<port>/documents (besprited.v1) bridge.

Wire framing over pods/exec channel 0 (stdin) and channel 1 (stdout):
  [frame_type: 1 byte (1 = UTF-8 text, 2 = binary)][length: 4 bytes uint32 BE][payload]
"""
import asyncio
import struct
import sys
import websockets

MAX_FRAME_BYTES = 34 * 1024 * 1024


def read_exact(stream, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = stream.read(n - len(buf))
        if not chunk:
            return b""
        buf.extend(chunk)
    return bytes(buf)


async def bridge(port: int) -> None:
    uri = f"ws://127.0.0.1:{port}/documents"
    loop = asyncio.get_running_loop()
    stdin_buf = sys.stdin.buffer
    stdout_buf = sys.stdout.buffer

    async with websockets.connect(
        uri,
        subprotocols=["besprited.v1"],
        max_size=MAX_FRAME_BYTES,
        ping_interval=20,
        ping_timeout=20,
    ) as ws:

        async def pump_stdin_to_ws() -> None:
            while True:
                hdr = await loop.run_in_executor(None, read_exact, stdin_buf, 5)
                if len(hdr) < 5:
                    await ws.close()
                    return
                frame_type = hdr[0]
                (length,) = struct.unpack(">I", hdr[1:5])
                if frame_type not in (1, 2) or length > MAX_FRAME_BYTES:
                    await ws.close(1002, "Invalid tunnel frame header")
                    return
                payload = await loop.run_in_executor(None, read_exact, stdin_buf, length)
                if len(payload) < length:
                    await ws.close()
                    return
                if frame_type == 1:
                    await ws.send(payload.decode("utf-8"))
                else:
                    await ws.send(payload)

        async def pump_ws_to_stdout() -> None:
            async for msg in ws:
                if isinstance(msg, bytes):
                    frame = b"\x02" + struct.pack(">I", len(msg)) + msg
                else:
                    encoded = msg.encode("utf-8")
                    frame = b"\x01" + struct.pack(">I", len(encoded)) + encoded
                stdout_buf.write(frame)
                stdout_buf.flush()

        done, pending = await asyncio.wait(
            [
                asyncio.create_task(pump_stdin_to_ws()),
                asyncio.create_task(pump_ws_to_stdout()),
            ],
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in pending:
            task.cancel()
        for task in done:
            exc = task.exception()
            if exc and not isinstance(exc, websockets.exceptions.ConnectionClosed):
                raise exc


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: sandbox-besprited-ws-tunnel <port>\n")
        return 2
    port = int(sys.argv[1])
    if port < 1024 or port > 65535:
        sys.stderr.write("Invalid port\n")
        return 2
    try:
        asyncio.run(bridge(port))
        return 0
    except Exception as exc:
        sys.stderr.write(f"Tunnel closed: {exc}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
