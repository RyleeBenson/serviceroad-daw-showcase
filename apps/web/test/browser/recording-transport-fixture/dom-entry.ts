import {mount,unmount} from 'svelte';
import Fixture from './Fixture.svelte';
import type {ArrangementDocument} from '../../../src/lib/control-api';
export {getAudioTransport} from '../../../src/lib/workspace/audio-transport.js';
export const attach=(target:HTMLElement,props:{arrangement:ArrangementDocument,assets:Record<string,unknown>})=>mount(Fixture,{target,props});
export const detach=unmount;
