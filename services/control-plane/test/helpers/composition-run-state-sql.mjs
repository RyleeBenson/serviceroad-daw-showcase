import { decodeSqlJsonWireText, encodeSqlJsonWireText } from '../../src/sql-json-wire.mjs';

export function fakeSqlRunStateRow(row) {
  if (!row) return row;
  const { StateJson, ...columns } = row;
  if (typeof StateJson !== 'string') throw new Error('Fake CompositionRuns row needs its stored NVARCHAR StateJson text.');
  return { ...columns, StateJsonGzip: encodeSqlJsonWireText(StateJson) };
}

export function fakeSqlStoredState(stateGzip) {
  return decodeSqlJsonWireText(stateGzip);
}

export function fakeSqlOriginalState(originalGzip) {
  return decodeSqlJsonWireText(originalGzip);
}
