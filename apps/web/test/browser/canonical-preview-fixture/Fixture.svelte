<script lang="ts">
  import CanonicalGeneratedPreview from '../../../src/lib/workspace/CanonicalGeneratedPreview.svelte';
  import source from './source.json';
  import type {CoproducerProposal} from '../../../src/lib/control-api';
  let songId=source.songId,proposal=source.proposal as unknown as CoproducerProposal,currentRevisionId=source.currentRevision.id;
  let handoffs=0,working=false,visible=true;
</script>
<h1>Offline canonical generated audition fixture</h1>
<p>Synthetic API and saved outputs. No provider execution or audio acceptance.</p>
<button onclick={()=>{songId='another-song';proposal={...proposal,id:'another-proposal',songId};}}>Navigate to another Song</button>
<button onclick={()=>currentRevisionId='new-revision'}>Advance saved revision</button>
<button onclick={()=>visible=!visible}>{visible?'Close panel':'Open panel'}</button>
<p data-testid="handoffs">Manual Take handoffs: {handoffs}</p>
<p data-testid="identity">{songId}</p>
{#if visible}<CanonicalGeneratedPreview {songId} {proposal} {currentRevisionId} bind:working onUseCandidateTake={()=>{handoffs++;}}/>{/if}
