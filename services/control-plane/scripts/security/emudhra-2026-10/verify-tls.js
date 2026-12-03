const tls = require('node:tls');
const incident = ['dv','ov','ev'].flatMap(type => ['g3b','g3c'].flatMap(generation =>
  ['', '-aaa'].map(cross => `${type}-${generation}${cross}-emudhra.we-have-a-problem.com`)));
async function verify(host, mustAccept) {
  const result = await new Promise(resolve => {
    const socket = tls.connect({host, port:443, servername:host, rejectUnauthorized:true, timeout:8000}, () => {
      socket.destroy(); resolve('accepted');
    });
    socket.on('timeout', () => socket.destroy(new Error('timeout')));
    socket.on('error', error => resolve(error.code || error.message));
  });
  const certificateError = /CERT|ISSUER|SELF_SIGNED|UNABLE_TO_VERIFY/.test(result);
  console.log(JSON.stringify({client:'node',host,result}));
  if (mustAccept ? result !== 'accepted' : !certificateError) {
    throw new Error(`TLS acceptance gate failed for ${host}: ${result}`);
  }
}
(async () => {
  for (const host of ['go.dev','python.org']) await verify(host,true);
  for (const host of incident) await verify(host,false);
  console.log('NODE_TLS_GATE_PASSED');
})().catch(error => {console.error(error.message);process.exitCode=1;});
