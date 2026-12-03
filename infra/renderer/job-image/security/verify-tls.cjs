'use strict';
const tls = require('node:tls');
const crypto = require('node:crypto');
const sdkRequire=require('node:module').createRequire('/opt/service-road/services/control-plane/package.json');
const core=require('node:module').createRequire(sdkRequire.resolve('@azure/storage-blob'))('@azure/core-rest-pipeline');
const sdkClient=core.createDefaultHttpClient();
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
async function checkFetch(host) {
 const result={kind:'tls_result',client:'node_fetch',host,expected:positive.includes(host)?'accepted':'certificate_rejected'};
 try { const response=await fetch(`https://${host}/`,{redirect:'manual',signal:AbortSignal.timeout(10000)}); await response.body?.cancel(); return {...result,outcome:'accepted'}; }
 catch(error){const code=error.cause?.code??error.code??error.name; return {...result,outcome:certCodes.has(code)?'certificate_rejected':'network_failure',code};}
}
async function checkSdk(host) {
 const result={kind:'tls_result',client:'azure_node_http',host,expected:positive.includes(host)?'accepted':'certificate_rejected'};
 try {await sdkClient.sendRequest(core.createPipelineRequest({url:`https://${host}/`,method:'HEAD',headers:core.createHttpHeaders(),timeout:10000,allowInsecureConnection:false}));return {...result,outcome:'accepted'};}
 catch(error){const code=error.cause?.code??error.code??error.name;return {...result,outcome:certCodes.has(code)?'certificate_rejected':'network_failure',code};}
}
(async()=> {
 console.log(JSON.stringify({kind:'node_inventory',version:process.version,rootCount:tls.rootCertificates.length,bundledRootsSha256:crypto.createHash('sha256').update(tls.rootCertificates.join('\n')).digest('hex')}));
 const hosts=[...positive,...incident];
 const results=[...(await Promise.all(hosts.map(check))).map(r=>({kind:'tls_result',client:'node_tls',...r})),...await Promise.all(hosts.map(checkFetch)),...await Promise.all(hosts.map(checkSdk))];
 for(const r of results) console.log(JSON.stringify(r));
 const passed=results.length===42&&results.every(r=>r.expected===r.outcome);
 console.log(JSON.stringify({kind:'tls_summary',client:'node',checks:results.length,passed}));
 process.exitCode=passed?0:2;
})().catch(e=>{console.log(JSON.stringify({kind:'probe_error',client:'node',error:e.name}));process.exitCode=3;});
