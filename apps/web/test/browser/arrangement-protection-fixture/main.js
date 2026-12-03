import { hydrate } from 'svelte';
import Fixture from './Fixture.svelte';
const target = document.getElementById('app');
if (!target) throw new Error('Isolated arrangement fixture mount is missing.');
hydrate(Fixture, { target });
/** @type {Window & {__arrangementProtectionHydrated?:boolean}} */ (window).__arrangementProtectionHydrated = true;
