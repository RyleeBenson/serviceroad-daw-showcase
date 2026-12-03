<script lang="ts">
  import NewConversationSurface from '$lib/workspace/newConversationSurface.svelte';
  import {alternativeEditContext,alternativeConversationRequest} from '$lib/workspace/alternative-conversation';
  import type {AlternativeEditTarget} from '$lib/workspace/alternative-conversation';
  import ReinterpretationDrafts from '$lib/workspace/ReinterpretationDrafts.svelte';
  import type {SongPlanRead,CreateCoproducerProposalInput} from '$lib/control-api';
  export let initialPlan:SongPlanRead;
  export let conversation=false;
  let chatTarget:AlternativeEditTarget|null=null,message='',chatRequests:CreateCoproducerProposalInput[]=[];
  $: chatLabel=chatTarget?alternativeEditContext(plan,chatTarget).label:'';
  export let generate:((input:CreateCoproducerProposalInput)=>Promise<void>)|null=null;
  let plan=structuredClone(initialPlan),open=true,dirty=false,working=false,saves=0;
  let generated:CreateCoproducerProposalInput[]=[];
</script>
<button onclick={()=>plan={...plan,songId:plan.songId===initialPlan.songId?'22222222-2222-4222-8222-222222222222':initialPlan.songId}}>Switch Song</button>
<button onclick={()=>open=!open}>{open?'Close alternatives':'Open alternatives'}</button>
<button onclick={()=>plan={...plan,currentRevision:{...plan.currentRevision,id:'newer-revision'}}}>Adopt newer revision</button>
<p data-testid="revision">{plan.currentRevision.id}</p>
<p data-testid="active-score">{plan.currentRevision.document.composition?.schemaVersion===3?plan.currentRevision.document.composition.title:''}</p>
<p data-testid="accepted-recording">{plan.currentRevision.document.arrangement?.clips[0]?.id}</p>
<p data-testid="saves">{saves}</p><p data-testid="dirty">{dirty}</p>
<p data-testid="generated">{JSON.stringify(generated)}</p><p data-testid="chat-requests">{JSON.stringify(chatRequests)}</p>
{#if conversation}<NewConversationSurface contextualReply={true} audioRequestEnabled={true} conversationContextLabel="Active Song" canPropose={true} bind:message alternativeEditLabel={chatLabel} onClearAlternativeEdit={()=>chatTarget=null} onDiscuss={()=>{if(chatTarget){chatRequests=[...chatRequests,alternativeConversationRequest(plan,chatTarget,message)];message='';}}}/>{/if}
{#if open}<ReinterpretationDrafts songId={plan.songId} {plan} chatTargetLocked={!!message.trim()} chatTargetActive={!!chatTarget} onEditInChat={conversation?target=>chatTarget=target:null} bind:dirty bind:working onSaved={next=>{plan=next;saves++;}} onGenerate={async input=>{generated=[...generated,input];if(generate)await generate(input);}}/>{/if}
