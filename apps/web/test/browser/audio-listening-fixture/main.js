import { hydrate } from 'svelte';
import Fixture from './Fixture.svelte';
const target=document.querySelector('#app');
if(!target)throw new Error('Missing fixture root');
hydrate(Fixture,{target});
Object.assign(window,{__audioListeningHydrated:true});
