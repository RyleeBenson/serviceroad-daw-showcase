<script lang="ts">
  import type {SongPlanRead} from '$lib/control-api';
  import ReviewedPlan from '$lib/workspace/ReviewedPlan.svelte';
  export let initialPlan:SongPlanRead;
  export let keyBySong=false;
  const original=structuredClone(initialPlan);
  let plan=original,songId=initialPlan.songId,open=true,saved=0;
  const advance=(id:string,note:string)=>{plan={...plan,currentRevision:{...plan.currentRevision,id,document:{...plan.currentRevision.document,notes:note}}};};
</script>
<main>
  <h1>Offline saved-plan refresh fixture</h1>
  <p>Actual Svelte component; simulated DOM and API reads, no live persistence or musical qualification.</p>
  <button onclick={()=>advance('33333333-3333-4333-8333-333333333333','Newer local root')}>Adopt newer root</button>
  <button onclick={()=>advance(plan.currentRevision.id,'Replacement root with same revision')}>Replace same revision</button>
  <button onclick={()=>plan=original}>Restore original root</button>
  <button onclick={()=>songId=songId===initialPlan.songId?'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa':initialPlan.songId}>Switch Song</button>
  <button onclick={()=>{songId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';plan={...plan,songId};advance('33333333-3333-4333-8333-333333333333','Next Song root');}}>Navigate to next Song</button>
  <button onclick={()=>open=!open}>{open?'Close reviewed plan':'Reopen reviewed plan'}</button>
  <p data-testid="revision">{plan.currentRevision.id}</p>
  <p data-testid="notes">{plan.currentRevision.document.notes||''}</p>
  <p data-testid="song">{songId}</p>
  <p data-testid="saved-count">{saved}</p>
  {#if open}{#key keyBySong?songId:''}<ReviewedPlan {songId} {plan} onSaved={next=>{plan=next;saved++;}}/>{/key}{/if}
</main>
