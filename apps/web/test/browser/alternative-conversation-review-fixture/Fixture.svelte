<script lang="ts">
  import ReviewedPlan from '$lib/workspace/ReviewedPlan.svelte';
  import {appliedAlternativeSelection} from '$lib/workspace/alternative-conversation';
  import type {SongPlanRead,ReinterpretationDraftSelection} from '$lib/control-api';
  export let initialPlan:SongPlanRead;
  export let initialSelection:ReinterpretationDraftSelection;
  let plan=structuredClone(initialPlan),selection={...initialSelection},saved=false;
</script>
<p data-testid="selection">{JSON.stringify(selection)}</p>
<p data-testid="saved">{JSON.stringify(saved?plan:null)}</p>
{#if !saved}<ReviewedPlan songId={plan.songId} {plan} bind:alternativeSelection={selection}
 onSaved={next=>{plan=next;saved=true;}}
 onAlternativeApplied={(proposal,next)=>{selection=appliedAlternativeSelection(proposal,next,selection)??selection;}}/>{/if}
