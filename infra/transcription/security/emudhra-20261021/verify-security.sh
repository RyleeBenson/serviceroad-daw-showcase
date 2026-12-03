#!/bin/sh
set -eu
root=/opt/service-road-security/emudhra-20261021
[ "$(id -u)" = 10001 ]
[ "$(id -g)" = 10001 ]
status=0
/opt/node/bin/node "$root/native-tls.cjs" || status=1
/opt/author/bin/python -I -B "$root/native-tls.py" || status=1
/opt/conda/bin/python -I -B "$root/native-tls.py" || status=1
# Real authorEnvironment strips trust variables. Prove default Conda trust even
# without image SSL overrides, without running application/model code.
env -u SSL_CERT_FILE -u SSL_CERT_DIR -u REQUESTS_CA_BUNDLE -u PIP_CERT /opt/author/bin/python -I -B "$root/native-tls.py" || status=1
[ "$status" -eq 0 ] || { printf '%s\n' 'NATIVE_SECURITY_TLS_GATE_FAILED'; exit 1; }
printf '%s\n' 'NATIVE_SECURITY_TLS_GATE_PASSED'
