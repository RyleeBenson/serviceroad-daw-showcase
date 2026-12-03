import {hydrate} from 'svelte';
import Fixture from './Fixture.svelte';
const target=document.getElementById('app');
if(!target)throw new Error('Offline canonical fixture mount was not found.');
hydrate(Fixture,{target});
/** @type {Window & {__canonicalHydrated?:boolean}} */ (window).__canonicalHydrated=true;
