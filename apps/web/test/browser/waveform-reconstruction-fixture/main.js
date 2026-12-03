import { hydrate } from 'svelte';
import Fixture from './Fixture.svelte';
const target = document.getElementById('app');
if (!target) throw new Error('Fixture root missing');
hydrate(Fixture, {target, props: {fixtureMode: document.documentElement.dataset.fixtureMode || 'unknown'}});
