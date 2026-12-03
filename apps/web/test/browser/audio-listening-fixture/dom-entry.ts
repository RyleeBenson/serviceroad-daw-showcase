import {mount,unmount} from 'svelte';
import Fixture from './Fixture.svelte';
export const attach=(target:HTMLElement,props={})=>mount(Fixture,{target,props});
export const detach=(component:ReturnType<typeof attach>)=>unmount(component);
