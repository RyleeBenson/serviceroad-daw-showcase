'use strict';
const tls = require('node:tls');
const crypto = require('node:crypto');
const incident = ['dv','ov','ev'].flatMap(t => ['g3b','g3c'].flatMap(g => ['', '-aaa'].map(a => `${t}-${g}${a}-emudhra.we-have-a-problem.com`)));
const positive = ['go.dev','python.org'];
const certCodes = new Set(['CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_GET_ISSUER_CERT','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','UNABLE_TO_VERIFY_LEAF_SIGNATURE','CERT_SIGNATURE_FAILURE','CERT_REVOKED','INVALID_CA','CERT_UNTRUSTED','CERT_REJECTED','ERR_TLS_CERT_ALTNAME_INVALID']);
function check(host) { return new Promise(resolve => {
 let done = false, socket;
 const finish = (outcome, code) => { if(done) return; done=true; clearTimeout(timer); socket?.destroy(); resolve({host, expected:positive.includes(host)?'accepted':'certificate_rejected', outcome, ...(code?{code}:{})}); };
 const timer = setTimeout(()=>finish('network_failure','TOTAL_TIMEOUT'),10000);
 try { socket=tls.connect({host,port:443,servername:host,rejectUnauthorized:true,timeout:8000},()=>finish('accepted'));
 socket.on('timeout',()=>finish('network_failure','SOCKET_TIMEOUT'));
 socket.on('error',e=>finish(certCodes.has(e.code)?'certificate_rejected':'network_failure',e.code||'UNCLASSIFIED_ERROR'));
 } catch(e) { finish('probe_error',e.code||e.name); }
}); }
(async()=> {
 console.log(JSON.stringify({kind:'node_inventory',version:process.version,rootCount:tls.rootCertificates.length,bundledRootsSha256:crypto.createHash('sha256').update(tls.rootCertificates.join('\n')).digest('hex')}));
 const results=await Promise.all([...positive,...incident].map(check));
 for(const r of results) console.log(JSON.stringify({kind:'tls_result',client:'node',...r}));
 const passed=results.length===14&&results.every(r=>r.expected===r.outcome);
 console.log(JSON.stringify({kind:'tls_summary',client:'node',checks:results.length,passed}));
 process.exitCode=passed?0:2;
})().catch(e=>{console.log(JSON.stringify({kind:'probe_error',client:'node',error:e.name}));process.exitCode=3;});
