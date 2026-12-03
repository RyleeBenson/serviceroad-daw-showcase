import certifi
import json
import socket
import ssl

assert certifi.__version__ == '2026.10.19', certifi.__version__
incident = [f'{t}-{g}{a}-emudhra.we-have-a-problem.com'
            for t in ['dv','ov','ev'] for g in ['g3b','g3c'] for a in ['', '-aaa']]
for mode in ['default', 'certifi']:
    for host in ['go.dev','python.org'] + incident:
        expected = host not in incident
        try:
            ctx = ssl.create_default_context(cafile=certifi.where()) if mode == 'certifi' else ssl.create_default_context()
            with socket.create_connection((host,443),timeout=8) as raw:
                with ctx.wrap_socket(raw,server_hostname=host):
                    accepted = True
        except ssl.SSLCertVerificationError:
            accepted = False
        # DNS, timeouts and network errors fail the build; they are not protection.
        print(json.dumps({'client':'python_'+mode,'host':host,'accepted':accepted}),flush=True)
        assert accepted == expected, (mode,host,accepted)
print('PYTHON_TLS_GATE_PASSED',flush=True)
