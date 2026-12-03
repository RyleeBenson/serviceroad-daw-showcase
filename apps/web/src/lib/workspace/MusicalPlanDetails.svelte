<script lang="ts">
  import SharedSectionEditor from './SharedSectionEditor.svelte';
  import {sharedSectionFields} from '$lib/musical-plan-sections';
  import type { MusicalPlan } from '$lib/phase-a-api';
  import { formatRationalBeat, parseRationalBeat, type RationalBeat } from '$lib/composition-v3';

  export let musicalPlan: MusicalPlan;
  export let disabled = false;
  export let dirty=false;
  export let onChange: (plan: MusicalPlan) => void = () => {};

  type Q = { n: bigint; d: bigint };
  let error = '';

  const abs = (value: bigint) => value < 0n ? -value : value;
  function gcd(left: bigint, right: bigint): bigint {
    let a = abs(left), b = abs(right);
    while (b) [a, b] = [b, a % b];
    return a || 1n;
  }
  function q(n: bigint, d: bigint = 1n): Q {
    if (!d) throw new Error('A beat denominator cannot be zero.');
    if (d < 0n) { n = -n; d = -d; }
    const divisor = gcd(n, d);
    return { n: n / divisor, d: d / divisor };
  }
  function fromBeat(value: RationalBeat): Q {
    if (!Number.isSafeInteger(value?.n) || !Number.isSafeInteger(value?.d) || value.d <= 0) throw new Error('Use a safe exact beat such as 8 or 3/2.');
    return q(BigInt(value.n), BigInt(value.d));
  }
  function toBeat(value: Q): RationalBeat {
    const reduced = q(value.n, value.d);
    const n = Number(reduced.n), d = Number(reduced.d);
    if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d)) throw new Error('This beat exceeds the exact storage range.');
    return { n, d };
  }
  const addQ = (a: Q, b: Q) => q(a.n * b.d + b.n * a.d, a.d * b.d);
  const subQ = (a: Q, b: Q) => q(a.n * b.d - b.n * a.d, a.d * b.d);
  const mulQ = (a: Q, b: Q) => q(a.n * b.n, a.d * b.d);
  const divQ = (a: Q, b: Q) => q(a.n * b.d, a.d * b.n);
  const cmpQ = (a: Q, b: Q) => a.n * b.d < b.n * a.d ? -1 : a.n * b.d > b.n * a.d ? 1 : 0;
  const maxQ = (a: Q, b: Q) => cmpQ(a, b) >= 0 ? a : b;
  const minQ = (a: Q, b: Q) => cmpQ(a, b) <= 0 ? a : b;
  const zero: Q = { n: 0n, d: 1n };
  const sixty: Q = { n: 60n, d: 1n };
  const beatNumber = (value: RationalBeat) => Number(value.n) / value.d;

  function decimalRational(raw: string, label: string): Q {
    const text = raw.trim();
    const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
    if (!match) throw new Error(`${label} must be a positive decimal number.`);
    const fraction = match[2] ?? '';
    const denominator = 10n ** BigInt(fraction.length);
    const numerator = BigInt(`${match[1]}${fraction}`);
    if (numerator <= 0n) throw new Error(`${label} must be greater than zero.`);
    return q(numerator, denominator);
  }

  function endBeat(plan: MusicalPlan): Q {
    return plan.occurrences.reduce((cursor, occurrence) => addQ(cursor, fromBeat(occurrence.durationBeats)), zero);
  }
  function reflow(plan: MusicalPlan) {
    let cursor = zero;
    for (const occurrence of plan.occurrences) {
      occurrence.startBeat = toBeat(cursor);
      cursor = addQ(cursor, fromBeat(occurrence.durationBeats));
    }
  }
  function sortedTempo(plan: MusicalPlan) {
    return [...plan.tempoMap].sort((left, right) => cmpQ(fromBeat(left.atBeat), fromBeat(right.atBeat)));
  }
  function sortedMeter(plan: MusicalPlan) {
    return [...plan.meterMap].sort((left, right) => cmpQ(fromBeat(left.atBeat), fromBeat(right.atBeat)));
  }
  function secondsThrough(plan: MusicalPlan, stopAt: Q): Q {
    const points = sortedTempo(plan);
    if (!points.length) return zero;
    let seconds = zero;
    for (let index = 0; index < points.length; index += 1) {
      const start = index === 0 ? zero : fromBeat(points[index].atBeat);
      if (cmpQ(stopAt, start) <= 0) break;
      const next = index + 1 < points.length ? fromBeat(points[index + 1].atBeat) : stopAt;
      const finish = minQ(stopAt, next);
      if (cmpQ(finish, start) <= 0) continue;
      const bpm = decimalRational(String(points[index].bpm), 'Tempo');
      seconds = addQ(seconds, divQ(mulQ(subQ(finish, start), sixty), bpm));
      if (cmpQ(stopAt, finish) <= 0) break;
    }
    return seconds;
  }
  function calculatedSeconds(plan: MusicalPlan): number {
    try {
      const total = endBeat(plan);
      const points = sortedTempo(plan);
      if (!points.length) return 0;
      let seconds = zero;
      for (let index = 0; index < points.length; index += 1) {
        const start = index === 0 ? zero : fromBeat(points[index].atBeat);
        if (cmpQ(start, total) >= 0) continue;
        const next = index + 1 < points.length ? fromBeat(points[index + 1].atBeat) : total;
        const finish = minQ(total, next);
        if (cmpQ(finish, start) <= 0) continue;
        seconds = addQ(seconds, divQ(mulQ(subQ(finish, start), sixty), decimalRational(String(points[index].bpm), 'Tempo')));
      }
      return Number(seconds.n) / Number(seconds.d);
    } catch {
      return 0;
    }
  }
  function commit(change: (next: MusicalPlan) => void, { updateDuration = false, normalizeTimeline = false } = {}) {
    if (disabled) return;
    try {
      const next = structuredClone(musicalPlan);
      change(next);
      for(const occurrence of next.occurrences){
        if(!occurrence.sectionDefinitionId)continue;
        const previous=musicalPlan.occurrences.find(item=>item.id===occurrence.id),definition=next.sectionDefinitions?.find(item=>item.id===occurrence.sectionDefinitionId);
        for(const field of sharedSectionFields)if(previous&&JSON.stringify(previous[field])!==JSON.stringify(occurrence[field])&&JSON.stringify(definition?.[field])!==JSON.stringify(occurrence[field]))occurrence.sectionOverrides=[...new Set([...(occurrence.sectionOverrides||[]),field])];
      }
      if (normalizeTimeline) reflow(next);
      if (updateDuration) next.durationSeconds = calculatedSeconds(next);
      onChange(next);
      error = '';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'That Plan change could not be saved.';
    }
  }

  function setDurationSeconds(raw: string) {
    if (disabled) return;
    try {
      const target = decimalRational(raw, 'Song length');
      const targetNumber = Number(target.n) / Number(target.d);
      if (targetNumber > 7200) throw new Error('Song length must be no more than two hours.');
      if (!musicalPlan.occurrences.length) throw new Error('Add a section before setting the song length.');
      if (!musicalPlan.tempoMap.length) throw new Error('Add a starting tempo before setting the song length.');

      const next = structuredClone(musicalPlan);
      reflow(next);
      const last = next.occurrences.at(-1)!;
      const lastStart = fromBeat(last.startBeat);
      const finalTempo = sortedTempo(next).at(-1)!;
      const finalTempoBeat = fromBeat(finalTempo.atBeat);
      const tailStart = maxQ(lastStart, finalTempoBeat);
      const prefixSeconds = secondsThrough(next, tailStart);
      const remainingSeconds = subQ(target, prefixSeconds);
      if (cmpQ(remainingSeconds, zero) <= 0) throw new Error('That length is shorter than the existing sections before the final tempo change.');
      const newEnd = addQ(tailStart, divQ(mulQ(remainingSeconds, decimalRational(String(finalTempo.bpm), 'Tempo')), sixty));
      if (cmpQ(newEnd, lastStart) <= 0) throw new Error('The final section must keep a positive length.');
      if (sortedTempo(next).some(point => cmpQ(fromBeat(point.atBeat), newEnd) >= 0)
        || sortedMeter(next).some(point => cmpQ(fromBeat(point.atBeat), newEnd) >= 0)) {
        throw new Error('Move or remove time-map changes that would fall at or after the new ending.');
      }
      const lyricWouldBeCut = next.lyrics.some(lyric => lyric.placements.some(placement => placement.occurrenceId === last.id && cmpQ(fromBeat(placement.endBeat), newEnd) > 0));
      if (lyricWouldBeCut) throw new Error('Move the final section’s lyric placements before shortening the song.');
      const sourceWouldBeCut = next.referenceUses.some(use => use.placements?.some(placement => {
        if (placement.occurrenceId !== last.id) return false;
        const placedEnd = addQ(fromBeat(placement.startBeat), subQ(fromBeat(placement.sourceEndBeat), fromBeat(placement.sourceStartBeat)));
        return cmpQ(placedEnd, newEnd) > 0;
      }));
      if (sourceWouldBeCut) throw new Error('Move the final section’s exact source placements before shortening the song.');
      last.durationBeats = toBeat(subQ(newEnd, lastStart));
      reflow(next);
      next.durationSeconds = targetNumber;
      onChange(next);
      error = '';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'That Song length could not be applied.';
    }
  }

  function setOccurrenceStart(occurrenceId: string, raw: string) {
    commit(next => {
      reflow(next);
      const index = next.occurrences.findIndex(item => item.id === occurrenceId);
      if (index <= 0) throw new Error('The opening section starts at beat 0.');
      const desired = fromBeat(parseRationalBeat(raw, { positive: true }));
      const previousStart = fromBeat(next.occurrences[index - 1].startBeat);
      const precedingDuration = subQ(desired, previousStart);
      if (cmpQ(precedingDuration, zero) <= 0) throw new Error('This start must come after the preceding section begins.');
      next.occurrences[index - 1].durationBeats = toBeat(precedingDuration);
    }, { updateDuration: true, normalizeTimeline: true });
  }

  function setOccurrenceDuration(occurrenceId: string, raw: string) {
    commit(next => {
      const occurrence = next.occurrences.find(item => item.id === occurrenceId);
      if (!occurrence) throw new Error('This section is no longer in the Plan.');
      occurrence.durationBeats = parseRationalBeat(raw, { positive: true });
    }, { updateDuration: true, normalizeTimeline: true });
  }

  function occurrenceHasAnchors(plan: MusicalPlan, occurrenceId: string): string | null {
    if (plan.lyrics.some(lyric => lyric.placements.some(placement => placement.occurrenceId === occurrenceId))) return 'Move or remove this section’s lyric placements first.';
    if (plan.referenceUses.some(use => use.placements?.some(placement => placement.occurrenceId === occurrenceId))) return 'Move or remove this section’s exact reference placements first.';
    return null;
  }

  function moveOccurrence(occurrenceId: string, delta: -1 | 1) {
    commit(next => {
      const index = next.occurrences.findIndex(item => item.id === occurrenceId), destination = index + delta;
      if (index < 0 || destination < 0 || destination >= next.occurrences.length) return;
      [next.occurrences[index], next.occurrences[destination]] = [next.occurrences[destination], next.occurrences[index]];
      next.ending.occurrenceId = next.occurrences.at(-1)!.id;
    }, { updateDuration: true, normalizeTimeline: true });
  }

  function addOccurrence() {
    commit(next => {
      const last = next.occurrences.at(-1);
      if (!last) throw new Error('A Song needs at least one section.');
      const start = addQ(fromBeat(last.startBeat), fromBeat(last.durationBeats));
      const meter = sortedMeter(next).filter(point => cmpQ(fromBeat(point.atBeat), start) <= 0).at(-1) ?? { numerator: 4, denominator: 4 };
      const duration = q(BigInt(meter.numerator * 4 * 4), BigInt(meter.denominator));
      next.occurrences.push({
        id: `occ-${globalThis.crypto.randomUUID()}`,
        name: `Section ${next.occurrences.length + 1}`,
        startBeat: toBeat(start),
        durationBeats: toBeat(duration),
        requiredPartIds: next.parts.filter(part => part.required).map(part => part.id),
        harmonicIntent: 'Develop the harmony for this section.',
        recurringIdeaIds: [],
        transitionIntent: 'Carry the music clearly into the next section.'
      });
      next.ending.occurrenceId = next.occurrences.at(-1)!.id;
    }, { updateDuration: true, normalizeTimeline: true });
  }

  function removeOccurrence(occurrenceId: string) {
    if(musicalPlan.deferredLyrics?.some(item=>item.occurrenceIds.includes(occurrenceId))){error='Resolve or reopen the deferred lyric choice before removing its section.';return;}
    const protectedBy = occurrenceHasAnchors(musicalPlan, occurrenceId);
    if (protectedBy) { error = protectedBy; return; }
    commit(next => {
      if (next.occurrences.length <= 1) throw new Error('A Song must keep at least one section.');
      next.occurrences = next.occurrences.filter(item => item.id !== occurrenceId);
      reflow(next);
      next.ending.occurrenceId = next.occurrences.at(-1)!.id;
    }, { updateDuration: true, normalizeTimeline: true });
  }

  function setRequiredPart(occurrenceId: string, partId: string, checked: boolean) {
    commit(next => {
      const occurrence = next.occurrences.find(item => item.id === occurrenceId);
      if (!occurrence) return;
      const set = new Set(occurrence.requiredPartIds);
      if (checked) set.add(partId); else set.delete(partId);
      occurrence.requiredPartIds = next.parts.filter(part => set.has(part.id)).map(part => part.id);
    });
  }

  function addPart() {
    commit(next => {
      next.parts.push({ id: `part-${globalThis.crypto.randomUUID()}`, name: `Part ${next.parts.length + 1}`, role: 'New musical role', kind: 'pitched', required: false });
    });
  }

  function changePartKind(partId: string, kind: 'pitched' | 'percussion' | 'vocal') {
    if (kind !== 'vocal' && musicalPlan.lyrics.some(lyric => lyric.placements.some(placement => placement.partId === partId))) {
      error = 'Move this part’s lyric placements to a vocal part before changing its kind.';
      return;
    }
    commit(next => {
      const part = next.parts.find(item => item.id === partId);
      if (part) part.kind = kind;
    });
  }

  function removePart(partId: string) {
    if(musicalPlan.sectionDefinitions?.some(item=>item.requiredPartIds.includes(partId))){error='Remove this part from shared section definitions first.';return;}
    if(musicalPlan.deferredLyrics?.length && musicalPlan.parts.find(item=>item.id===partId)?.kind==='vocal' && musicalPlan.parts.filter(item=>item.kind==='vocal').length===1){error='Reopen the deferred lyric choices before removing the last vocal part.';return;}
    const assigned = musicalPlan.occurrences.some(occurrence => occurrence.requiredPartIds.includes(partId));
    const lyricUse = musicalPlan.lyrics.some(lyric => lyric.placements.some(placement => placement.partId === partId));
    const sourceUse = musicalPlan.referenceUses.some(use => use.placements?.some(placement => placement.partId === partId));
    if (assigned || lyricUse || sourceUse) {
      error = 'Remove this part from active sections and move its lyric or exact-reference placements first.';
      return;
    }
    commit(next => {
      next.parts = next.parts.filter(part => part.id !== partId);
    });
  }

  function setPartRequired(partId: string, required: boolean) {
    commit(next => {
      const part = next.parts.find(item => item.id === partId);
      if (!part) return;
      part.required = required;
      if (required && next.occurrences.length && !next.occurrences.some(occurrence => occurrence.requiredPartIds.includes(partId))) {
        next.occurrences[0].requiredPartIds = [...next.occurrences[0].requiredPartIds, partId];
      }
    });
  }

  function addTempoPoint() {
    commit(next => {
      const points = sortedTempo(next), end = endBeat(next), previous = points.at(-1);
      if (!previous) throw new Error('Add the starting tempo first.');
      const previousBeat = fromBeat(previous.atBeat);
      if (cmpQ(end, previousBeat) <= 0) throw new Error('There is no room for another tempo change before the ending.');
      const atBeat = divQ(addQ(previousBeat, end), q(2n));
      if (cmpQ(atBeat, previousBeat) <= 0 || cmpQ(atBeat, end) >= 0) throw new Error('There is no distinct beat for another tempo change.');
      next.tempoMap.push({ atBeat: toBeat(atBeat), bpm: previous.bpm });
      next.tempoMap = sortedTempo(next);
    }, { updateDuration: true });
  }

  function addMeterPoint() {
    commit(next => {
      const points = sortedMeter(next), end = endBeat(next), previous = points.at(-1);
      if (!previous) throw new Error('Add the starting meter first.');
      const bar = q(BigInt(previous.numerator * 4), BigInt(previous.denominator));
      const atBeat = addQ(fromBeat(previous.atBeat), bar);
      if (cmpQ(atBeat, end) >= 0) throw new Error('A full bar in the current meter must fit before the Song ending.');
      next.meterMap.push({ atBeat: toBeat(atBeat), numerator: previous.numerator, denominator: previous.denominator });
      next.meterMap = sortedMeter(next);
    });
  }

  function setMapBeat(kind: 'tempo' | 'meter', index: number, raw: string) {
    commit(next => {
      const points = kind === 'tempo' ? next.tempoMap : next.meterMap;
      if (index === 0) {
        const value = fromBeat(parseRationalBeat(raw, { nonNegative: true }));
        if (cmpQ(value, zero) !== 0) throw new Error('The first time-map entry must remain at beat 0.');
      }
      points[index].atBeat = parseRationalBeat(raw, { nonNegative: true });
      if (kind === 'tempo') next.tempoMap = sortedTempo(next);
      else next.meterMap = sortedMeter(next);
    }, { updateDuration: kind === 'tempo' });
  }

  function setTempo(index: number, raw: string) {
    const bpm = Number(raw);
    if (!Number.isFinite(bpm) || bpm < 10 || bpm > 600) { error = 'Tempo must be a number from 10 to 600 BPM.'; return; }
    commit(next => { next.tempoMap[index].bpm = bpm; }, { updateDuration: true });
  }

  function setMeter(index: number, key: 'numerator' | 'denominator', raw: string) {
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 32 || (key === 'denominator' && ![1, 2, 4, 8, 16, 32].includes(value))) {
      error = key === 'numerator' ? 'Beats per bar must be a whole number from 1 to 32.' : 'Choose a supported note value for the meter denominator.';
      return;
    }
    commit(next => { next.meterMap[index][key] = value; });
  }

  function removeMapPoint(kind: 'tempo' | 'meter', index: number) {
    if (index === 0) { error = 'Keep the opening tempo and meter at beat 0.'; return; }
    commit(next => {
      if (kind === 'tempo') next.tempoMap.splice(index, 1);
      else next.meterMap.splice(index, 1);
    }, { updateDuration: kind === 'tempo' });
  }

  function addMotif() {
    commit(next => next.motifs.push({ id: `motif-${globalThis.crypto.randomUUID()}`, description: 'New recurring idea' }));
  }
  function removeMotif(motifId: string) {
    commit(next => {
      next.motifs = next.motifs.filter(motif => motif.id !== motifId);
      for(const definition of next.sectionDefinitions||[])definition.recurringIdeaIds=definition.recurringIdeaIds.filter(id=>id!==motifId);
      for (const occurrence of next.occurrences) occurrence.recurringIdeaIds = occurrence.recurringIdeaIds.filter(id => id !== motifId);
    });
  }
  function setRecurringIdea(occurrenceId: string, motifId: string, checked: boolean) {
    commit(next => {
      const occurrence = next.occurrences.find(item => item.id === occurrenceId);
      if (!occurrence) return;
      const ids = new Set(occurrence.recurringIdeaIds);
      if (checked) ids.add(motifId); else ids.delete(motifId);
      occurrence.recurringIdeaIds = next.motifs.filter(motif => ids.has(motif.id)).map(motif => motif.id);
    });
  }

  function addLyricPlacement(lyricIndex: number) {
    const vocalPart = musicalPlan.parts.find(part => part.kind === 'vocal');
    const occurrence = musicalPlan.occurrences[0];
    if (!vocalPart || !occurrence) { error = 'Add a vocal part and section before placing lyrics.'; return; }
    commit(next => {
      const lyric = next.lyrics[lyricIndex];
      if (!lyric) return;
      const startBeat = fromBeat(occurrence.startBeat);
      const end = addQ(startBeat, fromBeat(occurrence.durationBeats));
      lyric.placements.push({ occurrenceId: occurrence.id, partId: vocalPart.id, startBeat: toBeat(startBeat), endBeat: toBeat(end), textStart: 0, textEnd: lyric.text.length });
    });
  }

  function editLyricPlacement(lyricIndex: number, placementIndex: number, field: 'startBeat' | 'endBeat', raw: string) {
    commit(next => {
      const placement = next.lyrics[lyricIndex]?.placements[placementIndex];
      if (!placement) return;
      placement[field] = parseRationalBeat(raw, field === 'startBeat' ? { nonNegative: true } : { positive: true });
    });
  }

  function editLyricDestination(lyricIndex: number, placementIndex: number, field: 'occurrenceId' | 'partId', value: string) {
    commit(next => {
      const placement = next.lyrics[lyricIndex]?.placements[placementIndex];
      if (placement) placement[field] = value;
    });
  }

  function editLyricOffset(lyricIndex: number, placementIndex: number, field: 'textStart' | 'textEnd', raw: string) {
    const value = Number(raw), lyric = musicalPlan.lyrics[lyricIndex];
    if (!Number.isSafeInteger(value) || value < 0 || value > (lyric?.text.length ?? 0)) { error = 'Text offsets must be whole character positions within the supplied words.'; return; }
    commit(next => {
      const placement = next.lyrics[lyricIndex]?.placements[placementIndex];
      const text = next.lyrics[lyricIndex]?.text ?? '';
      if (!placement) return;
      if (field === 'textStart' && value >= placement.textEnd) throw new Error('Text start must be before text end.');
      if (field === 'textEnd' && value <= placement.textStart) throw new Error('Text end must be after text start.');
      if (value > text.length) throw new Error('Text offset extends past the preserved lyric.');
      placement[field] = value;
    });
  }

  function removeLyricPlacement(lyricIndex: number, placementIndex: number) {
    commit(next => { next.lyrics[lyricIndex]?.placements.splice(placementIndex, 1); });
  }

  function meterBoundaryIssues(plan: MusicalPlan): string[] {
    const points = sortedMeter(plan), issues: string[] = [];
    for (let index = 1; index < points.length; index += 1) {
      const previous = points[index - 1], current = points[index];
      const bars = divQ(mulQ(subQ(fromBeat(current.atBeat), fromBeat(previous.atBeat)), q(BigInt(previous.denominator))), q(BigInt(previous.numerator * 4)));
      if (bars.d !== 1n) issues.push(`Meter change at beat ${formatRationalBeat(current.atBeat)} is not on a ${previous.numerator}/${previous.denominator} bar line.`);
    }
    return issues;
  }

  $: calculatedDuration = calculatedSeconds(musicalPlan);
  $: totalBeats = (() => { try { return formatRationalBeat(toBeat(endBeat(musicalPlan))); } catch { return 'unavailable'; } })();
  $: timingDiffers = calculatedDuration > 0 && Math.abs(calculatedDuration - musicalPlan.durationSeconds) > Math.max(1, musicalPlan.durationSeconds * 0.02);
  $: meterIssues = meterBoundaryIssues(musicalPlan);
</script>

<section class="plan-details" aria-label="Musical Plan details">
  <header>
    <div><h3>Song form and musical parts</h3><p>Exact beat values stay exact. Moving a section keeps the form connected by changing the preceding section’s length.</p></div>
  </header>

  <div class="top-fields">
    <label>Intended length in seconds
      <input type="number" min="1" max="7200" step="0.1" value={musicalPlan.durationSeconds} disabled={disabled} on:change={event => setDurationSeconds(event.currentTarget.value)} />
    </label>
    <label>Vocal approach
      <textarea rows="2" value={musicalPlan.vocalTreatment} disabled={disabled} on:input={event => commit(next => { next.vocalTreatment = event.currentTarget.value; })}></textarea>
    </label>
    <p class:warning={timingDiffers}>Current timing gives {calculatedDuration.toFixed(1)} seconds over {totalBeats} quarter-note beats. {#if timingDiffers}Adjust section lengths or tempo to match the intended length.{/if}</p>
  </div>

  <SharedSectionEditor {musicalPlan} {disabled} {onChange} bind:dirty />
  <section class="group" aria-label="Musical parts">
    <div class="group-heading"><div><h4>Parts</h4><p>Choose the voices and instruments that carry the Song.</p></div><button type="button" disabled={disabled} on:click={addPart}>Add part</button></div>
    {#each musicalPlan.parts as part (part.id)}
      <article class="part-row">
        <label>Part name<input value={part.name} disabled={disabled} on:input={event => commit(next => { const target = next.parts.find(item => item.id === part.id); if (target) target.name = event.currentTarget.value; })} /></label>
        <label>Musical role<input value={part.role} disabled={disabled} on:input={event => commit(next => { const target = next.parts.find(item => item.id === part.id); if (target) target.role = event.currentTarget.value; })} /></label>
        <label>Sound family<select value={part.kind} disabled={disabled} on:change={event => changePartKind(part.id, event.currentTarget.value as 'pitched' | 'percussion' | 'vocal')}><option value="pitched">Pitched instrument</option><option value="percussion">Percussion</option><option value="vocal">Voice</option></select></label>
        <label class="check"><input type="checkbox" checked={part.required} disabled={disabled} on:change={event => setPartRequired(part.id, event.currentTarget.checked)} />Part belongs in this Song</label>
        <button type="button" class="quiet-button" disabled={disabled || musicalPlan.parts.length <= 1} on:click={() => removePart(part.id)}>Remove part</button>
      </article>
    {/each}
  </section>

  <section class="group" aria-label="Song sections">
    <div class="group-heading"><div><h4>Sections</h4><p>Set the order, exact starts and lengths, active parts, and recurring ideas.</p></div><button type="button" disabled={disabled} on:click={addOccurrence}>Add section</button></div>
    {#each musicalPlan.occurrences as occurrence, index (occurrence.id)}
      <article class="section-row">
        <div class="section-title"><strong>{index + 1}. {occurrence.name}</strong><div class="order-buttons"><button type="button" aria-label={`Move ${occurrence.name} earlier`} disabled={disabled || index === 0} on:click={() => moveOccurrence(occurrence.id, -1)}>Move earlier</button><button type="button" aria-label={`Move ${occurrence.name} later`} disabled={disabled || index === musicalPlan.occurrences.length - 1} on:click={() => moveOccurrence(occurrence.id, 1)}>Move later</button></div></div>
        <div class="field-grid">
          <label>Section name<input value={occurrence.name} disabled={disabled} on:input={event => commit(next => { const target = next.occurrences.find(item => item.id === occurrence.id); if (target) target.name = event.currentTarget.value; })} /></label>
          <label>Starts at beat
            <input inputmode="numeric" value={formatRationalBeat(occurrence.startBeat)} disabled={disabled || index === 0} aria-label={`${occurrence.name} start beat`} on:change={event => setOccurrenceStart(occurrence.id, event.currentTarget.value)} />
          </label>
          <label>Length in beats<input inputmode="numeric" value={formatRationalBeat(occurrence.durationBeats)} disabled={disabled} on:change={event => setOccurrenceDuration(occurrence.id, event.currentTarget.value)} /></label>
        </div>
        <label>Harmony direction<input value={occurrence.harmonicIntent} disabled={disabled} on:input={event => commit(next => { const target = next.occurrences.find(item => item.id === occurrence.id); if (target) target.harmonicIntent = event.currentTarget.value; })} /></label>
        <label>Move into the next section<input value={occurrence.transitionIntent} disabled={disabled} on:input={event => commit(next => { const target = next.occurrences.find(item => item.id === occurrence.id); if (target) target.transitionIntent = event.currentTarget.value; })} /></label>
        <fieldset><legend>Parts heard in this section</legend>
          {#each musicalPlan.parts as part (part.id)}<label class="check"><input type="checkbox" checked={occurrence.requiredPartIds.includes(part.id)} disabled={disabled} on:change={event => setRequiredPart(occurrence.id, part.id, event.currentTarget.checked)} />{part.name}</label>{/each}
        </fieldset>
        {#if musicalPlan.motifs.length}<fieldset><legend>Recurring ideas</legend>
          {#each musicalPlan.motifs as motif (motif.id)}<label class="check"><input type="checkbox" checked={occurrence.recurringIdeaIds.includes(motif.id)} disabled={disabled} on:change={event => setRecurringIdea(occurrence.id, motif.id, event.currentTarget.checked)} />{motif.description}</label>{/each}
        </fieldset>{/if}
        <button type="button" class="quiet-button" disabled={disabled || musicalPlan.occurrences.length <= 1} on:click={() => removeOccurrence(occurrence.id)}>Remove section</button>
      </article>
    {/each}
  </section>

  <section class="group" aria-label="Tempo and meter">
    <div class="group-heading"><div><h4>Tempo and meter</h4><p>Map changes to exact quarter-note beats. The opening values stay at beat 0.</p></div><div class="button-row"><button type="button" disabled={disabled} on:click={addTempoPoint}>Add tempo change</button><button type="button" disabled={disabled} on:click={addMeterPoint}>Add meter change</button></div></div>
    <div class="map-columns">
      <div><h5>Tempo</h5>{#each musicalPlan.tempoMap as point, index (`${point.atBeat.n}/${point.atBeat.d}`)}
        <div class="map-row"><label>From beat<input inputmode="numeric" value={formatRationalBeat(point.atBeat)} disabled={disabled || index === 0} on:change={event => setMapBeat('tempo', index, event.currentTarget.value)} /></label><label>BPM<input type="number" min="10" max="600" step="any" value={point.bpm} disabled={disabled} on:change={event => setTempo(index, event.currentTarget.value)} /></label><button type="button" aria-label="Remove tempo change" disabled={disabled || index === 0} on:click={() => removeMapPoint('tempo', index)}>Remove</button></div>
      {/each}</div>
      <div><h5>Meter</h5>{#each musicalPlan.meterMap as point, index (`${point.atBeat.n}/${point.atBeat.d}`)}
        <div class="map-row"><label>From beat<input inputmode="numeric" value={formatRationalBeat(point.atBeat)} disabled={disabled || index === 0} on:change={event => setMapBeat('meter', index, event.currentTarget.value)} /></label><label>Beats per bar<input type="number" min="1" max="32" step="1" value={point.numerator} disabled={disabled} on:change={event => setMeter(index, 'numerator', event.currentTarget.value)} /></label><label>Beat value<select value={point.denominator} disabled={disabled} on:change={event => setMeter(index, 'denominator', event.currentTarget.value)}>{#each [1, 2, 4, 8, 16, 32] as value}<option value={value}>{value}</option>{/each}</select></label><button type="button" aria-label="Remove meter change" disabled={disabled || index === 0} on:click={() => removeMapPoint('meter', index)}>Remove</button></div>
      {/each}</div>
    </div>
    {#each meterIssues as issue}<p class="warning" role="status">{issue}</p>{/each}
  </section>

  <section class="group" aria-label="Recurring ideas">
    <div class="group-heading"><div><h4>Recurring ideas</h4><p>Give returning melodies, rhythms, textures, or other musical ideas a name.</p></div><button type="button" disabled={disabled} on:click={addMotif}>Add recurring idea</button></div>
    {#each musicalPlan.motifs as motif (motif.id)}
      <div class="motif-row"><label>Idea<input value={motif.description} disabled={disabled} on:input={event => commit(next => { const target = next.motifs.find(item => item.id === motif.id); if (target) target.description = event.currentTarget.value; })} /></label><button type="button" disabled={disabled} on:click={() => removeMotif(motif.id)}>Remove idea</button></div>
    {:else}<p>No recurring ideas yet.</p>{/each}
  </section>

  <section class="group" aria-label="Lyric placements">
    <div class="group-heading"><div><h4>Lyric placements</h4><p>Lyrics, their source, and their hash stay untouched. Place exact character ranges in time.</p></div></div>
    {#each musicalPlan.lyrics as lyric, lyricIndex (`${lyric.referenceId}-${lyric.sha256}`)}
      <article class="lyric-card"><div class="lyric-source"><strong>{lyric.origin === 'supplied' ? 'Supplied lyrics' : 'Requested lyric draft'}</strong><pre>{lyric.text}</pre><small>{lyric.placements.length} placement(s) · source text is read-only</small></div>
        {#each lyric.placements as placement, placementIndex (`${placement.occurrenceId}-${placement.partId}-${placement.textStart}-${placementIndex}`)}
          <div class="placement-row">
            <label>Section<select value={placement.occurrenceId} disabled={disabled} on:change={event => editLyricDestination(lyricIndex, placementIndex, 'occurrenceId', event.currentTarget.value)}>{#each musicalPlan.occurrences as occurrence (occurrence.id)}<option value={occurrence.id}>{occurrence.name}</option>{/each}</select></label>
            <label>Voice<select value={placement.partId} disabled={disabled} on:change={event => editLyricDestination(lyricIndex, placementIndex, 'partId', event.currentTarget.value)}>{#each musicalPlan.parts.filter(part => part.kind === 'vocal') as part (part.id)}<option value={part.id}>{part.name}</option>{/each}</select></label>
            <label>Starts at beat<input inputmode="numeric" value={formatRationalBeat(placement.startBeat)} disabled={disabled} on:change={event => editLyricPlacement(lyricIndex, placementIndex, 'startBeat', event.currentTarget.value)} /></label>
            <label>Ends at beat<input inputmode="numeric" value={formatRationalBeat(placement.endBeat)} disabled={disabled} on:change={event => editLyricPlacement(lyricIndex, placementIndex, 'endBeat', event.currentTarget.value)} /></label>
            <label>First character<input type="number" min="0" max={lyric.text.length} step="1" value={placement.textStart} disabled={disabled} on:change={event => editLyricOffset(lyricIndex, placementIndex, 'textStart', event.currentTarget.value)} /></label>
            <label>End character<input type="number" min="1" max={lyric.text.length} step="1" value={placement.textEnd} disabled={disabled} on:change={event => editLyricOffset(lyricIndex, placementIndex, 'textEnd', event.currentTarget.value)} /></label>
            <p class="lyric-preview">“{lyric.text.slice(placement.textStart, placement.textEnd)}”</p>
            <button type="button" class="quiet-button" disabled={disabled} on:click={() => removeLyricPlacement(lyricIndex, placementIndex)}>Remove placement</button>
          </div>
        {/each}
        <button type="button" disabled={disabled || !musicalPlan.parts.some(part => part.kind === 'vocal')} on:click={() => addLyricPlacement(lyricIndex)}>Add lyric placement</button>
      </article>
    {:else}<p>No lyric text is attached to this Plan.</p>{/each}
  </section>

  {#if error}<p role="alert" class="error">{error}</p>{/if}
</section>

<style>
  .plan-details{display:grid;gap:16px;color:var(--text,#eee)}
  header,.group-heading,.section-title,.button-row,.order-buttons{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
  h3,h4,h5,p{margin:0 0 6px}
  p,small{color:var(--text-muted,#aaa7a1);font-size:12px}
  .top-fields,.field-grid,.part-row,.placement-row,.map-row,.motif-row{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));align-items:end}
  .top-fields{grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}
  .group,.section-row,.part-row,.lyric-card{display:grid;gap:12px;padding:14px;border:1px solid var(--line,#363641);border-radius:10px;background:var(--control-bg,#1b1c22)}
  .section-row{margin-top:10px}
  .part-row{grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin-top:8px}
  label{display:grid;gap:5px;font-size:12px}
  input,textarea,select,button{font:inherit;color:inherit;border:1px solid var(--line,#43434d);background:var(--control-bg,#22232b);border-radius:7px;padding:8px}
  input,select{min-height:34px;min-width:90px}
  button{cursor:pointer}
  button:disabled,input:disabled,select:disabled,textarea:disabled{opacity:.55;cursor:default}
  .check{display:flex;align-items:center;gap:7px}
  .check input{min-width:auto;min-height:auto;margin:0}
  fieldset{display:flex;gap:8px 16px;flex-wrap:wrap;border:1px solid var(--line,#363641);border-radius:8px;padding:10px}
  legend{padding:0 5px;font-size:12px}
  .map-columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px}
  .map-columns>div{display:grid;gap:8px}
  .map-row{grid-template-columns:repeat(auto-fit,minmax(90px,1fr))}
  .lyric-source{display:grid;gap:8px}
  pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin:0;max-height:250px;overflow:auto;padding:10px;border-radius:7px;background:var(--panel,#16171b)}
  .placement-row{padding:10px;border-top:1px solid var(--line,#363641)}
  .lyric-preview{grid-column:1/-1;font-style:italic}
  .quiet-button{justify-self:start}
  .warning{color:#e7c783}
  .error{color:#ffaaa0}
  @media(max-width:640px){.map-columns{grid-template-columns:1fr}.section-title{align-items:flex-start}.order-buttons{justify-content:flex-start}}
</style>
