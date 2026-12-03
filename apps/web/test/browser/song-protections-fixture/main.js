import {hydrate} from 'svelte';
import Fixture from './Fixture.svelte';
const target=document.getElementById('app');
if(!target)throw new Error('Protection fixture root missing');
const state=/** @type {Window & {__protectionPlan?:import('../../../src/lib/control-api').SongPlanRead}} */(window);
if(!state.__protectionPlan)throw new Error('Protection fixture plan missing');
hydrate(Fixture,{target,props:{initialPlan:state.__protectionPlan}});
