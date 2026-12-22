#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Joshua Roman
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Wait for the Fn action of the shared Ctrl/function key on some Lenovo
# IdeaPad/Yoga laptops. The kernel reports that key as KEY_UNKNOWN on the
# "Ideapad extra buttons" device; its MSC_SCAN is 0x109. udev's keyboard
# remapping does not work for this platform input device, so the widget starts
# this tiny listener and reconnects it after every press.
#
# Prints "TRIGGER" and exits 0 when the key is pressed. Any failure exits
# non-zero with a message on stderr so the widget can retry.

import glob
import os
import select
import struct
import sys

DEFAULT_DEVICE_NAME = "Ideapad extra buttons"
DEFAULT_SCANCODE = 0x109
KEY_UNKNOWN = 240
KEY_PROG1 = 148
MSC_SCAN = 4
EV_KEY = 1
EV_MSC = 4


def find_device(name):
    for event_path in sorted(glob.glob("/dev/input/event*")):
        name_path = os.path.join("/sys/class/input",
                                 os.path.basename(event_path), "device", "name")
        try:
            with open(name_path, encoding="utf-8") as f:
                device_name = f.read().strip()
        except OSError:
            continue
        if device_name == name:
            return event_path
    return None


def main():
    device_name = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_DEVICE_NAME
    scancode = int(sys.argv[2], 0) if len(sys.argv) > 2 else DEFAULT_SCANCODE

    device_path = find_device(device_name)
    if not device_path:
        print("input device not found: %s" % device_name, file=sys.stderr)
        return 3

    try:
        fd = os.open(device_path, os.O_RDONLY | os.O_NONBLOCK)
    except OSError as exc:
        print("cannot open %s: %s" % (device_path, exc), file=sys.stderr)
        return 4

    last_scancode = None
    try:
        while True:
            ready, _, _ = select.select([fd], [], [], 10.0)
            if not ready:
                # Periodically verify the device still exists. If it vanished
                # (replug/reboot), exit and let the widget retry.
                if not os.path.exists(device_path):
                    print("input device disappeared: %s" % device_path, file=sys.stderr)
                    return 5
                continue

            data = os.read(fd, 24 * 256)
            for offset in range(0, len(data) - 23, 24):
                _sec, _usec, event_type, code, value = struct.unpack_from(
                    "@llHHi", data, offset)
                if event_type == EV_MSC and code == MSC_SCAN:
                    last_scancode = value
                elif event_type == EV_KEY and value == 1:
                    if code in (KEY_UNKNOWN, KEY_PROG1):
                        if last_scancode is None or last_scancode == scancode:
                            print("TRIGGER", flush=True)
                            return 0
    finally:
        os.close(fd)


if __name__ == "__main__":
    sys.exit(main())
