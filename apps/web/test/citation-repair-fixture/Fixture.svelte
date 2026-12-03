<script lang="ts">
  import CitationRepairAction from '$lib/workspace/CitationRepairAction.svelte';
  import ReviewedPlan from '$lib/workspace/ReviewedPlan.svelte';
  import type {CompositionRun} from '$lib/phase-a-api';
  import type {SongPlanRead} from '$lib/control-api';
  export let initialRun:CompositionRun;
  export let nextRun:CompositionRun;
  export let initialSongId:string;
  export let baseRevisionId:string;
  export let reviewId:string;
  export let wholePlan:SongPlanRead|null=null;
  export let inferenceEnabled=true;
  let run=initialRun,songId=initialSongId,open=true,disabled=false,working=false,updates=0,refreshes=0;
</script>
<button onclick={()=>run=run.id===initialRun.id?nextRun:initialRun}>Switch run</button>
<button onclick={()=>run=structuredClone(run)}>Replace identical run</button>
<button onclick={()=>songId=songId===initialSongId?'second-song':initialSongId}>Switch Song</button>
<button onclick={()=>open=!open}>{open?'Close action':'Open action'}</button>
<button onclick={()=>disabled=!disabled}>Toggle blocking action</button>
<button onclick={()=>inferenceEnabled=!inferenceEnabled}>Toggle inference</button>
<button onclick={()=>reviewId=reviewId==='review'?'changed-review':'review'}>Switch approval</button>
<p data-testid="updates">{updates}</p><p data-testid="refreshes">{refreshes}</p><p data-testid="working">{working}</p>
{#if open}
  {#if wholePlan}<ReviewedPlan {songId} plan={wholePlan}/>
  {:else}<CitationRepairAction {songId} {run} {baseRevisionId} {reviewId} {disabled} {inferenceEnabled} bind:working onUpdated={()=>updates++} onRefresh={()=>{refreshes++;}}/>{/if}
{/if}
