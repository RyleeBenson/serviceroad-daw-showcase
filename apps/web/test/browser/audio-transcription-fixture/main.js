import {hydrate} from 'svelte';
import Fixture from './Fixture.svelte';
const target=document.getElementById('app');
if(!target)throw new Error('Offline fixture mount was not found.');
hydrate(Fixture,{target});
/** @type {Window & {__transcriptionHydrated?:boolean}} */ (window).__transcriptionHydrated=true;
