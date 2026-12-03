import path from 'node:path';
import {config} from './config.mjs';
import {azureCredential} from './azure-credential.mjs';
import {appendSongPlanRevision,getSongPlanPublication,getSongPlan} from './song-plan-repository.mjs';
import {createProductionStageStore} from './production-stage-store.mjs';
import {createProductionStages} from './production-stage-core.mjs';
import {createProductionStageExecutors,createProductionAudioStageExecutors,finalizeProductionStages} from './production-stage-adapters.mjs';
import {assertProductionStagesInTransaction,assertProductionStageAdmission} from './production-stage-repository.mjs';

import {createMixedProductionStages} from './production-mixed-stages.mjs';

let singleton;
export function configuredProductionStages(){
 if(!singleton){
  const store=createProductionStageStore({production:config.production,rootDirectory:path.resolve(process.env.CONTROL_PRODUCTION_STAGE_SPOOL??'work/production-stages'),storageAccount:config.storageAccount,storageContainer:config.storageContainer,credential:azureCredential()});
  const shared={store,append:appendSongPlanRevision,readPublication:getSongPlanPublication,assertInTransaction:assertProductionStagesInTransaction,admitSource:assertProductionStageAdmission};
  const mixedStages=createMixedProductionStages({...shared,getSongPlan,executors:createProductionAudioStageExecutors({runtime:config})});
  singleton=createProductionStages({...shared,executors:createProductionStageExecutors(),finalize:finalizeProductionStages,mixedStages});
 }
 return singleton;
}
