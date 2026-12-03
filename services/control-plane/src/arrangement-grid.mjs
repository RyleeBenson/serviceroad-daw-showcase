/** Shared exact tempo/meter projection for a new arrangement. Audio timing remains sample-frame based.
 * @typedef {{n:number,d:number}} Beat
 * @typedef {{schemaVersion:3,tempoMap:Array<{atBeat:Beat,bpm:number}>,meterMap:Array<{atBeat:Beat,numerator:number,denominator:number}>}|{schemaVersion:1|2,tempoMap:Array<{bar:number,bpm:number}>,meter:{numerator:number,denominator:number}}} GridComposition
 */
const DEFAULT_TICKS_PER_QUARTER = 960;
const MAX_TICKS_PER_QUARTER = 15360n;
/** @param {string} reason @returns {never} */
function unsupported(reason) {
    throw new Error(`This composition's tempo and meter cannot be represented exactly by Arrangement v1: ${reason}. The composition is unchanged.`);
}
/** @param {bigint} a @param {bigint} b */
function gcd(a, b) {
    while (b)
        [a, b] = [b, a % b];
    return a;
}
/** @param {Beat} beat @returns {[bigint,bigint]} */
function beatFraction(beat) {
    if (!Number.isSafeInteger(beat.n) || beat.n < 0 || !Number.isSafeInteger(beat.d) || beat.d < 1) {
        unsupported('a map position is not an exact nonnegative rational beat');
    }
    return [BigInt(beat.n), BigInt(beat.d)];
}
// This is only the new-arrangement boundary. Saved grids are never reprojected.
/** @param {GridComposition|undefined} composition @param {string|null} sourceRevisionId */
export function arrangementGridFromComposition(composition, sourceRevisionId) {
    if (!composition)
        return {
            sourceCompositionRevisionId: null, ticksPerQuarter: DEFAULT_TICKS_PER_QUARTER,
            tempoMap: [{ tick: 0, bpm: 120 }], meterMap: [{ tick: 0, numerator: 4, denominator: 4 }], alignmentState: 'planned'
        };
    if (!sourceRevisionId)
        unsupported('the source Plan revision is unavailable');
    const tempo = composition.schemaVersion === 3 ? composition.tempoMap : composition.tempoMap.map(entry => ({
        atBeat: { n: (entry.bar - 1) * composition.meter.numerator * 4, d: composition.meter.denominator }, bpm: entry.bpm
    }));
    const meter = composition.schemaVersion === 3 ? composition.meterMap : [{ atBeat: { n: 0, d: 1 }, ...composition.meter }];
    if (!tempo.length || !meter.length || tempo.length > 512 || meter.length > 512) {
        unsupported('each map must contain between 1 and 512 changes');
    }
    if (meter.some(entry => !Number.isInteger(entry.numerator) || entry.numerator < 1 || entry.numerator > 32
        || ![1, 2, 4, 8, 16, 32].includes(entry.denominator)))
        unsupported('the meter exceeds the supported grid range');
    if (tempo.some(entry => !Number.isFinite(entry.bpm) || entry.bpm < 1 || entry.bpm > 1000))
        unsupported('the tempo exceeds the supported grid range');
    let required = 1n;
    for (const entry of [...tempo, ...meter]) {
        const [n, d] = beatFraction(entry.atBeat);
        const denominator = d / gcd(n, d);
        required = required / gcd(required, denominator) * denominator;
        if (required > MAX_TICKS_PER_QUARTER)
            unsupported('map positions need more than 15360 ticks per quarter note');
    }
    const preferred = BigInt(DEFAULT_TICKS_PER_QUARTER);
    const compatible = preferred / gcd(preferred, required) * required;
    const resolution = compatible <= MAX_TICKS_PER_QUARTER ? compatible : required;
    /** @param {Beat} beat */
    function tick(beat) {
        const [n, d] = beatFraction(beat);
        const scaled = n * resolution;
        if (scaled % d !== 0n || scaled / d > BigInt(Number.MAX_SAFE_INTEGER))
            unsupported('a map position exceeds exact integer tick bounds');
        return Number(scaled / d);
    }
    const tempoMap = tempo.map(entry => ({ tick: tick(entry.atBeat), bpm: entry.bpm }));
    const meterMap = meter.map(entry => ({ tick: tick(entry.atBeat), numerator: entry.numerator, denominator: entry.denominator }));
    for (const map of [tempoMap, meterMap]) {
        if (map[0].tick !== 0 || map.some((entry, index) => index > 0 && entry.tick <= map[index - 1].tick)) {
            unsupported('maps must begin at zero and increase strictly');
        }
    }
    return { sourceCompositionRevisionId: sourceRevisionId, ticksPerQuarter: Number(resolution), tempoMap, meterMap, alignmentState: 'planned' };
}
