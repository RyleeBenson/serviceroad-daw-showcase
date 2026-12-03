import { main } from './dev.mjs';
main([process.argv[2]]).catch(error => { console.error(`[dev] ${error.message}`); process.exitCode = 1; });
