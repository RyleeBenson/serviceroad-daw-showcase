#!/usr/bin/env python3
"""Bootstrap must not act as an upsert over an existing enabled CPU revision."""
import re
import subprocess
import sys
from target_config import deployment_values

target = deployment_values()

result = subprocess.run([
    'az', 'containerapp', 'show', '--name', target['CONTROL_APP_NAME'],
    '--resource-group', target['CONTROL_RESOURCE_GROUP'], '--subscription', target['CONTROL_SUBSCRIPTION_ID'], '-o', 'json'
], capture_output=True, text=True)
if result.returncode == 0:
    sys.exit('CPU app already exists. Use the guarded update path, never bootstrap upsert.')
if not re.search(r'^ERROR:\s*\(ResourceNotFound\)', result.stderr, flags=re.MULTILINE):
    sys.exit('CPU absence is unverified. Authentication, authorization, transport, and other errors cannot authorize bootstrap.')
print('Named CPU app is absent; bootstrap may proceed only under its other approval gates.')
