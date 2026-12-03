import type { AudioInspirationRole, AudioRegionIntent, AudioWaveformLevel, ConversationSourceSelection, EstimatedStemRole } from '$lib/control-api';

/** Every card on Create is one piece of audio and answers three questions:
 *  how it is used, what is taken from it (only when building from it), and
 *  which part of the song it belongs to. A stem or a recreation becomes its
 *  own piece, with its own waveform and selection. */

export type How = 'reference' | 'exact' | 'flip' | 'recreate';
export type Take = 'riff' | 'melody' | 'groove' | 'harmony' | 'structure' | 'tone' | 'vibe';
export const PARTS = ['drums', 'bass', 'guitar', 'vocals', 'keys', 'synth', 'strings', 'other'] as const;
export type Part = typeof PARTS[number] | '';

export const HOWS: { key: How; label: string }[] = [
  { key: 'reference', label: 'Build from it' },
  { key: 'exact', label: 'Keep as-is' },
  { key: 'flip', label: 'Chop / flip' },
  { key: 'recreate', label: 'Recreate it' }
];
export const TAKES: { key: Take; label: string; phrase: string }[] = [
  { key: 'riff', label: 'Riff / notes', phrase: 'this riff' },
  { key: 'melody', label: 'Melody', phrase: 'this melody' },
  { key: 'groove', label: 'Groove / rhythm', phrase: 'this groove' },
  { key: 'harmony', label: 'Chords', phrase: 'these chords' },
  { key: 'structure', label: 'Song structure', phrase: 'how this develops' },
  { key: 'tone', label: 'Sound / tone', phrase: 'this sound (not the notes)' },
  { key: 'vibe', label: 'Vibe', phrase: 'the vibe of this' }
];

const ALL_TAKES = TAKES.map(item => item.key);
const PITCHED: Take[] = ['melody', 'harmony', 'tone', 'vibe'];
/** What can sensibly be taken from audio meant for each part. */
export const TAKES_FOR: Record<string, Take[]> = {
  drums: ['groove', 'tone', 'vibe'],
  bass: ['riff', 'groove', 'tone', 'vibe'],
  guitar: ['riff', 'harmony', 'melody', 'groove', 'tone', 'vibe'],
  vocals: ['melody', 'tone', 'vibe'],
  keys: PITCHED, synth: ['riff', ...PITCHED], strings: PITCHED,
  other: ALL_TAKES, '': ALL_TAKES
};
/** Recreation is notes-first (SheetSage2 -> YuE2, instrumental), so it needs a
 * pitched instrumental part: not vocals, and not drums (no drum notation). */
export const RECREATE_INSTRUMENT: Record<string, string> = { guitar: 'guitar', bass: 'bass', keys: 'keys', synth: 'synth', strings: 'strings', other: 'other', '': 'other' };
export const howsFor = (part: Part): How[] => Object.hasOwn(RECREATE_INSTRUMENT, part) ? HOWS.map(item => item.key) : ['reference', 'exact', 'flip'];
export const takesFor = (part: Part): Take[] => TAKES_FOR[part] ?? ALL_TAKES;

/** Keep a card's choices valid when its part changes. */
export function fitChoices<T extends { part: Part; how: How; take: Take }>(piece: T): T {
  const hows = howsFor(piece.part), takes = takesFor(piece.part);
  return { ...piece, how: hows.includes(piece.how) ? piece.how : hows[0], take: takes.includes(piece.take) ? piece.take : takes[0] };
}

/** A stem opens as its own piece, already pointed at the right part. */
export function stemDefaults(stem: EstimatedStemRole): { part: Part; how: How; take: Take } {
  const part: Part = stem === 'piano' ? 'keys' : stem;
  const take: Record<EstimatedStemRole, Take> = { drums: 'groove', bass: 'riff', guitar: 'riff', vocals: 'melody', piano: 'harmony', other: 'vibe' };
  return { part, how: 'reference', take: take[stem] };
}

/** The request each piece becomes. Recreate has none: its result is a new piece. */
export type Use = { key: string; label: string; intent: AudioRegionIntent; inspirationRole: AudioInspirationRole | null; role: ConversationSourceSelection['role']; progression: boolean };
const INSPIRATION: Record<Take, { role: AudioInspirationRole; request: ConversationSourceSelection['role']; progression: boolean }> = {
  riff: { role: 'riff_character', request: 'musical_material', progression: false },
  melody: { role: 'melody', request: 'musical_material', progression: false },
  groove: { role: 'groove', request: 'musical_material', progression: false },
  harmony: { role: 'harmony', request: 'semantic_progression', progression: true },
  structure: { role: 'arrangement', request: 'semantic_progression', progression: true },
  tone: { role: 'guitar_tone', request: 'sonic_reference', progression: false },
  vibe: { role: 'general', request: 'sonic_reference', progression: false }
};
export function useFor(piece: { how: How; take: Take }): Use | null {
  if (piece.how === 'recreate') return null;
  if (piece.how === 'exact') return { key: 'sample', label: 'exact sample', intent: 'literal_sample', inspirationRole: null, role: 'musical_material', progression: false };
  if (piece.how === 'flip') return { key: 'flip', label: 'flip / chop', intent: 'flip', inspirationRole: null, role: 'musical_material', progression: false };
  const item = INSPIRATION[piece.take];
  return { key: piece.take, label: TAKES.find(take => take.key === piece.take)!.label.toLowerCase(), intent: 'inspiration', inspirationRole: item.role, role: item.request, progression: item.progression };
}
/** Riff, melody and groove reach YuE2 as notes (SheetSage2 transcription). */
export const transcribes = (use: Use | null) => !!use && use.intent === 'inspiration' && use.role === 'musical_material';

export const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const lead = (part: Part, text: string) => part ? `${part[0].toUpperCase()}${part.slice(1)} part: ${text}` : `${text[0].toUpperCase()}${text.slice(1)}`;

/** One plain sentence saying what will happen with this piece. */
export function summary(piece: { how: How; take: Take; part: Part; start: number; end: number; include: boolean }): string {
  if (!piece.include) return 'Not used in the song (a stem or recreation from it is used instead).';
  const range = `${fmt(piece.start)}–${fmt(piece.end)}`;
  if (piece.how === 'exact') return lead(piece.part, `use ${range} exactly as it is.`);
  if (piece.how === 'flip') return lead(piece.part, `chop and rework ${range}.`);
  if (piece.how === 'recreate') return lead(piece.part, `transcribe ${range} into notes (SheetSage2), then play those exact notes with YuE2 as a new take.`);
  const take = TAKES.find(item => item.key === piece.take)!;
  return lead(piece.part, `build it from ${take.phrase} (${range}).`);
}

/** Server waveform levels -> peaks in 0..1 for the card's strip. */
export function peaksFromLevels(levels: AudioWaveformLevel[], bins = 400): number[] {
  const usable = levels.filter(level => level.minMax.length / 2 >= bins).sort((a, b) => a.minMax.length - b.minMax.length)[0]
    ?? [...levels].sort((a, b) => b.minMax.length - a.minMax.length)[0];
  if (!usable) return [];
  const pairs = usable.minMax.length / 2, out: number[] = [];
  for (let i = 0; i < bins; i++) {
    let max = 0;
    for (let j = Math.floor(i * pairs / bins); j < Math.max(Math.floor(i * pairs / bins) + 1, Math.floor((i + 1) * pairs / bins)); j++) {
      max = Math.max(max, Math.abs(usable.minMax[2 * j] ?? 0), Math.abs(usable.minMax[2 * j + 1] ?? 0));
    }
    out.push(max);
  }
  const top = Math.max(...out, 1e-6);
  return out.map(value => value / top);
}

/** SheetSage2 transcribes at most this much (CONTROL_TRANSCRIPTION_MAX_SELECTED_SECONDS in
 * infra/azure/transcription-target.v1.json). Longer ranges are still fine for splitting. */
export const TRANSCRIBE_MAX_SECONDS = 60;
/** Why this piece cannot be used as set, or null. Riff/melody/groove and Recreate are transcribed. */
export function selectionProblem(piece: { how: How; take: Take; start: number; end: number; include: boolean }): string | null {
  if (!piece.include) return null;
  const transcribed = piece.how === 'recreate' || transcribes(useFor(piece));
  return transcribed && piece.end - piece.start > TRANSCRIBE_MAX_SECONDS
    ? `Select ${TRANSCRIBE_MAX_SECONDS} seconds or less to transcribe it into notes (this is ${fmt(piece.end - piece.start)}). Splitting works on longer selections.` : null;
}
