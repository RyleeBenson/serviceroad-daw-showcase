import {mount,unmount} from 'svelte';
import Fixture from './Fixture.svelte';
export const attach=(target:HTMLElement)=>mount(Fixture,{target});
export const detach=unmount;
