import fs from "node:fs";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname);
const ids = ["G01","G02","G03","G04","G05","G06","L01","L02","L03","L04","L05","L06","L07","L08","L09","R01","R02","R03","V01","V02","V03","V04","V05","V06","M01","A01","A02","A03","A04","A05","A06","A07","S01","S02","C01","X01","E01","E02","E03","I01","I02","I03","I04","P01","P02","P03","P04","P05"];
const implemented = ["G01","G04","G05","G06","L01","L02","L03","L04","L05","L09","M01","A01","A02","A03","A04","A05","A06","A07","P02","P03","P05"];
const partial = ["G02","R01","R02","R03","C01","X01","E02","E03","I01","I02","I03","I04","P01","P04"];
const blocked = ["G03","L06","L07","L08","V01","V02","V03","V04","V05","V06","S01","S02","E01"];
const state = JSON.parse(fs.readFileSync(path.join(root, "docs/parity/CURRENT_STATE.json"), "utf8"));
const types = fs.readFileSync(path.join(root, "src/lib/parity/types.ts"), "utf8");
const page = fs.readFileSync(path.join(root, "src/routes/+page.svelte"), "utf8");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
if (!same(state.matrix_ids, ids) || !same(state.implemented_ids, implemented) || !same(state.partial_ids, partial) || !same(state.capability_gated_ids, blocked) || !same(state.unknown_ids, [])) throw new Error("CURRENT_STATE matrix/category mismatch");
const matrixText = [...types.matchAll(/"([A-Z]\d{2})"/g)].map((m) => m[1]);
if (!same(matrixText.slice(0, 48), ids) || types.includes("S06")) throw new Error("types.ts matrix mismatch or S06 present");
if (new Set([...implemented, ...partial, ...blocked]).size !== 48) throw new Error("category sets are not disjoint and exhaustive");
for (const file of ["src/lib/parity/types.ts","src/lib/parity/idb.ts","src/lib/parity/GlobalPlayer.svelte","src/lib/parity/state-matrix.ts","docs/parity/CURRENT_STATE.json","src/routes/+page.svelte"]) if (!fs.existsSync(path.join(root, file))) throw new Error(`missing ${file}`);
console.log("REGISTRY_PASS");
// The legacy matrix describes retained archive/development behavior. Production
// must no longer require synchronous renderer calls or IDB saves in the root.
const { spawnSync } = await import('node:child_process');
const result = spawnSync(process.execPath, ['--test', 'test/production-navigation-contract.test.mjs'], { cwd: root, stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status || 1);
console.log('PRODUCTION_NAVIGATION_CONTRACT_PASS (offline unit contracts; browser/live acceptance are separate)');
