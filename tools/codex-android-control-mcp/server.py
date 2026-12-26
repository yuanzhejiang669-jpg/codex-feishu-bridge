"""Legacy stdio entry. Share the same runtime and device safeguards as npm start."""
import shutil
import subprocess
import sys
from pathlib import Path


def main() -> int:
    node = shutil.which('node')
    entry = Path(__file__).resolve().parent / 'src' / 'server.mjs'
    if not node or not entry.is_file():
        print("The Android control service requires Node.js >=22 and src/server.mjs.", file=sys.stderr)
        return 1
    return subprocess.call([node, str(entry)], shell=False)


if __name__ == '__main__':
    raise SystemExit(main())
