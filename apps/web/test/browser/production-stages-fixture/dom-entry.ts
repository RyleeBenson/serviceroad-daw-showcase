import { mount, unmount, tick } from 'svelte';
import Fixture from './Fixture.svelte';
export const attachFixture = (target: HTMLElement, props: Record<string, unknown>) => mount(Fixture, { target, props: props as any });
export const detachFixture = (component: ReturnType<typeof mount>) => unmount(component);
export const settleFixture = () => tick();
