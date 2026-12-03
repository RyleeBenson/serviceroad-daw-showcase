import { mount, unmount } from 'svelte';
import Fixture from './Fixture.svelte';
import Status from '../../../src/lib/workspace/ArrangementRenderJobStatus.svelte';
export const attach = (target: HTMLElement) => mount(Fixture, { target });
export const attachStatus = (target: HTMLElement, songId: string) => mount(Status, { target, props: { songId } });
export const detach = (component: Record<string, unknown>) => unmount(component);
