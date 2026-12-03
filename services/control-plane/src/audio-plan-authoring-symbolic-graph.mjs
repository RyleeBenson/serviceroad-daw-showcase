import { stableJson } from './domain.mjs';

const clone = value => structuredClone(value);

function flattenEvent(value, path = [], leaves = []) {
  if (value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length) {
    for (const [key, child] of Object.entries(value)) flattenEvent(child, [...path, key], leaves);
  } else leaves.push({ path, value: clone(value) });
  return leaves;
}

function eventTable(events) {
  if (!Array.isArray(events)) throw new TypeError('A complete symbolic event list is required.');
  const schemas = [], schemaIndex = new Map(), rows = [];
  for (const event of events) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw new TypeError('A symbolic event must be an object.');
    }
    const leaves = flattenEvent(event), paths = leaves.map(leaf => leaf.path);
    const key = JSON.stringify(paths);
    let index = schemaIndex.get(key);
    if (index === undefined) {
      index = schemas.length;
      schemas.push(paths);
      schemaIndex.set(key, index);
    }
    rows.push([index, ...leaves.map(leaf => leaf.value)]);
  }
  return { format: 'lossless-musical-event-table-v1', schemas, rows,
    readingRule: 'Each row begins with a schema index; remaining values follow that schema\'s exact nested field paths.' };
}

function restoreEventTable(table) {
  if (table?.format !== 'lossless-musical-event-table-v1'
    || !Array.isArray(table.schemas) || !Array.isArray(table.rows)) {
    throw new TypeError('The complete musical event table is invalid.');
  }
  return table.rows.map(row => {
    const paths = table.schemas[row[0]];
    if (!Array.isArray(paths) || row.length !== paths.length + 1) {
      throw new TypeError('The musical event table row does not match its schema.');
    }
    const event = Object.create(null);
    paths.forEach((path, index) => {
      if (!Array.isArray(path) || !path.length) throw new TypeError('The musical event path is invalid.');
      let target = event;
      for (const part of path.slice(0, -1)) {
        if (!Object.hasOwn(target, part)) target[part] = Object.create(null);
        target = target[part];
      }
      target[path.at(-1)] = clone(row[index + 1]);
    });
    return event;
  });
}

export function decodeLosslessMusicalEventGraph(encoded, selectedAbc = null) {
  if (encoded?.format !== 'lossless-musical-event-graph-v1'
    || !encoded.graph || typeof encoded.graph !== 'object') {
    throw new TypeError('The compact musical event graph is invalid.');
  }
  const graph = clone(encoded.graph);
  if (graph.exactSourceTextReference !== undefined) {
    if (graph.exactSourceTextReference !== 'transcription.currentAbc'
      || typeof selectedAbc !== 'string') throw new TypeError('The source notation pointer is unresolved.');
    delete graph.exactSourceTextReference;
    graph.exactSourceText = selectedAbc;
  }
  if (graph.events?.format === 'lossless-musical-event-table-v1') graph.events = restoreEventTable(graph.events);
  if (Array.isArray(graph.tracks)) graph.tracks = graph.tracks.map(track => ({
    ...track, ...(track.events?.format === 'lossless-musical-event-table-v1'
      ? { events: restoreEventTable(track.events) } : {})
  }));
  return graph;
}

export function encodeLosslessMusicalEventGraph(symbolic, selectedAbc = null) {
  if (!symbolic || typeof symbolic !== 'object' || Array.isArray(symbolic)) {
    throw new TypeError('A complete parsed musical graph is required.');
  }
  const original = clone(symbolic), graph = clone(symbolic);
  if (typeof selectedAbc === 'string' && graph.exactSourceText === selectedAbc) {
    delete graph.exactSourceText;
    graph.exactSourceTextReference = 'transcription.currentAbc';
  }
  if (Array.isArray(graph.events)) graph.events = eventTable(graph.events);
  if (Array.isArray(graph.tracks)) graph.tracks = graph.tracks.map(track => ({
    ...track, ...(Array.isArray(track.events) ? { events: eventTable(track.events) } : {})
  }));
  const encoded = { format: 'lossless-musical-event-graph-v1', graph };
  if (stableJson(decodeLosslessMusicalEventGraph(encoded, selectedAbc)) !== stableJson(original)) {
    throw new TypeError('The compact musical event graph does not reconstruct the saved evidence.');
  }
  return encoded;
}
