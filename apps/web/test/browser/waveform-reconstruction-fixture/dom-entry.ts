import { mount, unmount } from 'svelte';
import DurableAudioWorkbench from '../../../src/lib/workspace/DurableAudioWorkbench.svelte';
export const attachWorkbench = (target: HTMLElement, props: {songId: string; onReconstructionSaved: () => void}) => mount(DurableAudioWorkbench, {target,props});
export const detachWorkbench = (component: ReturnType<typeof attachWorkbench>) => unmount(component);
