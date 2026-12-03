<script lang="ts">
  import {getAudioTransport,capturePlaybackMessage,pauseSketchController,type AudioTransportLease} from './audio-transport.js';
  import 'abcjs/abcjs-audio.css';
  import ScoreRecordingReceipt from './ScoreRecordingReceipt.svelte';
  import type { SongConversationAction } from '$lib/control-api';
  export let recordingActions: SongConversationAction[] = [];
  export let recordingSongId = '';
  import { onDestroy, onMount, tick } from 'svelte';
  import type { CoproducerCompositionSelection, LegacySongPlanComposition as SongPlanComposition, SongPlanCompositionSection, SongPlanCompositionV1 } from '$lib/control-api';
  import { prepareAndStartIfCurrent } from './playback-guard.js';

  export let composition: SongPlanComposition;
  export let revisionId: string;
  export let comparisonOriginal: SongPlanComposition | null = null;
  export let comparisonProposalId: string | null = null;
  export let comparisonSectionInstanceId: string | null = null;
  export let comparisonTransitionId: string | null = null;
  export let comparisonFirstBar: number | null = null;
  export let comparisonBarCount: number | null = null;
  export let comparisonAuditionEnabled = true;
  export let comparisonPreferences: { source: 'original' | 'suggestion'; includeTransition: boolean } | null = null;
  export let onComparisonPreferencesChange: (preferences: { source: 'original' | 'suggestion'; includeTransition: boolean }) => void = () => {};
  export let onSelectSection: (sectionInstanceId: string) => void = () => {};
  export let selectedSectionInstanceId: string | null = null;
  export let selectedSectionOccurrence = 1;
  export let compositionSelection: CoproducerCompositionSelection | null = null;
  export let onCompositionSelectionChange: (selection: CoproducerCompositionSelection) => void = () => {};
  export let onAuditionStart: (mode: string) => void = () => {};

  type Audition = { id: string; mode: string; label: string; firstBar: number; barCount: number; abc: string; sha256: string | null };

  let selection = 'whole';
  let lastSelectedSectionInstanceId: string | null = null;
  let scoreTarget: HTMLElement;
  let audioTarget: HTMLElement;
  let abcjsModule: typeof import('abcjs') | null = null;
  let audioController: import('abcjs').SynthObjectController | null = null;
  let renderAbc: typeof import('abcjs').renderAbc | null = null;
  let playbackLibraryReady = false;
  let playbackLibraryError = '';
  let comparisonSource: 'original' | 'suggestion' = comparisonPreferences?.source ?? 'original';
  let includeTransition = comparisonPreferences?.includeTransition ?? false;
  let currentKey = '';
  let readyKey = '';
  let loading = false;
  let active = false;
  let activeLabel = '';
  let elapsed = 0;
  let duration = 0;
  let currentBar = 1;
  let loopEnabled = false;
  let error = '';
  let generation = 0;
  let preparationGeneration = 0;
  let preparationQueue: Promise<void> = Promise.resolve();
  let playbackActionGeneration = 0;
  let playbackActionPending = false;
  let pendingPlaybackController: import('abcjs').SynthObjectController | null = null;
  let pendingPlaybackIsStart = false;
  const cancelledPlaybackStarts = new WeakSet<import('abcjs').SynthObjectController>();
  let isPlaying = false;
  const playbackId = `composition-sketch-${Math.random().toString(36).slice(2)}`;
  let transportLease:AudioTransportLease|null=null;
  function claimPlayback(){
    if(transportLease?.isCurrent())return true;
    transportLease=getAudioTransport().claim(playbackId,{stop:()=>pausePeerAudio(new CustomEvent('service-road:pause-audio',{detail:{source:'transport'}}))});
    if(!transportLease?.isCurrent()){error=capturePlaybackMessage;publishSketchState();return false;}
    return true;
  }
  function releasePlayback(){transportLease?.release();transportLease=null;}

  let audition: Audition | null = null;
  let auditionKey = '';
  $: currentSection = composition.sections.find(section => section.sectionInstanceId === selectedSectionInstanceId) ?? null;
  function roleMapsToTrack(roleName: string, track: NonNullable<SongPlanComposition['score']>['tracks'][number]) {
    const role = roleName.toLowerCase().replace(/\s*\([^)]*\)\s*$/, '').trim();
    const part = `${track.id} ${track.declaration ?? ''} ${track.name ?? ''} ${track.role ?? ''}`.toLowerCase().replace(/[_-]+/g, ' ');
    if (/\b(?:acoustic|picked|steel[- ]string|string)\b/.test(role)) return /\b(?:ac|acoustic|picked|string)\b/.test(part);
    if (/\b(?:bass)\b/.test(role)) return /\bbass\b/.test(part);
    if (/\b(?:drum|percussion|kick|snare|tom|cymbal)\b/.test(role)) return /\b(?:drum|percussion|kick|snare|tom|cymbal)\b/.test(part);
    if (/\b(?:electric|guitar|lead|answer|riff)\b/.test(role)) return /\b(?:electric|el|guitar|lead|riff|answer)\b/.test(part);
    const generic = new Set(['ambient', 'slow', 'fast', 'register', 'pulse', 'role', 'instrument', 'part']);
    const roleWords = role.replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter(word => word && !generic.has(word));
    const partWords = new Set(part.replace(/[^a-z0-9]+/g, ' ').split(/\s+/));
    return roleWords.length > 0 && roleWords.every(word => partWords.has(word));
  }
  function rolesForSection(section: SongPlanCompositionSection) {
    if (composition.schemaVersion === 2) {
      return composition.parts.filter(part => section.partIds?.includes(part.id)).map(part => part.role);
    }
    return section.roles ?? [];
  }
  function roleIsComposed(roleName: string) {
    if (composition.schemaVersion === 2) return true;
    return composition.roles.some(item => item.name.toLowerCase() === roleName.toLowerCase() && item.state === 'composed');
  }
  function phraseChoicesForSection(section: SongPlanCompositionSection) {
    if (composition.schemaVersion === 2) {
      return composition.placements.filter(item => item.sectionInstanceId === section.sectionInstanceId).flatMap(placement => {
        const phrase = composition.phrases.find(item => item.id === placement.phraseId);
        if (!phrase || !placement.barCount) return [];
        return [{ key: `${phrase.id}@${placement.firstBar}`, id: phrase.id, name: phrase.name, firstBar: placement.firstBar, barCount: placement.barCount }];
      });
    }
    return composition.placements.filter(item => item.sectionInstanceId === section.sectionInstanceId).flatMap(placement => {
      const motif = composition.motifs.find(item => item.id === placement.motifId);
      if (!motif || !placement.repetitions) return [];
      const barCount = Math.min(motif.lengthBars * placement.repetitions, section.firstBar + section.barCount - placement.firstBar);
      if (barCount < 1) return [];
      return [{ key: `${placement.motifId}@${placement.firstBar}`, id: placement.motifId, name: motif.name, firstBar: placement.firstBar, barCount }];
    });
  }
  $: supportedPartRoles = currentSection
    ? rolesForSection(currentSection).filter(role => {
        return roleIsComposed(role)
          && (composition.score?.tracks ?? []).some(track => roleMapsToTrack(role, track));
      })
    : [];
  $: supportedPartTargets = composition.schemaVersion === 2 && currentSection
    ? composition.parts.filter(part => currentSection.partIds?.includes(part.id)
        && composition.score.events.some(event => event.kind === 'note' && event.partId === part.id
          && event.sectionInstanceId === currentSection.sectionInstanceId
          && event.bar >= currentSection.firstBar && event.bar < currentSection.firstBar + currentSection.barCount))
    : [];
  $: phraseChoices = currentSection ? phraseChoicesForSection(currentSection) : [];
  $: currentCompositionSelection = compositionSelection?.sectionInstanceId === selectedSectionInstanceId
    && !(composition.schemaVersion === 2 && compositionSelection.targetKind === 'phrase') ? compositionSelection : null;
  $: targetKind = currentCompositionSelection?.targetKind ?? 'section';
  $: selectedPhraseKey = currentCompositionSelection?.targetKind === 'phrase' && currentCompositionSelection.phraseIds.length
    ? (phraseChoices.find(item => item.id === currentCompositionSelection!.phraseIds[0] && item.firstBar === currentCompositionSelection!.firstBar)?.key ?? '')
    : '';
  $: selectedRole = currentCompositionSelection?.role ?? '';
  $: selectedPartId = currentCompositionSelection?.targetKind === 'part' ? currentCompositionSelection.partId ?? '' : '';
  $: comparisonHasTransition = !!comparisonOriginal && !comparisonFirstBar && !!comparisonTransitionId
    && comparisonOriginal.rehearsal.transitions.some(item => item.id === comparisonTransitionId)
    && composition.rehearsal.transitions.some(item => item.id === comparisonTransitionId);

  $: if (selectedSectionInstanceId && selectedSectionInstanceId !== lastSelectedSectionInstanceId) {
    lastSelectedSectionInstanceId = selectedSectionInstanceId;
    if (composition.sections.some(section => section.sectionInstanceId === selectedSectionInstanceId)) selection = selectedSectionInstanceId;
  }
  $: if (comparisonOriginal && !comparisonHasTransition && includeTransition) {
    includeTransition = false;
    if (comparisonPreferences?.includeTransition) onComparisonPreferencesChange({ source: comparisonSource, includeTransition: false });
  }

  $: if (comparisonPreferences) {
    if (comparisonSource !== comparisonPreferences.source) comparisonSource = comparisonPreferences.source;
    if (includeTransition !== comparisonPreferences.includeTransition) includeTransition = comparisonPreferences.includeTransition;
  }
  $: if (!comparisonOriginal && (selection.includes('-passage') || selection.includes('-transition'))) selection = 'whole';
  $: audition = comparisonOriginal ? getComparisonAudition(comparisonSource, includeTransition) : getSelectedAudition(selection);
  $: auditionKey = `${revisionId}:${comparisonProposalId ?? 'current'}:${comparisonOriginal ? comparisonSource : selection}:${includeTransition}:${audition?.sha256 ?? `${audition?.firstBar ?? 0}:${audition?.barCount ?? 0}:${audition?.abc.length ?? 0}`}`;
  $: if (audition && scoreTarget && auditionKey !== currentKey) void showNotation(audition, auditionKey);
  $: if (!audition && scoreTarget && auditionKey !== currentKey) void showMissingAudition(auditionKey);

  function getAudition(value: SongPlanComposition, id: string, mode = id): Audition | null {
    if (id === 'whole') return { id, mode, label: 'Whole arrangement', firstBar: 1, barCount: value.barCount, abc: value.rehearsal.abc, sha256: value.rehearsal.sha256 };
    const section = value.sections.find(item => item.sectionInstanceId === id);
    if (section) {
      const tune = value.rehearsal.sectionTunes.find(item => item.sectionInstanceId === id);
      if (!tune) return null;
      return { id, mode, label: `${section.name} · bars ${section.firstBar}–${section.firstBar + section.barCount - 1}`, firstBar: section.firstBar, barCount: section.barCount, abc: tune.abc, sha256: tune.sha256 };
    }
    const transition = value.rehearsal.transitions.find(item => item.id === id);
    if (transition) return { ...transition, mode };
    return null;
  }

  function getSelectedAudition(selectedMode: string): Audition | null {
    if (!comparisonOriginal) return getAudition(composition, selectedMode);
    return getComparisonAudition(comparisonSource, includeTransition);
  }

  function getComparisonAudition(source: 'original' | 'suggestion', withTransition: boolean): Audition | null {
    const selectedComposition = source === 'original' ? comparisonOriginal : composition;
    if (!selectedComposition) return null;
    if (comparisonFirstBar && comparisonBarCount) {
      const base = comparisonOriginal ?? selectedComposition;
      const exactSection = selectedComposition.sections.find(section => section.sectionInstanceId === comparisonSectionInstanceId
        && section.firstBar === comparisonFirstBar && section.barCount === comparisonBarCount);
      const sectionTune = exactSection && selectedComposition.rehearsal.sectionTunes.find(tune => tune.sectionInstanceId === exactSection.sectionInstanceId);
      const hasBothScores = !!base.score && !!selectedComposition.score;
      if (exactSection && sectionTune && !hasBothScores) {
        if (legacySectionRangeHasTiedBoundary(base, selectedComposition, exactSection)) return null;
        const sourceLabel = comparisonAuditionEnabled ? source === 'original' ? 'Original' : 'Suggestion' : 'Unchanged note sketch';
        return {
          id: exactSection.sectionInstanceId,
          mode: `${source}-selected-range`,
          label: `${sourceLabel} · ${exactSection.name} · bars ${exactSection.firstBar}–${exactSection.firstBar + exactSection.barCount - 1}`,
          firstBar: exactSection.firstBar,
          barCount: exactSection.barCount,
          abc: sectionTune.abc,
          sha256: sectionTune.sha256
        };
      }
      const safeRange = getTieSafeComparisonRange(base, selectedComposition, comparisonFirstBar, comparisonBarCount);
      if (!safeRange) return null;
      const includesTiedContext = safeRange.firstBar !== comparisonFirstBar
        || safeRange.lastBar !== comparisonFirstBar + comparisonBarCount - 1;
      if (exactSection && sectionTune && !includesTiedContext) {
        const sourceLabel = comparisonAuditionEnabled ? source === 'original' ? 'Original' : 'Suggestion' : 'Unchanged note sketch';
        return {
          id: exactSection.sectionInstanceId,
          mode: `${source}-selected-range`,
          label: `${sourceLabel} · ${exactSection.name} · bars ${exactSection.firstBar}–${exactSection.firstBar + exactSection.barCount - 1}`,
          firstBar: exactSection.firstBar,
          barCount: exactSection.barCount,
          abc: sectionTune.abc,
          sha256: sectionTune.sha256
        };
      }
      const ranged = getRangedAudition(selectedComposition, safeRange.firstBar, safeRange.lastBar - safeRange.firstBar + 1);
      if (!ranged) return null;
      const sourceLabel = comparisonAuditionEnabled ? source === 'original' ? 'Original' : 'Suggestion' : 'Unchanged note sketch';
      const tieContextLabel = includesTiedContext ? ' · includes tied context' : '';
      return { ...ranged, mode: `${source}-selected-range`, label: `${sourceLabel} · ${ranged.label}${tieContextLabel}` };
    }
    const sectionId = comparisonSectionInstanceId;
    const transitionId = comparisonTransitionId;
    if (!sectionId) return null;
    const id = withTransition && transitionId && comparisonHasTransition ? transitionId : sectionId;
    const mode = `${source === 'original' ? 'original' : 'proposed'}-${withTransition && comparisonHasTransition ? 'transition' : 'passage'}`;
    const value = getAudition(selectedComposition, id, mode);
    if (!value) return null;
    const sourceLabel = source === 'original' ? 'Original' : 'Suggestion';
    return { ...value, mode, label: `${sourceLabel} · ${value.label}` };
  }

  function getRangedAudition(value: SongPlanComposition, firstBar: number, barCount: number): Audition | null {
    if (value.schemaVersion === 2) return null;
    const score = value.score;
    const lastBar = firstBar + barCount - 1;
    if (!score || firstBar < 1 || barCount < 1 || lastBar > value.barCount || score.tracks.some(track => track.bars.length < lastBar)) return null;
    if (score.tracks.some(track => (firstBar > 1 && track.bars[firstBar - 2].trim().endsWith('-'))
        || (lastBar < value.barCount && track.bars[lastBar - 1].trim().endsWith('-')))) return null;
    const header = score.headerLines ?? [`M:${value.meter.numerator}/${value.meter.denominator}`, 'L:1/16', `K:${value.key}`];
    const meter = header.find(line => line.startsWith('M:'));
    const grid = header.find(line => line.startsWith('L:'));
    const key = header.find(line => line.startsWith('K:'));
    const tempo = [...value.tempoMap].reverse().find(entry => entry.bar <= firstBar)?.bpm;
    if (!meter || !grid || !key || !tempo) return null;
    const lines = ['X:1', `T:${score.title ?? 'Selected composition range'}`, meter, grid, `Q:1/4=${tempo}`, key];
    lines.push(...score.tracks.map(track => track.declaration));
    for (const track of score.tracks) {
      const bars = track.bars.slice(firstBar - 1, lastBar).map((bar, index) => index === 0 ? bar.replace(/^\[Q:\d+\/\d+=\d+\]\s*/, '') : bar);
      lines.push(`[V:${track.id}] ${bars.join('|')}|]`);
    }
    return { id: `bars-${firstBar}-${barCount}`, mode: 'selected-range', label: `Selected range · bars ${firstBar}–${lastBar}`, firstBar, barCount, abc: `${lines.join('\n')}\n`, sha256: null };
  }

  function getTieSafeComparisonRange(original: SongPlanComposition, proposal: SongPlanComposition, firstBar: number, barCount: number) {
    if (original.schemaVersion === 2 || proposal.schemaVersion === 2) return null;
    const lastBar = firstBar + barCount - 1;
    if (firstBar < 1 || barCount < 1 || lastBar > Math.min(original.barCount, proposal.barCount)) return null;
    const scores = [original.score, proposal.score].filter((score): score is NonNullable<SongPlanCompositionV1['score']> => !!score);
    if (scores.length !== 2) return null;
    const tiedOutOf = (bar: number) => scores.some(score => score.tracks.some(track => track.bars[bar - 1]?.trim().endsWith('-')));
    let safeFirstBar = firstBar;
    let safeLastBar = lastBar;
    while (safeFirstBar > 1 && tiedOutOf(safeFirstBar - 1)) safeFirstBar -= 1;
    while (safeLastBar < Math.min(original.barCount, proposal.barCount) && tiedOutOf(safeLastBar)) safeLastBar += 1;
    return { firstBar: safeFirstBar, lastBar: safeLastBar };
  }

  function legacySectionRangeHasTiedBoundary(original: SongPlanComposition, proposal: SongPlanComposition, section: SongPlanComposition['sections'][number]) {
    if (original.schemaVersion === 2 || proposal.schemaVersion === 2) return false;
    const hasTiedEnding = (value: SongPlanComposition, target: SongPlanComposition['sections'][number]) => {
      const tune = value.rehearsal.sectionTunes.find(item => item.sectionInstanceId === target.sectionInstanceId);
      return !!tune && /-\s*\|\]\s*$/m.test(tune.abc);
    };
    return [original, proposal].some(value => {
      const priorSection = value.sections.find(item => item.firstBar + item.barCount === section.firstBar);
      const rangeSection = value.sections.find(item => item.firstBar === section.firstBar && item.barCount === section.barCount);
      return !!((priorSection && hasTiedEnding(value, priorSection)) || (rangeSection && hasTiedEnding(value, rangeSection)));
    });
  }

  function makeProposalSelection(kind: CoproducerCompositionSelection['targetKind'], phraseKey = selectedPhraseKey, role = selectedRole, partId = selectedPartId): CoproducerCompositionSelection | null {
    if (!currentSection || !selectedSectionInstanceId) return null;
    if (composition.schemaVersion === 2 && kind === 'phrase') return null;
    const common = {
      targetKind: kind,
      sectionInstanceId: selectedSectionInstanceId,
      occurrence: selectedSectionOccurrence,
      firstBar: currentSection.firstBar,
      barCount: currentSection.barCount,
      partId: composition.schemaVersion === 2 && kind === 'part' && supportedPartTargets.some(part => part.id === partId) ? partId : null,
      role: composition.schemaVersion === 1 && role && supportedPartRoles.includes(role) ? role : null,
      eventIds: [] as string[],
      phraseIds: [] as string[]
    };
    if (kind === 'section') return { ...common, role: null };
    if (kind === 'part') {
      if (composition.schemaVersion === 2) return common.partId ? { ...common, targetKind: 'part', role: null } : null;
      return common.role ? { ...common, targetKind: 'part' } : null;
    }
    const phrase = phraseChoices.find(item => item.key === phraseKey);
    if (!phrase) return null;
    return {
      ...common,
      targetKind: 'phrase',
      firstBar: phrase.firstBar,
      barCount: phrase.barCount,
      phraseIds: [phrase.id]
    };
  }

  function changeProposalTargetKind(event: Event) {
    const kind = (event.currentTarget as HTMLSelectElement).value as CoproducerCompositionSelection['targetKind'];
    const preferredRole = selectedRole && supportedPartRoles.includes(selectedRole) ? selectedRole : '';
    const phraseKey = selectedPhraseKey || phraseChoices[0]?.key || '';
    const preferredPart = supportedPartTargets.some(part => part.id === selectedPartId) ? selectedPartId : supportedPartTargets[0]?.id ?? '';
    const target = makeProposalSelection(kind, phraseKey, kind === 'part' ? preferredRole || supportedPartRoles[0] || '' : preferredRole, preferredPart);
    if (target) onCompositionSelectionChange(target);
  }

  function changeProposalPhrase(event: Event) {
    const key = (event.currentTarget as HTMLSelectElement).value;
    const target = makeProposalSelection('phrase', key, selectedRole);
    if (target) onCompositionSelectionChange(target);
  }

  function changeProposalRole(event: Event) {
    const role = (event.currentTarget as HTMLSelectElement).value;
    const target = makeProposalSelection(targetKind === 'part' ? 'part' : 'phrase', selectedPhraseKey || phraseChoices[0]?.key || '', role);
    if (target) onCompositionSelectionChange(target);
  }

  function changeProposalPart(event: Event) {
    const partId = (event.currentTarget as HTMLSelectElement).value;
    const target = makeProposalSelection('part', selectedPhraseKey, selectedRole, partId);
    if (target) onCompositionSelectionChange(target);
  }

  function selectionChanged(event: Event) {
    selection = (event.currentTarget as HTMLSelectElement).value;
    if (!comparisonOriginal && composition.sections.some(section => section.sectionInstanceId === selection)) onSelectSection(selection);
  }

  function updateComparisonPreferences(next: { source: 'original' | 'suggestion'; includeTransition: boolean }) {
    comparisonSource = next.source;
    includeTransition = next.includeTransition;
    onComparisonPreferencesChange(next);
  }

  function comparisonPlayback(source: 'original' | 'suggestion') {
    const next = { source, includeTransition };
    updateComparisonPreferences(next);
    const selected = getComparisonAudition(next.source, next.includeTransition);
    if (!selected) return;
    const key = makeAuditionKey(selected, next.source, next.includeTransition);
    if ((loading || (playbackActionPending && pendingPlaybackIsStart)) && key === currentKey) cancelPreparation();
    else startAudition(selected, key);
  }

  function regularPlayback() {
    if (!audition) return;
    const key = makeAuditionKey(audition);
    if ((loading || (playbackActionPending && pendingPlaybackIsStart)) && key === currentKey) cancelPreparation();
    else startAudition(audition, key);
  }

  function transitionChanged(event: Event) {
    const next = { source: comparisonSource, includeTransition: (event.currentTarget as HTMLInputElement).checked };
    updateComparisonPreferences(next);
  }

  function makeAuditionKey(value: Audition, source = comparisonSource, withTransition = includeTransition) {
    return `${revisionId}:${comparisonProposalId ?? 'current'}:${comparisonOriginal ? source : value.id}:${withTransition}:${value.sha256 ?? `${value.firstBar}:${value.barCount}:${value.abc.length}`}`;
  }

  function publishSketchState() {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('service-road:sketch-state', {
      detail: {
        source: playbackId,
        label: activeLabel,
        playing: isPlaying,
        loading: loading || (playbackActionPending && pendingPlaybackIsStart),
        elapsed,
        duration,
        currentBar,
        loopEnabled,
        ...(error ? { error } : {}),
        active
      }
    }));
  }

  function durationSeconds(firstBar: number, barCount: number) {
    const endBar = firstBar + barCount;
    return composition.tempoMap.reduce((sum, entry, index, items) => {
      const segmentEnd = items[index + 1]?.bar ?? composition.barCount + 1;
      const bars = Math.max(0, Math.min(endBar, segmentEnd) - Math.max(firstBar, entry.bar));
      return sum + bars * composition.meter.numerator * 240 / (composition.meter.denominator * entry.bpm);
    }, 0);
  }

  function returnsFor(firstBar: number, barCount: number) {
    const lastBar = firstBar + barCount - 1;
    if (composition.schemaVersion === 2) return composition.placements.filter(item => item.firstBar >= firstBar && item.firstBar <= lastBar).map(item => {
      const phrase = composition.phrases.find(value => value.id === item.phraseId);
      return `${phrase?.name ?? item.phraseId} · bar ${item.firstBar}${item.repetitionIndex > 0 ? ' · repeated placement' : ''}`;
    });
    return composition.placements.filter(item => item.firstBar >= firstBar && item.firstBar <= lastBar).map(item => {
      const motif = composition.motifs.find(value => value.id === item.motifId);
      return `${motif?.name ?? item.motifId} · bar ${item.firstBar}${item.repetitions > 1 ? ` ×${item.repetitions}` : ''}${item.exactReturn ? ' · exact return' : item.variation ? ` · ${item.variation}` : ''}`;
    });
  }

  function approximateFrames() {
    return Math.round(composition.semanticFramesAt25Fps.numerator / composition.semanticFramesAt25Fps.denominator).toLocaleString();
  }

  function formatTime(seconds: number) {
    const value = Math.max(0, Math.floor(seconds));
    return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
  }

  function beatsPerBar() {
    const { numerator, denominator } = composition.meter;
    const beatMultiplier = numerator === 6 || numerator === 9 || numerator === 12
      ? 3
      : numerator === 3 && denominator === 8
        ? 3
        : denominator === 8 && (numerator === 5 || numerator === 7)
          ? 2
          : 1;
    return numerator / beatMultiplier;
  }

  function tempoAtBar(bar: number) {
    return [...composition.tempoMap].reverse().find(item => item.bar <= bar)?.bpm ?? composition.tempoMap[0]?.bpm ?? 0;
  }

  function elapsedAtBeat(firstBar: number, barCount: number, beatNumber: number) {
    const beatsPerMeasure = beatsPerBar();
    const safeBeats = Math.max(0, Math.min(barCount * beatsPerMeasure, beatNumber));
    const completeBars = Math.floor(safeBeats / beatsPerMeasure);
    const partialBar = safeBeats / beatsPerMeasure - completeBars;
    const elapsedFullBars = durationSeconds(firstBar, completeBars);
    const barDuration = durationSeconds(firstBar + completeBars, 1);
    return Math.min(durationSeconds(firstBar, barCount), elapsedFullBars + partialBar * barDuration);
  }

  function barAtBeat(firstBar: number, barCount: number, beatNumber: number) {
    const completeBars = Math.floor(Math.max(0, beatNumber) / beatsPerBar());
    return Math.min(firstBar + barCount - 1, firstBar + completeBars);
  }

  function changeLoop(event: Event) {
    loopEnabled = (event.currentTarget as HTMLInputElement).checked;
    if (audioController && readyKey === currentKey) audioController.toggleLoop();
    publishSketchState();
  }

  async function showNotation(value: Audition, key: string) {
    const request = ++generation;
    preparationGeneration += 1;
    currentKey = key;
    error = '';
    readyKey = '';
    loading = false;
    stopAudio();
    active = false;
    activeLabel = value.label;
    elapsed = 0;
    duration = 0;
    currentBar = value.firstBar;
    audioController = null;
    audioTarget?.replaceChildren();
    publishSketchState();
    if (!scoreTarget) return;
    await tick();
    try {
      if (!renderAbc) {
        const abcjs = await import('abcjs');
        abcjsModule = abcjs;
        renderAbc = abcjs.renderAbc;
        playbackLibraryReady = true;
        playbackLibraryError = '';
      }
      if (request !== generation || !scoreTarget) return;
      scoreTarget.replaceChildren();
      renderAbc(scoreTarget, value.abc, { add_classes: true, responsive: 'resize' });
    } catch (cause) {
      if (request !== generation || key !== currentKey) return;
      scoreTarget?.replaceChildren();
      playbackLibraryError = cause instanceof Error ? cause.message : String(cause);
      error = playbackLibraryError;
      publishSketchState();
    }
  }

  async function showMissingAudition(key: string) {
    const request = ++generation;
    preparationGeneration += 1;
    currentKey = key;
    readyKey = '';
    loading = false;
    stopAudio();
    active = false;
    activeLabel = '';
    elapsed = 0;
    duration = 0;
    currentBar = 1;
    audioController = null;
    audioTarget?.replaceChildren();
    await tick();
    if (request !== generation || key !== currentKey) return;
    scoreTarget?.replaceChildren();
    error = 'This section or transition rehearsal is unavailable in the selected revision.';
    publishSketchState();
  }

  function isCurrentPreparation(request: number, view: number, key: string) {
    return !!transportLease?.isCurrent() && request === preparationGeneration && view === generation && key === currentKey;
  }

  function startAudition(selected: Audition, key: string) {
    if (!playbackLibraryReady || !renderAbc) {
      error = playbackLibraryError || 'The note-sketch audio engine is still loading. Try again in a moment.';
      publishSketchState();
      return;
    }
    if (audioController && readyKey === key && currentKey === key && !loading) {
      void togglePlayback(key);
      return;
    }

    stopAudio();
    if(!claimPlayback())return;
    const request = ++preparationGeneration;
    const view = ++generation;
    currentKey = key;
    error = '';
    readyKey = '';
    loading = true;
    active = true;
    activeLabel = selected.label;
    elapsed = 0;
    duration = durationSeconds(selected.firstBar, selected.barCount);
    currentBar = selected.firstBar;
    audioController = null;
    audioTarget?.replaceChildren();

    let visual;
    try {
      visual = renderAbc(scoreTarget, selected.abc, { add_classes: true, responsive: 'resize' })[0];
      if (!visual) throw new Error('ABCJS did not produce an audition score for this selection.');
    } catch (cause) {
      loading = false;
      error = cause instanceof Error ? cause.message : String(cause);
      publishSketchState();
      releasePlayback();
      return;
    }
    publishSketchState();

    const isCurrent = () => isCurrentPreparation(request, view, key);
    const prepare = async () => {
      if (!isCurrent()) return null;
      const abcjs = abcjsModule;
      if (!abcjs || !isCurrent()) return null;
      const controller = new abcjs.synth.SynthController();
      controller.load(audioTarget, {
        onStart: () => {
          if (cancelledPlaybackStarts.has(controller) || !isCurrent() || readyKey !== key || currentKey !== key) {
            pauseSketchController(controller);
            throw new DOMException('Sketch playback cancelled.', 'AbortError');
          }
          isPlaying = true;
          elapsed = 0;
          currentBar = selected.firstBar;
          onAuditionStart(selected.mode);
          publishSketchState();
        },
        onFinished: () => {
          if (audioController === controller) {
            isPlaying = false;
            releasePlayback();
            elapsed = duration;
            currentBar = selected.firstBar + selected.barCount - 1;
            publishSketchState();
          }
        },
        onBeat: (beatNumber: number) => {
          if (audioController !== controller || currentKey !== key) return;
          elapsed = elapsedAtBeat(selected.firstBar, selected.barCount, beatNumber);
          currentBar = barAtBeat(selected.firstBar, selected.barCount, beatNumber);
          publishSketchState();
        }
      }, { displayPlay: false, displayProgress: false, displayRestart: false, displayWarp: false });
      audioController = controller;
      const result = await controller.setTune(visual, true, { chordsOff: true });
      if (result.status !== 'created') throw new Error('Audio could not be initialized for this browser.');
      if (loopEnabled) controller.toggleLoop();
      return controller;
    };
    const start = async (controller: import('abcjs').SynthObjectController | null) => {
      if (!controller || !isCurrent()) return;
      readyKey = key;
      loading = false;
      publishSketchState();
      await togglePlayback(key, controller);
    };
    const discard = (controller: import('abcjs').SynthObjectController | null) => {
      controller?.pause();
      if (controller && audioController === controller) audioController = null;
    };
    const prepareAndPlay = async () => {
      try {
        const started = await prepareAndStartIfCurrent(isCurrent, prepare, start, discard);
        if (started && isCurrent()) loading = false;
      } catch (cause) {
        if (isCurrent()) {
          loading = false;
          error = cause instanceof Error ? cause.message : String(cause);
        }
      } finally {
        if (isCurrent()) {publishSketchState();if(error)releasePlayback();}
      }
    };
    const queued = preparationQueue.then(prepareAndPlay, prepareAndPlay);
    preparationQueue = queued.catch(() => {});
  }

  function cancelPreparation() {
    if (!loading && !(playbackActionPending && pendingPlaybackIsStart)) return;
    preparationGeneration += 1;
    loading = false;
    readyKey = '';
    active = false;
    elapsed = 0;
    stopAudio();
    audioController = null;
    audioTarget?.replaceChildren();
    publishSketchState();
  }

  async function togglePlayback(key = auditionKey, expectedController = audioController) {
    const controller = expectedController;
    if (!controller || loading || readyKey !== key || playbackActionPending) return;
    if(isPlaying){pauseSketchController(controller);isPlaying=false;releasePlayback();publishSketchState();return;}
    if(!claimPlayback())return;
    const action = ++playbackActionGeneration;
    playbackActionPending = true;
    pendingPlaybackController = controller;
    pendingPlaybackIsStart = !isPlaying;
    if (pendingPlaybackIsStart) {
      active = true;
    }
    publishSketchState();
    try {
      await (controller.play() as unknown as Promise<unknown>);
      if (action !== playbackActionGeneration || cancelledPlaybackStarts.has(controller)) {
        reconcileCancelledPlayback(controller);
        return;
      }
      if (controller === audioController && key === currentKey && action === playbackActionGeneration) {
        isPlaying = Boolean((controller as unknown as { isStarted?: boolean }).isStarted);
      }
    } catch (cause) {
      if(action!==playbackActionGeneration)reconcileCancelledPlayback(controller);
      if (controller === audioController && key === currentKey && action === playbackActionGeneration) {
        error = cause instanceof Error ? cause.message : String(cause);
      }
    } finally {
      if (action === playbackActionGeneration) {
        if(!isPlaying)releasePlayback();
        playbackActionPending = false;
        pendingPlaybackController = null;
        pendingPlaybackIsStart = false;
        publishSketchState();
      }
    }
  }

  function reconcileCancelledPlayback(current: import('abcjs').SynthObjectController) {
    pauseSketchController(current);
    cancelledPlaybackStarts.delete(current);
  }

  function stopAudio() {
    releasePlayback();
    const pending=playbackActionPending&&pendingPlaybackIsStart?pendingPlaybackController:null;
    if(pending){cancelledPlaybackStarts.add(pending);readyKey='';}
    playbackActionGeneration++;
    playbackActionPending=false;pendingPlaybackController=null;pendingPlaybackIsStart=false;
    isPlaying=false;
    if(audioController)pauseSketchController(audioController);
    if(pending&&pending!==audioController)pauseSketchController(pending);
  }

  function pausePeerAudio(event: Event) {
    const source = (event as CustomEvent<{ source?: string }>).detail?.source;
    if (source !== playbackId) {
      preparationGeneration += 1;
      readyKey='';
      stopAudio();
      loading = false;
      active = false;
      elapsed = 0;
      publishSketchState();
    }
  }

  function handleSketchCommand(event: Event) {
    const detail = (event as CustomEvent<{ source?: string; command?: 'toggle' | 'stop' }>).detail;
    if (detail?.source !== playbackId || !active) return;
    if (detail.command === 'stop') {
      if (loading || (playbackActionPending && pendingPlaybackIsStart)) cancelPreparation();
      else {
        stopAudio();
        active = false;
        elapsed = 0;
        publishSketchState();
      }
      return;
    }
    if (detail.command !== 'toggle') return;
    if (loading || (playbackActionPending && pendingPlaybackIsStart)) {
      cancelPreparation();
      return;
    }
    if (audioController && readyKey === currentKey) void togglePlayback(currentKey);
    else if (audition) startAudition(audition, auditionKey);
  }

  onMount(() => {
    window.addEventListener('service-road:pause-audio', pausePeerAudio);
    window.addEventListener('service-road:sketch-command', handleSketchCommand);
    publishSketchState();
    let destroyed = false;
    void import('abcjs').then((abcjs) => {
      if (destroyed) return;
      abcjsModule = abcjs;
      renderAbc = abcjs.renderAbc;
      playbackLibraryReady = true;
      playbackLibraryError = '';
      if (audition && scoreTarget && auditionKey !== currentKey) void showNotation(audition, auditionKey);
    }).catch((cause) => {
      if (destroyed) return;
      playbackLibraryError = cause instanceof Error ? cause.message : String(cause);
      error = `The note-sketch audio engine could not be loaded: ${playbackLibraryError}`;
      publishSketchState();
    });
    return () => {
      destroyed = true;
      window.removeEventListener('service-road:pause-audio', pausePeerAudio);
      window.removeEventListener('service-road:sketch-command', handleSketchCommand);
    };
  });

  onDestroy(() => {
    generation += 1;
    preparationGeneration += 1;
    stopAudio();
    loading = false;
    active = false;
    publishSketchState();
  });
</script>

<section class="composition-sketch" class:comparison-view={Boolean(comparisonOriginal)} aria-labelledby="composition-sketch-title">
  <div class="sketch-heading">
    <div>
      {#if !comparisonOriginal}<p class="sketch-eyebrow">Plan composition</p>{/if}
      <h4 id="composition-sketch-title">{#if comparisonOriginal}Compare this passage{:else}{composition.barCount} bars · {composition.key} · {composition.meter.numerator}/{composition.meter.denominator}{/if}</h4>
    </div>
    {#if !comparisonOriginal}<span class="draft-state">Technical draft · review required</span>{/if}
  </div>
  <p class="sketch-label">Browser note sketch · not a rendered preview or saved Take.</p>
  {#if !comparisonOriginal}<div class="sketch-summary">
    <span>{durationSeconds(1, composition.barCount).toFixed(1)} sec planned</span>
    <span>{composition.tempoMap.map(item => `${item.bpm} BPM from bar ${item.bar}`).join(' · ')}</span>
  </div>{/if}

  {#if !comparisonOriginal}<label class="audition-picker">Listen to
    <select value={selection} onchange={selectionChanged} aria-label={comparisonOriginal ? 'Original and proposed passage or transition' : 'Composition sketch section or transition'}>
      <option value="whole">Whole arrangement · bars 1–{composition.barCount}</option>
      {#each composition.sections as section (section.sectionInstanceId)}
        <option value={section.sectionInstanceId}>{section.name} · bars {section.firstBar}–{section.firstBar + section.barCount - 1}</option>
      {/each}
      {#each composition.rehearsal.transitions as transition (transition.id)}
        <option value={transition.id}>{transition.label} · bars {transition.firstBar}–{transition.firstBar + transition.barCount - 1}</option>
      {/each}
    </select>
  </label>{/if}

  {#if !comparisonOriginal}
    <div class="proposal-focus" aria-label="Focus for the next suggestion">
      <label>Next suggestion target
        <select value={targetKind} onchange={changeProposalTargetKind} disabled={!currentSection} aria-label="Next suggestion target">
          <option value="section">Whole selected section</option>
          <option value="phrase" disabled={!phraseChoices.length || composition.schemaVersion === 2}>Selected phrase</option>
          <option value="part" disabled={composition.schemaVersion === 2 ? !supportedPartTargets.length : !supportedPartRoles.length}>Selected part</option>
        </select>
      </label>
      {#if targetKind === 'phrase'}
        <label>Phrase
          <select value={selectedPhraseKey} onchange={changeProposalPhrase} disabled={!phraseChoices.length} aria-label="Selected phrase">
            {#each phraseChoices as phrase (phrase.key)}<option value={phrase.key}>{phrase.name} · bars {phrase.firstBar}–{phrase.firstBar + phrase.barCount - 1}</option>{/each}
          </select>
        </label>
        {#if supportedPartRoles.length}<label>Part within phrase
          <select value={selectedRole} onchange={changeProposalRole} aria-label="Part within phrase"><option value="">All parts</option>{#each supportedPartRoles as role (role)}<option value={role}>{role}</option>{/each}</select>
        </label>{/if}
      {:else if targetKind === 'part' && composition.schemaVersion === 2 && supportedPartTargets.length}
        <label>Part
          <select value={selectedPartId || supportedPartTargets[0]?.id} onchange={changeProposalPart} aria-label="Selected part">{#each supportedPartTargets as part (part.id)}<option value={part.id}>{part.name} · {part.role}</option>{/each}</select>
        </label>
      {:else if targetKind === 'part' && supportedPartRoles.length}
        <label>Part
          <select value={selectedRole} onchange={changeProposalRole} aria-label="Selected part">{#each supportedPartRoles as role (role)}<option value={role}>{role}</option>{/each}</select>
        </label>
      {/if}
      {#if composition.schemaVersion === 2}
        <p class="proposal-focus-summary">Existing note pitches can be proposed for one part. Timing, rests, chord and drum events, and event structure stay fixed for this edit.</p>
      {:else if currentSection}
        {@const targetPhrase = targetKind === 'phrase' ? phraseChoices.find(item => item.key === selectedPhraseKey) : null}
        <p class="proposal-focus-summary">{currentSection.name}{targetKind === 'phrase' && selectedRole ? ` · ${selectedRole}` : ''} · occurrence {selectedSectionOccurrence}{targetPhrase ? ` · ${targetPhrase.name} · selected phrase` : targetKind === 'part' ? ` · ${selectedRole || 'part'} · selected part` : ' · whole section'}</p>
      {:else}<p class="proposal-focus-summary">Select a composed section to focus a suggestion.</p>{/if}
    </div>
  {/if}

  {#if audition}
    <div class="audition-meta" aria-live="polite">
      <strong>{audition.label}</strong>
      <span>{durationSeconds(audition.firstBar, audition.barCount).toFixed(1)} sec · {audition.barCount} bars</span>
    </div>
    {#if comparisonOriginal && !comparisonAuditionEnabled}
      <p class="coproducer-state-note" role="status">This is an unchanged note-sketch reference, not an A/B audition. The written comparison shows the chord or voicing change; this sketch does not sonify that metadata.</p>
    {:else}<div class="audition-controls">
      <label class="loop-control"><input type="checkbox" checked={loopEnabled} onchange={changeLoop} /> Loop this sketch</label>
      {#if comparisonOriginal}
        <div class="comparison-playback" role="group" aria-label="Audition original or suggestion">
          <button type="button" onclick={() => comparisonPlayback('original')} disabled={!playbackLibraryReady}>
            {#if (loading || (playbackActionPending && pendingPlaybackIsStart)) && activeLabel.startsWith('Original ·')}Cancel original start{:else if isPlaying && activeLabel.startsWith('Original ·')}Pause original{:else}Play original{/if}
          </button>
          <button type="button" onclick={() => comparisonPlayback('suggestion')} disabled={!playbackLibraryReady}>
            {#if (loading || (playbackActionPending && pendingPlaybackIsStart)) && activeLabel.startsWith('Suggestion ·')}Cancel suggestion start{:else if isPlaying && activeLabel.startsWith('Suggestion ·')}Pause suggestion{:else}Play suggestion{/if}
          </button>
        </div>
        {#if comparisonHasTransition}<label class="include-transition"><input type="checkbox" checked={includeTransition} onchange={transitionChanged} /> Include transition</label>{/if}
      {:else}
        <button type="button" onclick={regularPlayback} disabled={!playbackLibraryReady}>
          {#if loading || (playbackActionPending && pendingPlaybackIsStart)}Cancel note-sketch start{:else if isPlaying}Pause note sketch{:else}Play note sketch{/if}
        </button>
      {/if}
      <div class="synth-controller-mount" bind:this={audioTarget} aria-hidden="true"></div>
      {#if active}
        <div class="playback-status" role="status" aria-live="polite">
          <strong>{loading ? `Preparing ${activeLabel}…` : playbackActionPending && pendingPlaybackIsStart ? `Starting ${activeLabel}…` : isPlaying ? `Playing ${activeLabel}` : `${activeLabel} ready`}</strong>
          {#if duration > 0}<progress max={duration} value={Math.min(elapsed, duration)} aria-label={`Note-sketch playback progress · bar ${currentBar}`}></progress><span>{formatTime(elapsed)} / {formatTime(duration)} · Bar {currentBar} · {tempoAtBar(currentBar)} BPM</span>{/if}
        </div>
      {/if}
    </div>{/if}
    <div class="notation-scroll" bind:this={scoreTarget} aria-label="Current composition notation"></div>
  {:else}
    <p class="coproducer-state-note" role="alert">The requested composition passage or transition is missing from this revision, so it cannot be auditioned safely.</p>
  {/if}
  {#if playbackLibraryError}<p class="sketch-error" role="alert">Note-sketch playback engine issue: {playbackLibraryError}</p>{/if}
  <p class="sketch-footnote">ABCJS synthesizes a symbolic rehearsal in this browser. The first Play click initializes audio and may load its soundfont. Progress follows beat callbacks; note-sketch seeking and synchronization are unavailable. This does not audition YuE2 tone or performance.</p>
  {#if audition && returnsFor(audition.firstBar, audition.barCount).length}
    <div class="motif-returns"><strong>{composition.schemaVersion === 2 ? 'Phrase placements' : 'Motif returns'}</strong><ul>{#each returnsFor(audition.firstBar, audition.barCount) as item (item)}<li>{item}</li>{/each}</ul></div>
  {/if}
  <details class="composition-details">
    <summary>What is composed · what remains for YuE2</summary>
    <div class="composition-detail-grid">
      {#if composition.schemaVersion === 1}
        <div><strong>Composition decisions</strong><ul>{#each composition.roles.filter(role => role.state === 'composed') as role (role.name)}<li>{role.name}: {role.behavior}</li>{/each}</ul></div>
        <div><strong>Advisory or deferred</strong><ul>{#each composition.roles.filter(role => role.state !== 'composed') as role (role.name)}<li>{role.name}: {role.behavior}</li>{/each}</ul></div>
      {:else}
        <div><strong>Imported symbolic parts</strong><ul>{#each composition.parts as part (part.id)}<li>{part.name}: {part.role}</li>{/each}</ul></div>
        <div><strong>Import status</strong><p>Unaccepted connected-song draft. Source event and occurrence identities are retained.</p></div>
      {/if}
    </div>
  </details>
  {#if !comparisonOriginal && !comparisonProposalId}<ScoreRecordingReceipt {composition} songId={recordingSongId} actions={recordingActions} />{/if}
  <details class="composition-details">
    <summary>Creation-time export metadata</summary>
    <p>Plan revision: {revisionId}{comparisonProposalId ? ` · proposal: ${comparisonProposalId}` : ''}{audition?.sha256 ? ` · ABC SHA-256: ${audition.sha256}` : audition ? ' · selected-range ABC derived from the canonical score' : ''}</p>
    <p>Planned semantic frames: {approximateFrames()} at 25 fps. Renderer budget: {composition.rendererExport.frameBudget.roundedFrames.toLocaleString()} planned · UI default/cap {composition.rendererExport.frameBudget.currentUiDefaultFrames.toLocaleString()} ({composition.rendererExport.frameBudget.currentUiDefaultSeconds.toFixed(2)} sec) · API maximum {composition.rendererExport.frameBudget.controlPlaneMaxFrames.toLocaleString()} ({composition.rendererExport.frameBudget.controlPlaneMaxSeconds.toFixed(2)} sec) · upstream v0.8.1 fallback {composition.rendererExport.frameBudget.upstreamV081DefaultFrames.toLocaleString()} ({composition.rendererExport.frameBudget.upstreamV081DefaultSeconds.toFixed(0)} sec).</p>
    <p>This export snapshot was saved when the score was created. It is not a live recording status or the later native conditioning request. Verified recording links are shown separately above.</p>
    <p>{composition.rendererExport.dialect}</p>
    <p>{composition.rendererExport.stylePolicy} Adapted style candidate: {composition.rendererExport.adaptedStyle.length} UTF-16 code units.</p>
    <pre>{composition.rendererExport.abc ?? 'No native ABC candidate attached.'}</pre>
    <ul>{#each composition.rendererExport.limitations as limitation (limitation)}<li>{limitation}</li>{/each}</ul>
  </details>
  {#if error}<p class="sketch-error" role="alert">Composition audition issue: {error}</p>{/if}
</section>

<style>
  .composition-sketch { background: var(--card-bg); border: 1px solid var(--line); border-radius: 12px; display: grid; gap: 10px; min-width: 0; padding: 12px; }
  .sketch-heading { align-items: flex-start; display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; }
  .sketch-eyebrow { color: var(--muted); font-size: 8px; letter-spacing: .08em; margin: 0 0 3px; text-transform: uppercase; }
  .sketch-heading h4 { color: var(--text-strong); font-size: 13px; margin: 0; }
  .draft-state { background: var(--active-bg); border: 1px solid var(--active-border); border-radius: 999px; color: var(--text-subtle); font-size: 8px; padding: 4px 7px; }
  .sketch-label { color: var(--text); font-size: 10px; font-weight: 700; margin: 0; }
  .proposal-focus { border: 1px solid var(--line); border-radius: 9px; display: grid; gap: 8px; padding: 9px; }
  .proposal-focus label { color: var(--text-label); display: grid; font-size: 9px; font-weight: 700; gap: 4px; }
  .proposal-focus select { background: var(--control-bg); border: 1px solid var(--control-border); border-radius: 7px; color: var(--text); font: inherit; min-width: 0; padding: 7px; }
  .proposal-focus-summary { color: var(--text-subtle); font-size: 9px; line-height: 1.4; margin: 0; }
  .sketch-summary { color: var(--muted); display: flex; flex-wrap: wrap; font-size: 8px; gap: 5px 12px; }
  .audition-picker { color: var(--text-label); display: grid; font-size: 9px; font-weight: 700; gap: 5px; }
  .audition-picker select { background: var(--control-bg); border: 1px solid var(--control-border); border-radius: 8px; color: var(--text); font: inherit; min-width: 0; padding: 8px; }
  .audition-meta { display: grid; gap: 3px; }
  .audition-meta strong { color: var(--text-strong); font-size: 10px; }
  .audition-meta span,.sketch-footnote,.composition-details p { color: var(--muted); font-size: 8px; line-height: 1.45; margin: 0; overflow-wrap: anywhere; }
  .notation-scroll { background: #fff; border: 1px solid var(--line); border-radius: 8px; color: #161616; max-height: 420px; min-height: 90px; overflow: auto; padding: 5px; }
  .notation-scroll :global(svg) { display: block; max-width: none; }
  .audition-controls { display: grid; gap: 8px; }
  .audition-controls button { background: var(--active-bg); border: 1px solid var(--active-border); border-radius: 8px; color: var(--text-strong); cursor: pointer; font: inherit; font-size: 9px; font-weight: 750; padding: 7px 10px; }
  .audition-controls button:disabled { cursor: wait; opacity: .65; }
  .audition-controls button:focus-visible,.include-transition input:focus-visible { outline: 2px solid var(--active-border); outline-offset: 2px; }
  .comparison-playback { display: flex; flex-wrap: wrap; gap: 7px; }
  .loop-control { align-items: center; color: var(--text-subtle); display: flex; font-size: 9px; gap: 6px; width: fit-content; }
  .loop-control input { accent-color: var(--active-border); }
  .include-transition { align-items: center; color: var(--text-subtle); display: flex; font-size: 9px; gap: 6px; width: fit-content; }
  .include-transition input { accent-color: var(--active-border); }
  .synth-controller-mount { display: none; }
  .playback-status { color: var(--text-subtle); display: grid; font-size: 9px; gap: 4px; max-width: 360px; }
  .playback-status strong { color: var(--text-strong); font-size: 9px; }
  .playback-status progress { accent-color: var(--active-border); height: 5px; width: 100%; }
  .playback-status span { color: var(--muted); font-variant-numeric: tabular-nums; }
  .motif-returns,.composition-details { border-top: 1px solid var(--line); color: var(--text-subtle); display: grid; font-size: 8px; gap: 6px; padding-top: 8px; }
  .motif-returns strong,.composition-details summary { color: var(--text-label); cursor: pointer; font-size: 9px; font-weight: 750; }
  .motif-returns ul,.composition-details ul { display: grid; gap: 4px; margin: 0; padding-left: 16px; }
  .composition-details pre { background: var(--control-bg); border: 1px solid var(--line); border-radius: 7px; color: var(--text); font: 8px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; max-height: 260px; overflow: auto; padding: 8px; white-space: pre-wrap; }
  .composition-detail-grid { display: grid; gap: 10px; grid-template-columns: repeat(2,minmax(0,1fr)); }
  .composition-detail-grid > div { display: grid; gap: 5px; }
  .composition-detail-grid strong { color: var(--text-label); font-size: 8px; }
  .composition-details li { line-height: 1.4; overflow-wrap: anywhere; }
  .sketch-error { color: #edaa98; font-size: 9px; margin: 0; }
  .comparison-view .sketch-eyebrow,.comparison-view .sketch-label,.comparison-view .sketch-summary,.comparison-view .audition-meta strong,.comparison-view .audition-meta span,.comparison-view .audition-controls button,.comparison-view .include-transition,.comparison-view .playback-status,.comparison-view .playback-status strong,.comparison-view .playback-status span,.comparison-view .sketch-footnote,.comparison-view .sketch-error { font-size: 12px; line-height: 1.4; }
  .comparison-view .audition-controls button { padding: 9px 12px; }
  @media (max-width: 690px) { .composition-detail-grid { grid-template-columns: 1fr; }.notation-scroll { max-height: 280px; } }
</style>
