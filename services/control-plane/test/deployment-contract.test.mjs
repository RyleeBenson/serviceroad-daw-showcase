import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const renderer=root+'infra/azure/render-control-app.py';
const env={CONTROL_CPU_COST_APPROVED:'true',CONTROL_CPU_BOOTSTRAP_GATES_VERIFIED:'true',CONTROL_PUBLIC_ORIGIN:'https://unit.example.test',CONTROL_ACCESS_ISSUER:'https://unit.cloudflareaccess.com',CONTROL_ACCESS_AUDIENCE:'unit',CONTROL_ACCESS_ALLOWED_EMAILS:'owner@example.test',CONTROL_AZURE_CLIENT_ID:'11111111-1111-1111-1111-111111111111',CONTROL_AZURE_IDENTITY_RESOURCE_ID:'/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id-serviceroad-daw-runtime-wus3',CONTROL_COPRODUCER_DEPLOYMENT_RESOURCE_ID:'/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.CognitiveServices/accounts/<ai-resource>/deployments/serviceroad-coproducer-luna',CONTROL_IMAGE:'srdawcpua4211249wus3.azurecr.io/service-road-control-api@sha256:'+'a'.repeat(64)};
const render=overrides=>spawnSync('python3',[renderer],{encoding:'utf8',env:{...process.env,...env,...overrides}});
test('CPU manifest requires explicit approval/config and digest; no mutable image or pull-identity repurposing',()=>{
  const good=render({});assert.equal(good.status,0,good.stderr);
  const manifest=JSON.parse(good.stdout);
  assert.equal(manifest.properties.workloadProfileName,'Consumption');
  assert.deepEqual(manifest.properties.template.scale,{minReplicas:1,maxReplicas:1});
  assert.equal(manifest.properties.configuration.ingress.targetPort,8787);
  const identities=manifest.properties.configuration.identitySettings;
  assert.equal(identities.find(x=>x.identity.endsWith('/id-serviceroad-daw-pull-wus3')).lifecycle,'None');
  assert.equal(identities.find(x=>x.identity===env.CONTROL_AZURE_IDENTITY_RESOURCE_ID).lifecycle,'Main');
  assert.deepEqual(manifest.properties.template.containers.map(c=>c.name),['control-api','control-worker']);
  for(const container of manifest.properties.template.containers){
    assert.equal(container.image,env.CONTROL_IMAGE);
    assert.equal(container.env.find(e=>e.name==='CONTROL_PROVIDER_DISPATCH_ENABLED').value,'false');
    assert.ok(!container.env.some(e=>e.name==='CONTROL_WORKER_POLL_MS'));
    assert.equal(container.env.find(e=>e.name==='CONTROL_WORKER_HOST').value,'127.0.0.1');
    assert.equal(container.env.find(e=>e.name==='CONTROL_RENDERER_IMAGE_DIGEST').value,'sha256:898699c2d96c23a4120915174b81bdc25b4abcda4077151aa6a08f001406fa65');
  }
  for(const key of Object.keys(env)) assert.notEqual(render({[key]:''}).status,0,key);
  assert.notEqual(render({CONTROL_IMAGE:'srdawcpua4211249wus3.azurecr.io/service-road-control-api:latest'}).status,0);
  assert.notEqual(render({CONTROL_AZURE_IDENTITY_RESOURCE_ID:env.CONTROL_AZURE_IDENTITY_RESOURCE_ID.replace(/\/id-serviceroad-daw-runtime-wus3$/,'/id-serviceroad-music-pull')}).status,0);
});
test('owner-dispatched build/package and Azure/Pages promotion retain separate gates',async()=>{
  const [ci,azure]=await Promise.all(['ci.yml','deploy-azure.yml'].map(name=>readFile(root+'.github/workflows/'+name,'utf8')));
  assert.match(ci,/workflow_dispatch:/);
  assert.doesNotMatch(ci,/^  (push|pull_request|pull_request_target|workflow_run):/m);
  assert.doesNotMatch(ci,/pnpm test:|ensure-audio-tools|qualify-sampled-bundle|--entrypoint node/);
  assert.match(ci,/Retain built image identity for exact-byte packaging/);
  assert.match(ci,/scripts\/release\/build_cpu\.py record/);
  assert.match(ci,/run: bash scripts\/package-tested-cpu\.sh/);
  const packaging=await readFile(root+'scripts/package-tested-cpu.sh','utf8');
  assert.match(packaging,/docker save/);
  assert.match(ci,/wrangler@4\.145\.0 pages functions build/);assert.doesNotMatch(ci,/pages deploy|CLOUDFLARE_API_TOKEN/);
  assert.match(azure,/needs: \[qualify, verify\]/);assert.match(azure,/environment: cpu-production/);assert.match(azure,/docker load/);assert.doesNotMatch(azure,/docker build|:latest|az role assignment|ca-serviceroad-yue2-gpu/);
  assert.match(azure,/workflow_dispatch:/);
  assert.doesNotMatch(azure,/^  (workflow_run|pull_request_target|push):/m);
  assert.match(azure,/github\.repository == 'SelfMadeSE\/ServiceRoadDAW'/);
  assert.match(azure,/github\.actor_id == '273175456'/);
  assert.match(azure,/verify:\n    needs: qualify/);
  assert.match(azure,/RELEASE_COMMIT: \$\{\{ inputs\.commit \}\}/);
  assert.equal(azure.match(/python3 infra\/azure\/qualify-release\.py/g)?.length,2);
  const verify=azure.slice(azure.indexOf('  verify:'),azure.indexOf('  deploy:'));
  assert.match(verify,/qualify-tested-release\.py select/);
  assert.match(verify,/cpu_artifact\.py unpack/);
  assert.doesNotMatch(verify,/id-token: write|environment:|secrets\.|azure\/login|uses: \.\//);
  const trustedSelection=await readFile(root+'infra/azure/qualify-tested-release.py','utf8');
  assert.match(trustedSelection,/owner\.qualify\(/);
  assert.doesNotMatch(azure,/inputs\.commit \|\||git merge-base --is-ancestor/);
  const approval=await readFile(root+'infra/azure/qualify-release.py','utf8');
  assert.match(approval,/GITHUB_TRIGGERING_ACTOR/);assert.match(approval,/permission.*admin/);
  assert.match(approval,/GITHUB_SHA.*current == commit/);
  const pages=await readFile(root+'.github/workflows/deploy-pages.yml','utf8');
  assert.match(pages,/workflow_dispatch:/);
  assert.doesNotMatch(pages,/^  (workflow_run|pull_request_target|push):/m);
  assert.match(pages,/PAGES_PRODUCTION_DEPLOY_ENABLED/);
  assert.match(pages,/PAGES_PREVIEW_DEPLOY_ENABLED/);
  assert.match(pages,/artifact\.py unpack/);
  assert.match(pages,/release\.py select/);
  assert.match(pages,/check_access\.mjs/);
  assert.match(pages,/--no-bundle/);
  assert.doesNotMatch(pages,/pnpm (install|build)|npm run build|docker build/);
  const selection=await readFile(root+'scripts/pages/release.py','utf8');
  assert.match(selection,/273175456/);
  assert.match(selection,/permission.*admin/);
  assert.match(selection,/ci_run_attempt/);
  assert.match(selection,/source_commit/);
  for(const yaml of [ci,azure,pages]) for(const match of yaml.matchAll(/uses: ([^\s#]+)/g)) assert.ok(match[1].startsWith('./')||/@[0-9a-f]{40}$/.test(match[1]),match[1]);
  assert.match(ci,/pnpm install --frozen-lockfile/);
  assert.match(azure,/azure-cli==2\.90\.0/);
  assert.match(azure,/AZURE_EXTENSION_USE_DYNAMIC_INSTALL: 'no'/);
  assert.match(azure,/AZURE_EXTENSION_DIR=/);
  assert.match(azure,/tooling\.get\('extensions', \{\}\) == \{\}/);
  assert.match(azure,/verify-control-app\.py/);
  const revisionReads=azure.split('\n').filter(line=>line.includes('az containerapp revision list'));
  assert.equal(revisionReads.length,3);
  for(const line of revisionReads) assert.match(line,/revision list --all /);
  assert.match(azure,/CONTROL_CPU_BOOTSTRAP_GATES_VERIFIED/);
  assert.match(azure,/CONTROL_PROVIDER_GATES_VERIFIED/);
});

test('CPU release owner/admin and trusted-main qualification fails closed',()=>{
  const result=spawnSync('python3',['-B','-m','unittest','discover','-s',root+'infra/azure','-p','test_qualify_release.py','-v'],{encoding:'utf8'});
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.match(result.stderr,/Ran 11 tests/);
});

test('CPU Python dependencies are fully pinned and hash-enforced without replacing original input',async()=>{
  const [docker,lock,input]=await Promise.all(['services/control-plane/Dockerfile','services/control-plane/scripts/requirements-reference-analysis.lock','services/control-plane/scripts/requirements-reference-analysis.txt'].map(p=>readFile(root+p,'utf8')));
  assert.match(docker,/--require-hashes --only-binary=:all:/);
  assert.match(input,/librosa==1\.0\.0/);assert.match(input,/PyMuPDF==1\.27\.2\.3/);
  const packages=lock.split(/\n(?=[a-zA-Z0-9_-]+==)/).filter(block=>/^[a-zA-Z0-9_-]+==/.test(block));
  assert.equal(packages.length,27);
  for(const block of packages) assert.match(block,/--hash=sha256:[0-9a-f]{64}/);
});

test('CPU bootstrap and provider enable gates are distinct and fail closed',()=>{
  assert.equal(render({DEPLOY_MODE:'bootstrap',CONTROL_PROVIDER_DISPATCH_ENABLED:'false'}).status,0);
  for(const value of ['','TRUE','1','yes',' false ','0']) assert.notEqual(render({CONTROL_PROVIDER_DISPATCH_ENABLED:value}).status,0,value);
  assert.notEqual(render({CONTROL_PROVIDER_DISPATCH_ENABLED:'true',CONTROL_PROVIDER_GATES_VERIFIED:''}).status,0);
  assert.notEqual(render({DEPLOY_MODE:'bootstrap',CONTROL_PROVIDER_DISPATCH_ENABLED:'true',CONTROL_PROVIDER_GATES_VERIFIED:'true'}).status,0);
  const enabled=render({DEPLOY_MODE:'update',CONTROL_PROVIDER_DISPATCH_ENABLED:'true',CONTROL_PROVIDER_GATES_VERIFIED:'true'});
  assert.equal(enabled.status,0,enabled.stderr);
  for(const container of JSON.parse(enabled.stdout).properties.template.containers) assert.equal(container.env.find(e=>e.name==='CONTROL_PROVIDER_DISPATCH_ENABLED').value,'true');
  assert.notEqual(render({CONTROL_AZURE_IDENTITY_RESOURCE_ID:env.CONTROL_AZURE_IDENTITY_RESOURCE_ID.replace(/\/id-serviceroad-daw-runtime-wus3$/,'/id-serviceroad-yue2-cpu-wus3')}).status,0);
});

test('Azure identity separation is case insensitive and rejects both protected existing identities',()=>{
  for(const name of ['ID-SERVICEROAD-MUSIC-PULL','Id-ServiceRoad-Music-Pull','ID-SERVICEROAD-YUE2-CPU-WUS3']) {
    const result=render({CONTROL_AZURE_IDENTITY_RESOURCE_ID:env.CONTROL_AZURE_IDENTITY_RESOURCE_ID.replace(/\/id-serviceroad-daw-runtime-wus3$/,`/${name}`)});
    assert.notEqual(result.status,0,name);
  }
});

test('release qualification checks resources, probes, registry, effective revisions, identities and residual replicas',async()=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'cpu-qualification-'));
  const wanted=JSON.parse(render({}).stdout);
  const name='ca-serviceroad-control-api--unit';
  const fixture=()=>{
    const app=structuredClone(wanted);
    Object.assign(app.properties,{provisioningState:'Succeeded',runningStatus:'Running',latestRevisionName:name,latestReadyRevisionName:name});
    return {app,revisions:[{name,properties:{active:true,provisioningState:'Provisioned',healthState:'Healthy',runningState:'Running',replicas:1,template:structuredClone(wanted.properties.template)}}],replicas:{[name]:[{name:'unit-replica',properties:{runningState:'Running',containers:wanted.properties.template.containers.map(c=>({name:c.name,ready:true,started:true,runningState:'Running',restartCount:0}))}}]}};
  };
  async function execute(script,state,qualification=true,sharedGpuSlots={}){
    const transcriptionState={schemaVersion:1,observedAt:new Date().toISOString(),storageAccount:'<storage-account>',storageContainer:'service-road-assets',admission:{state:'absent',readVerified:true},jobs:{},sharedGpuSlots};
    const objects=qualification?[state.app,state.revisions,wanted,state.replicas]:[state.app,state.revisions,state.replicas,transcriptionState,wanted];
    const paths=objects.map((_,index)=>join(dir,`${index}.json`));
    await Promise.all(objects.map((object,index)=>writeFile(paths[index],JSON.stringify(object))));
    return spawnSync('python3',[root+'infra/azure/'+script,...paths],{encoding:'utf8'});
  }
  try{
    const good=await execute('verify-control-app.py',fixture());assert.equal(good.status,0,good.stderr);
    const mutations=[
      state=>state.app.identity.userAssignedIdentities['/extra/identity']={},
      state=>state.app.identity.type='SystemAssigned, UserAssigned',
      state=>state.app.properties.configuration.identitySettings.push(state.app.properties.configuration.identitySettings[0]),
      state=>state.app.properties.latestReadyRevisionName='old',
      state=>state.app.properties.provisioningState='InProgress',
      state=>state.revisions.push({...structuredClone(state.revisions[0]),name:'ca-serviceroad-control-api--old'}),
      state=>state.revisions[0].properties.template.containers[1].env.find(e=>e.name==='CONTROL_PROVIDER_DISPATCH_ENABLED').value='true',
      state=>state.revisions[0].properties.template.containers[0].image='wrong',
      state=>state.replicas[name]=[],
      state=>{state.revisions.push({name:'ca-serviceroad-control-api--old',properties:{active:false}});state.replicas['ca-serviceroad-control-api--old']=[{name:'stopping'}];}
    ];
    for(const [index,mutate] of mutations.entries()){const state=fixture();mutate(state);assert.notEqual((await execute('verify-control-app.py',state)).status,0,`mutation ${index}`);}
    // Check each container in both readbacks: app configuration alone is not
    // proof that the active revision has the reviewed resource/health settings.
    for(const location of ['app','revision']){
      const containers=state=>location==='app'?state.app.properties.template.containers:state.revisions[0].properties.template.containers;
      for(const index of [0,1]){
        const resourceMutations=[
          ['changed CPU',c=>c.resources.cpu=2],
          ['boolean CPU',c=>c.resources.cpu=true],
          ['string CPU',c=>c.resources.cpu='1'],
          ['missing CPU',c=>delete c.resources.cpu],
          ['changed memory',c=>c.resources.memory='4Gi'],
          ['changed memory unit',c=>c.resources.memory='2Mi'],
          ['missing memory',c=>delete c.resources.memory],
          ['missing resources',c=>delete c.resources]
        ];
        for(const [label,mutate] of resourceMutations){
          const state=fixture();mutate(containers(state)[index]);
          const result=await execute('verify-control-app.py',state);
          assert.notEqual(result.status,0,`${location} container ${index}: ${label}`);
        }
      }
      const probeMutations=[
        ['missing API probes',cs=>delete cs[0].probes],
        ['missing readiness probe',cs=>cs[0].probes.pop()],
        ['duplicate probe type',cs=>cs[0].probes.push(structuredClone(cs[0].probes[0]))],
        ['changed probe type',cs=>cs[0].probes[0].type='Other'],
        ['changed TCP port',cs=>cs[0].probes[0].tcpSocket.port=8788],
        ['changed TCP host',cs=>cs[0].probes[0].tcpSocket.host='different.invalid'],
        ['HTTP instead of TCP',cs=>{delete cs[0].probes[0].tcpSocket;cs[0].probes[0].httpGet={port:8787,path:'/health'};}],
        ['changed initial delay',cs=>cs[0].probes[0].initialDelaySeconds=6],
        ['changed period',cs=>cs[0].probes[0].periodSeconds=11],
        ['changed failure threshold',cs=>cs[0].probes[0].failureThreshold=4],
        ['changed success threshold',cs=>cs[0].probes[2].successThreshold=2],
        ['changed timeout',cs=>cs[0].probes[0].timeoutSeconds=2],
        ['boolean timeout',cs=>cs[0].probes[0].timeoutSeconds=true],
        ['added termination override',cs=>cs[0].probes[0].terminationGracePeriodSeconds=0],
        ['unexpected probe field',cs=>cs[0].probes[0].unexpected='configured'],
        ['unexpected worker probe',cs=>cs[1].probes=[structuredClone(cs[0].probes[0])]]
      ];
      for(const [label,mutate] of probeMutations){
        const state=fixture();mutate(containers(state));
        assert.notEqual((await execute('verify-control-app.py',state)).status,0,`${location}: ${label}`);
      }
    }
    const registryMutations=[
      ['missing registries',c=>delete c.registries],
      ['empty registries',c=>c.registries=[]],
      ['changed registry server',c=>c.registries[0].server='different.azurecr.io'],
      ['changed pull identity',c=>c.registries[0].identity=env.CONTROL_AZURE_IDENTITY_RESOURCE_ID],
      ['missing pull identity',c=>delete c.registries[0].identity],
      ['added username',c=>c.registries[0].username='unexpected'],
      ['added password reference',c=>c.registries[0].passwordSecretRef='unexpected'],
      ['duplicate registry',c=>c.registries.push(structuredClone(c.registries[0]))],
      ['additional registry',c=>c.registries.push({...c.registries[0],server:'additional.azurecr.io'})],
      ['unexpected registry field',c=>c.registries[0].unexpected='configured']
    ];
    for(const [label,mutate] of registryMutations){
      const state=fixture();mutate(state.app.properties.configuration);
      assert.notEqual((await execute('verify-control-app.py',state)).status,0,label);
    }
    const equivalent=fixture();
    for(const template of [equivalent.app.properties.template,equivalent.revisions[0].properties.template]){
      for(const c of template.containers){c.resources.cpu=1.0;c.resources.memory='2.00Gi';c.resources.ephemeralStorage='4Gi';}
      template.containers[0].probes.reverse();
      for(const p of template.containers[0].probes){
        Object.assign(p,{failureThreshold:3,successThreshold:1,timeoutSeconds:1,httpGet:null,terminationGracePeriodSeconds:null});
        p.tcpSocket.host='';
      }
      template.containers[1].probes=null;
    }
    Object.assign(equivalent.app.properties.configuration.registries[0],{
      server:equivalent.app.properties.configuration.registries[0].server.toUpperCase(),
      identity:equivalent.app.properties.configuration.registries[0].identity.toUpperCase(),
      username:null,passwordSecretRef:''
    });
    const normalized=await execute('verify-control-app.py',equivalent);
    assert.equal(normalized.status,0,normalized.stderr);
    assert.equal((await execute('verify-control-update.py',fixture(),false)).status,0);
    // Enabled features no longer block a release; in-flight GPU work does.
    const enabled=fixture();enabled.revisions[0].properties.template.containers[1].env.find(e=>e.name==='CONTROL_PROVIDER_DISPATCH_ENABLED').value='true';
    assert.equal((await execute('verify-control-update.py',enabled,false)).status,0);
    assert.notEqual((await execute('verify-control-update.py',enabled,false,{'gpu-job-slots/v1/x/admission.json':'owned'})).status,0);
    enabled.app.properties.runningStatus='Stopped';
    assert.notEqual((await execute('verify-control-update.py',enabled,false)).status,0);
    enabled.replicas[name]=[];
    assert.equal((await execute('verify-control-update.py',enabled,false)).status,0);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('bootstrap requires explicit ResourceNotFound rather than any failed Azure read',async()=>{
  const {mkdtemp,writeFile,chmod,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'cpu-bootstrap-'));
  try{
    const az=join(dir,'az');
    for(const [label,code,stderr,okay] of [['absent',3,'ERROR: (ResourceNotFound) not found',true],['existing',0,'',false],['denied',1,'ERROR: (AuthorizationFailed) denied',false],['network',1,'network timeout',false],['missing-group',3,'ERROR: (ResourceGroupNotFound) not found',false]]){
      await writeFile(az,`#!/bin/sh\nprintf '%s\\n' '${stderr}' >&2\nexit ${code}\n`);await chmod(az,0o700);
      const result=spawnSync('python3',[root+'infra/azure/assert-control-absent.py'],{env:{...process.env,PATH:dir+':'+process.env.PATH},encoding:'utf8'});
      assert.equal(result.status===0,okay,label);
    }
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('sampled, publication and capture runtime grant proposals are narrowly scoped and match metadata verification',async()=>{
  const plan=JSON.parse(await readFile(root+'infra/azure/permission-plan.v1.json','utf8'));
  const grants=plan.sql.objectPermissions;
  for(const table of ['dbo.SongPartPerformances','dbo.SongPartPerformanceAttempts']) assert.deepEqual(grants[table],['SELECT','INSERT','UPDATE']);
  for(const table of ['dbo.SongPlanPublications','dbo.SongRecordingCaptures']) assert.deepEqual(grants[table],['SELECT','INSERT']);
  const count=1+Object.values(grants).reduce((n,p)=>n+p.length,0);
  assert.equal(count,87);
  const verifier=await readFile(root+'infra/azure/access/verify-runtime-grants.sql','utf8');
  const entries=[...verifier.matchAll(/\(N'(dbo\.[A-Za-z0-9_]+)', ([01])\)/g)];
  assert.equal(entries.length,Object.keys(grants).length);
  for(const [,table,updates] of entries) assert.deepEqual(grants[table],updates==='1'?['SELECT','INSERT','UPDATE']:['SELECT','INSERT']);
  assert.match(verifier,/expected_permission_count=87 AND actual_permission_count=87/);
  for(const denied of ['DELETE','ALTER','CREATE TABLE','CONTROL','db_owner','SchemaMigrations']) assert.ok(plan.sql.noPermissions.includes(denied));
});

test('source-owned runtime packaging excludes legacy stock banks and CI audio diagnostics',async()=>{
 const docker=await readFile(root+'services/control-plane/Dockerfile','utf8');
 assert.doesNotMatch(docker,/^FROM .* AS instrument-assets|^COPY --from=instrument-assets|build-sampled-bundle\.py/m);
 assert.match(docker,/build-source-sample-catalog\.mjs --root/);
 const catalog=await readFile(root+'services/control-plane/scripts/build-source-sample-catalog.mjs','utf8');
 assert.match(catalog,/profiles:\[\]/);assert.match(catalog,/stockBanksInstalled:false/);
 assert.match(catalog,/sourceRuntime:'pinned_not_qualified'/);assert.match(catalog,/sourceAudition:'required_per_source'/);
 const legacy=await readFile(root+'services/control-plane/Dockerfile.legacy-instrument-assets','utf8');
 assert.match(legacy,/AS instrument-assets/);assert.match(legacy,/build-sampled-bundle\.py --archives/);
 const ci=await readFile(root+'.github/workflows/ci.yml','utf8');
 assert.doesNotMatch(ci,/--network none --memory=2g --cpus=1 --entrypoint node|qualify-sampled-bundle/);
 const qualify=await readFile(root+'services/control-plane/scripts/qualify-sampled-bundle.mjs','utf8');
 assert.match(qualify,/repetition<2/);assert.match(qualify,/result.decoded.sha256!==expected/);
 assert.match(qualify,/peakResidentKiB>1900000/);assert.doesNotMatch(qualify,/withDb|persistAsset|fetch\(/);
 const test=spawnSync('python3',['-m','unittest','discover','-s',root+'services/control-plane/scripts','-p','test_sampled_bundle.py'],{encoding:'utf8'});
 assert.equal(test.status,0,test.stdout+test.stderr);assert.match(test.stderr,/Ran 6 tests/);
});

test('source performer activation is explicit, supervised and stays within the existing worker allocation',()=>{
 for(const value of ['TRUE','1','yes',' false '])assert.notEqual(render({CONTROL_PERFORMANCE_DISPATCH_ENABLED:value}).status,0);
 assert.notEqual(render({CONTROL_PERFORMANCE_DISPATCH_ENABLED:'true'}).status,0);
 assert.notEqual(render({DEPLOY_MODE:'bootstrap',CONTROL_PERFORMANCE_DISPATCH_ENABLED:'true',CONTROL_PERFORMANCE_GATES_VERIFIED:'true'}).status,0);
 const result=render({DEPLOY_MODE:'update',CONTROL_PERFORMANCE_DISPATCH_ENABLED:'true',CONTROL_PERFORMANCE_GATES_VERIFIED:'true'});assert.equal(result.status,0,result.stderr);
 const app=JSON.parse(result.stdout),containers=app.properties.template.containers;assert.deepEqual(containers.map(c=>c.name),['control-api','control-worker']);
 const worker=containers[1];assert.deepEqual(worker.command,['node','src/worker.mjs']);
 for(const container of containers){
  assert.deepEqual(container.resources,{cpu:1,memory:'2Gi'});
  const values=Object.fromEntries(container.env.map(e=>[e.name,e.value]));
  assert.equal(values.CONTROL_PERFORMANCE_DISPATCH_ENABLED,'true');
  assert.equal(values.CONTROL_PERFORMANCE_WORKER_MODE,'supervised_single_flight_v1');
  assert.equal(values.CONTROL_PROVIDER_DISPATCH_ENABLED,'false');assert.equal(values.CONTROL_COMPOSER_DISPATCH_ENABLED,'false');
  assert.equal(container.volumeMounts,undefined);
 }
 assert.equal(app.properties.configuration.ingress.targetPort,8787);assert.equal(app.properties.template.volumes,undefined);
 const disabled=JSON.parse(render({CONTROL_PERFORMANCE_DISPATCH_ENABLED:'false'}).stdout);assert.equal(disabled.properties.template.containers.length,2);
 for(const container of disabled.properties.template.containers)assert.equal(container.env.find(e=>e.name==='CONTROL_PERFORMANCE_WORKER_MODE').value,'disabled');
});
