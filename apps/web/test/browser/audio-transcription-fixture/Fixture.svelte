<script lang="ts">
  import type {TranscriptionReference} from '../../../src/lib/audio-transcription-api';
  import type {SongPlanRead} from '../../../src/lib/control-api';
  import AudioTranscription from '../../../src/lib/workspace/AudioTranscription.svelte';
  let songId='AB765142-41F6-42B6-8276-A2608F63011F',baseRevisionId='fixture-revision-1';
  const source=(suffix='a'):TranscriptionReference=>({id:suffix==='a'?'BB765142-41F6-42B6-8276-A2608F63011F':`fixture-reference-${suffix}`,kind:'audio',intendedRole:'motif',contentHash:suffix.repeat(64),assetId:`original-${suffix}`,sampleRateHz:48000,startSample:48000,endSample:144000,reviewState:'needs_review'});
  let reference=source(),saved=0,working=false,hasUnsavedChanges=false;
  async function onSaved(result:{reference:TranscriptionReference;plan?:SongPlanRead}){reference=result.reference;baseRevisionId=result.plan?.currentRevision.id||baseRevisionId;saved++;}
  function navigate(){songId='fixture-song-b';baseRevisionId='fixture-revision-b';reference=source('b');}
</script>
<h1>Offline transcription component fixture</h1>
<p>Synthetic source selection: 1–3 seconds, original retained. No real audio inference.</p>
<p data-testid="identity">{songId} / {reference.id} / {baseRevisionId}</p>
<button onclick={navigate}>Navigate to another Song</button>
<button onclick={()=>baseRevisionId='fixture-revision-new'}>Advance saved revision</button>
<p data-testid="saves">Saved callbacks: {saved}</p>
<p data-testid="navigation-state">{working?'working':hasUnsavedChanges?'unsaved correction':'clean'}</p>
<AudioTranscription {songId} {baseRevisionId} {reference} {onSaved} bind:working bind:hasUnsavedChanges/>
