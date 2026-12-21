"""Write a VRSM occluder at world Z=1 for a light pointing along -Z at the origin."""
from pathlib import Path
import struct
import sys

size = 256
half_width = 4.0
header = struct.pack("<4sHBBHHI7d", b"VRSM", 1, 1, 1, size, size, 1,
                     0, 0, 0, 0, 0, -1, half_width)
depth = round((half_width - 1) / (2 * half_width) * 65535)
pixels = [depth if 96 <= x < 160 and 96 <= y < 160 else 65535
          for y in range(size) for x in range(size)]
path = Path(sys.argv[1]).resolve()
path.write_bytes(header + struct.pack(f"<{size * size}H", *pixels))
print(path)
