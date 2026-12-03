import { mount, unmount, flushSync } from 'svelte';
import SongAudioActions from '../../src/lib/workspace/SongAudioActions.svelte';
export const attachFixture = (target: HTMLElement, props = {}) => mount(SongAudioActions, { target, props });
export const detachFixture = (component: ReturnType<typeof attachFixture>) => unmount(component);
export const settleFixture = () => flushSync();
