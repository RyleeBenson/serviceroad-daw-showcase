import { hydrate } from 'svelte';
import Fixture from './Fixture.svelte';
const target = document.getElementById('app');
if (!target) throw new Error('Recording fixture root missing');
hydrate(Fixture, { target, props: { scope: 'Actual browser capture with generated audio input and local IndexedDB; mocked server persistence; no physical microphone or musical qualification.' } });
Object.assign(window, { __recordingCaptureHydrated: true });
