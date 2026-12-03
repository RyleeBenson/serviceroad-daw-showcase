<script lang="ts">
  import SupportDetails from './SupportDetails.svelte';
  import {onDestroy} from 'svelte';
  import {downloadVerifiedWav} from './verified-audio-download.js';
  import type {MusicReference} from '$lib/phase-a-api';
  export let reference:MusicReference;
  export let disabled=false;
  export let onConfirm:(events:unknown[])=>Promise<void>=async()=>{};
  type Reading={kind:string;midi:string;start:string;duration:string;page:number;measure:number;staff:string;ambiguity:string};
  let alive=true,downloading=false,downloadNotice='';
  onDestroy(()=>{alive=false;});
  async function downloadSource(){const original=reference.audioObservationSet;if(!original)return;const expected=original.contentHash;downloading=true;error='';try{await downloadVerifiedWav({id:original.source.originalAssetId,sha256:original.source.originalSha256,contentType:reference.contentType||'audio/wav',byteCount:Number(reference.byteCount),contentUrl:`/control/v1/assets/${original.source.originalAssetId}/content`},`original-${original.source.originalAssetId}.wav`,{isCurrent:()=>alive&&reference.audioObservationSet?.contentHash===expected});if(alive&&reference.audioObservationSet?.contentHash===expected)downloadNotice='Original WAV bytes verified against the saved hash and byte count.';}catch(cause){if(alive)error=cause instanceof Error?cause.message:'Original download failed.';}finally{if(alive)downloading=false;}}
  let received='',readings:Reading[]=[],accepted=false,error='';
  $: observations=reference.audioObservationSet;
  $: analysis=reference.analysis as any;
  $: symbolic=reference.symbolic as any;
  $: if(received!==reference.id){received=reference.id;accepted=false;readings=(analysis?.pages || []).flatMap((page:any)=>(page.extraction?.measures || []).flatMap((m:any)=>m.events.map((e:any)=>({kind:e.kind,midi:e.kind==='chord'?(e.midiPitches || []).join(','):e.midi==null?'':String(e.midi),start:'',duration:`${Number(e.durationWholeNotes.numerator)*4}/${e.durationWholeNotes.denominator}`,page:m.pageNumber || page.extraction.pageNumber,measure:m.measureNumber,staff:m.staff,ambiguity:e.ambiguity || m.ambiguity || ''}))));}
  function rational(text:string){const match=/^(\d+)\s*(?:\/\s*(\d+))?$/.exec(text.trim());if(!match)throw new Error('Use an exact beat such as 4 or 1/3.');return {numerator:match[1],denominator:match[2] || '1'};}
  async function confirm(){error='';try{const events=readings.map(r=>({kind:r.kind,...(r.kind==='note'?{midi:Number(r.midi)}:r.kind==='chord'?{midiPitches:r.midi.split(',').map(Number).sort((a,b)=>a-b)}:{}),startQuarterNotes:rational(r.start),durationQuarterNotes:rational(r.duration),sourceLocation:{page:r.page,measure:r.measure,staff:r.staff}}));if(readings.some(r=>r.kind!=='rest'&&!r.midi.trim()))throw new Error('Resolve every pitch before confirming exact notes.');await onConfirm(events);}catch(e){error=e instanceof Error?e.message:'The readings could not be saved.';}}
</script>
{#if observations}
  <section aria-label="Source-grounded musical observations">
    <p>Listening notes · {['offline_mocked_unqualified','external_fixture_unqualified','app_native_fixture_unqualified'].includes(observations.qualification) ? 'Offline fixture, not live musical qualification' : observations.qualification === 'external_native_receipt_musically_unqualified' ? 'Imported audio interpretation; needs your musical review' : observations.qualification === 'app_native_receipt_musically_unqualified' ? 'AI audio interpretation; needs your musical review' : 'Needs musical review'}</p>
    <audio aria-label="Selected original source window" controls preload="none" src={`/control/v1/assets/${observations.source.originalAssetId}/content#t=${Number(observations.source.selectedSamples.startSample)/observations.source.sampleRateHz},${Number(observations.source.selectedSamples.endSample)/observations.source.sampleRateHz}`}><track kind="captions" /></audio>
    {#if reference.contentType==='audio/wav'&&Number(reference.byteCount)>0}<button disabled={disabled||downloading} onclick={()=>void downloadSource()}>Download verified original WAV</button>{/if}
    {#if downloadNotice}<p role="status">{downloadNotice}</p>{/if}
    <p>Timings and possible roles are estimates. No exact notes or isolated stems are established.</p>
    {#each observations.observations as item(item.id)}
      <article><strong>{item.category}</strong><p>{item.description}</p><p>Source time estimate {item.sourceTimeEstimate.startSeconds.toFixed(2)}–{item.sourceTimeEstimate.endSeconds.toFixed(2)} s · tolerance {item.timingToleranceMs} ms. Confidence {item.confidence.value===null?'unknown':`${Math.round(item.confidence.value*100)}% (uncalibrated)`}.</p>{#if item.alternatives.length}<p>Other readings: {item.alternatives.join('; ')}</p>{/if}</article>
    {/each}
    {#each observations.components as component(component.id)}<p>{component.observedSound} · possible roles: {component.possibleRoles.join(', ')} · pitch {component.pitchStatus}. {component.uncertainty.join(' ')}</p>{/each}
    {#if observations.coverage.truncation}<p role="status">Some of the selected window was not interpreted. Uncovered ranges remain in its saved evidence.</p>{/if}
    <p>Correct the guidance below before confirming it. The original findings stay saved.</p>
    <SupportDetails label="Support details · source"><p>Exact source window: frames {observations.source.selectedSamples.startSample}–{observations.source.selectedSamples.endSample} at {observations.source.sampleRateHz} Hz.</p><p>Original SHA-256: {observations.source.originalSha256}</p><p>Prepared WAV SHA-256: {observations.preparation.preparedSha256}</p>
    {#if observations.execution?.origin==='external_qualification'}<p>External qualification attempt {observations.execution.attemptId}. This import did not dispatch a provider request.</p><p>Provider completion: {observations.execution.finishedAt}. Imported association: {observations.execution.importAssociation?.importedAt}.</p>{/if}
    </SupportDetails>
  </section>
{/if}
{#if analysis?.tempoGuidance}
  <p>Beat candidate: {analysis.tempoGuidance.estimatedQuarterBpm ?? 'unresolved'} BPM. This is guidance to review.</p>
  <p>{analysis.tempoGuidance.beatTimes?.length || 0} beat candidates · {analysis.onsetGuidance?.times?.length || 0} onset candidates</p>
  <p>Pitch-class salience: {analysis.chromaGuidance?.pitchClasses?.map((p:any)=>`${p.name} ${(p.salience*100).toFixed(1)}%`).join(' · ')}</p>
  <p>Energy RMS: quiet {analysis.energyGuidance?.rmsPercentiles?.p10}, typical {analysis.energyGuidance?.rmsPercentiles?.p50}, strong {analysis.energyGuidance?.rmsPercentiles?.p90}.</p>
  {#each analysis.warnings || [] as warning}<p>{warning.message}</p>{/each}
{:else if readings.length}
  <p>Compare these readings with the original score. Set each note’s position from the beginning of the source in quarter-note beats; page positions alone do not establish musical time.</p>
  <div class="readings"><table><thead><tr><th>Location</th><th>Kind</th><th>MIDI pitch(es)</th><th>Source beat</th><th>Duration in beats</th><th>Uncertainty</th></tr></thead><tbody>{#each readings as r}<tr><td>Page {r.page}, measure {r.measure}, {r.staff}</td><td><select bind:value={r.kind}><option>note</option><option>chord</option><option>rest</option></select></td><td><input aria-label="Reviewed MIDI pitches" bind:value={r.midi} disabled={r.kind==='rest'}/></td><td><input aria-label="Reviewed source beat" bind:value={r.start} placeholder="0 or 1/3"/></td><td><input aria-label="Reviewed duration" bind:value={r.duration}/></td><td>{r.ambiguity || 'Review against original'}<button disabled={disabled} onclick={()=>{readings=readings.filter(item=>item!==r);accepted=false;}}>Remove reading</button></td></tr>{/each}</tbody></table></div>
  <label><input type="checkbox" bind:checked={accepted}/>I checked every reading and resolved uncertain notes against the original.</label>
  <button disabled={disabled||!accepted||readings.some(r=>!r.start.trim())} onclick={()=>void confirm()}>Save reviewed exact transcription</button>
{:else if symbolic}<p>Imported {(symbolic.events || symbolic.tracks?.flatMap((t:any)=>t.events || []) || []).length} musical events. The original source and exact timing remain saved.</p>
{:else if analysis}<p>No usable notes were read. Review the original and provide reference notes before using it.</p>{/if}
{#if error}<p role="alert">{error}</p>{/if}
<style>details p{overflow-wrap:anywhere}.readings{overflow:auto}table{border-collapse:collapse;width:100%;font-size:13px}th,td{padding:8px;text-align:left;border-bottom:1px solid #444}input,select,button{color:inherit;background:var(--control-bg,#22232b);border:1px solid #555;border-radius:6px;padding:8px;max-width:140px}label{display:block;margin:12px 0}</style>
