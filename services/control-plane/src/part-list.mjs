/** Planning step 2: which parts the song has and where each one comes from.
 * Deterministic and small: explicit card assignments win, then the request's
 * wording, then the genre's usual band. A later model step may refine this
 * list, but never has to produce the whole song in one answer. */

export const PART_ROLES = ['drums', 'bass', 'guitar', 'vocals', 'keys', 'synth', 'strings', 'other'];
const USES = new Set(['sample', 'flip', 'riff', 'melody', 'groove', 'harmony', 'structure', 'tone', 'vibe']);

const mentions = {
  drums: /\b(drums?|kick|snare|hi-?hats?|beat|percussion)\b/i,
  bass: /\bbass(?:line)?\b/i,
  guitar: /\b(guitars?|riffs?|chugs?|power chords?)\b/i,
  vocals: /\b(vocals?|voice|sing(?:ing|er)?|lyrics|rap)\b/i,
  keys: /\b(piano|keys|organ|rhodes)\b/i,
  synth: /\b(synths?|pads?|arp(?:eggio)?s?|808)\b/i,
  strings: /\b(strings|violins?|cello|orchestra(?:l)?)\b/i
};
const genreBands = [
  [/\b(metal|djent|thrash|hardcore|punk|rock|grunge)\b/i, ['drums', 'bass', 'guitar']],
  [/\b(hip-?hop|trap|drill|boom ?bap)\b/i, ['drums', 'bass', 'synth']],
  [/\b(edm|house|techno|trance|dubstep|electronic)\b/i, ['drums', 'bass', 'synth']],
  [/\b(jazz|soul|r&b|funk|gospel)\b/i, ['drums', 'bass', 'keys']],
  [/\b(folk|acoustic|country|singer-?songwriter)\b/i, ['guitar', 'vocals']]
];
// "Use it as" → the part a dropped sound most likely belongs to when the card names none.
const defaultRoleForUse = { riff: 'guitar', groove: 'drums', harmony: 'keys', melody: 'other' };
const sourceUse = { sample: 'exact_sample', flip: 'flip', riff: 'notes', melody: 'notes', harmony: 'chords', structure: 'structure', groove: 'groove', tone: 'tone', vibe: 'vibe' };

const unmentioned = text => /\b(no|without)\s+(\w+\s+)?(vocals?|singing|lyrics)\b|\binstrumental\b/i.test(text);

export function partListFromRequest({ request = '', sources = [], instrumental = false } = {}) {
  if (typeof request !== 'string' || request.length > 8000) throw new TypeError('request must be text up to 8000 characters.');
  if (!Array.isArray(sources) || sources.length > 16) throw new TypeError('sources must be an array of at most 16.');
  const parts = new Map();
  const add = (role, fields) => {
    const part = parts.get(role) ?? { role, name: role[0].toUpperCase() + role.slice(1), origin: 'generate', sources: [] };
    Object.assign(part, fields); parts.set(role, part); return part;
  };
  for (const [index, source] of sources.entries()) {
    if (!source || typeof source.regionId !== 'string' || !USES.has(source.use)) throw new TypeError(`sources[${index}] needs a regionId and a known use.`);
    if (source.part != null && !PART_ROLES.includes(source.part)) throw new TypeError(`sources[${index}].part must be one of ${PART_ROLES.join(', ')}.`);
    const role = source.part ?? defaultRoleForUse[source.use] ?? (source.use === 'riff' ? 'guitar' : null);
    const binding = { regionId: source.regionId, use: sourceUse[source.use] };
    if (!role) { add('other', {}).sources.push(binding); continue; }
    // An exact sample is played as-is; every other use guides a newly generated part.
    const part = add(role, source.use === 'sample' ? { origin: 'source' } : {});
    part.sources.push(binding);
  }
  const noVocals = instrumental || unmentioned(request);
  for (const [role, pattern] of Object.entries(mentions)) {
    if (role === 'vocals' && noVocals) continue;
    if (pattern.test(request)) add(role, {});
  }
  if (![...parts.keys()].some(role => role !== 'other' && role !== 'vocals')) {
    for (const role of genreBands.find(([pattern]) => pattern.test(request))?.[1] ?? ['drums', 'bass', 'keys']) add(role, {});
  }
  if (noVocals) parts.delete('vocals');
  const ordered = PART_ROLES.filter(role => parts.has(role)).map(role => parts.get(role));
  return { version: 1, instrumental: noVocals, parts: ordered };
}
