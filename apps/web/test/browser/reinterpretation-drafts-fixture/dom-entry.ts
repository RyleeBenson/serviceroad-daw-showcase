import {mount,unmount} from 'svelte';
import Fixture from './Fixture.svelte';
import type {SongPlanRead,CreateCoproducerProposalInput} from '$lib/control-api';
export const attachFixture=(target:HTMLElement,props:{initialPlan:SongPlanRead;conversation?:boolean;generate?:((input:CreateCoproducerProposalInput)=>Promise<void>)|null})=>mount(Fixture,{target,props});
export const detachFixture=(component:ReturnType<typeof attachFixture>)=>unmount(component);
