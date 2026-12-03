import { mount } from 'svelte';
import Fixture from './Fixture.svelte';
const target=document.getElementById('app');
if(!target)throw new Error('Audio transform fixture target missing.');
mount(Fixture, { target });
Object.assign(window, { __audioTransformReady: true });
