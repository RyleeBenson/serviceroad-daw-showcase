import { mount } from 'svelte';
import Fixture from './Fixture.svelte';
const target = document.querySelector('#app');
if (!target) throw new Error('Export fixture target is missing.');
mount(Fixture, { target });
Object.assign(window, { __songExportReady: true });
