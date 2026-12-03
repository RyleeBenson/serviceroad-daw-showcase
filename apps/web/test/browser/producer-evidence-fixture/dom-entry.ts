import { mount, unmount } from 'svelte';
import Fixture from './Fixture.svelte';
export const attachFixture = (target: HTMLElement, props = {}) => mount(Fixture, {target, props});
export const detachFixture = (component: ReturnType<typeof attachFixture>) => unmount(component);
