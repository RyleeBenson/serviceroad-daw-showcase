import {hydrate} from 'svelte';
import Fixture from './Fixture.svelte';
const target=document.getElementById('app');
if(!target)throw new Error('Stage fixture root missing');
const state=/** @type {Window & {__stageFixturePlan?:import('../../../src/lib/control-api').SongPlanRead,__stageFixtureParent?:boolean}} */(window);
if(!state.__stageFixturePlan)throw new Error('Stage fixture initial Plan missing');
hydrate(Fixture,{target,props:{initialPlan:state.__stageFixturePlan,parentMode:state.__stageFixtureParent??false}});
