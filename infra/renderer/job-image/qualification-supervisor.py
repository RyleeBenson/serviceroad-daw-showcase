#!/usr/bin/env python3
"""Fixed 300-second qualification, no engine invocation or command override."""
import importlib.util
import os
import sys
from pathlib import Path

def main():
    if len(sys.argv) != 1 or sys.platform != 'linux':
        return 1
    os.umask(0o077)
    spec = importlib.util.spec_from_file_location('renderer_supervisor', Path(__file__).with_name('supervisor.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.subreaper()
    return module.supervise(['/opt/node/bin/node', '/opt/service-road/infra/renderer/job-image/qualification-runtime.mjs', '--supervised'], env=os.environ, hard_seconds=300, retention_seconds=75)

if __name__ == '__main__':
    sys.exit(main())
