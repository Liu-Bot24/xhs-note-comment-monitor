"""可选资源测量。用 python measure.py 分享链接，依赖 psutil。"""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

import psutil

start = time.monotonic()
with tempfile.TemporaryFile() as out:
    proc = subprocess.Popen(['node', str(Path(__file__).with_name('note.mjs')), *sys.argv[1:]], stdout=out)
    root = psutil.Process(proc.pid)
    seen = set()
    peak = 0
    while proc.poll() is None:
        total = 0
        try:
            for child in [root, *root.children(recursive=True)]:
                try:
                    seen.add(child)
                    total += child.memory_info().rss
                except psutil.Error:
                    pass
        except psutil.Error:
            pass
        peak = max(peak, total)
        time.sleep(.05)
    elapsed = round((time.monotonic() - start) * 1000)
    out.seek(0)
    if proc.returncode in (0, 2):
        result = json.load(out)
        result['process'] = dict(wallMs=elapsed, peakTreeRssBytes=peak,
                                 remaining=sum(x.is_running() for x in seen))
        sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False, indent=2).encode() + b'\n')
    sys.exit(proc.returncode)
