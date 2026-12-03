import {mount,unmount} from 'svelte';
import Fixture from './Fixture.svelte';
export const attachFixture=(target:HTMLElement,props:Record<string,unknown>)=>mount(Fixture,{target,props:props as never});
export const detachFixture=(component:ReturnType<typeof attachFixture>)=>unmount(component);
