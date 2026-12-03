import assert from 'node:assert/strict';
import { validateArrangementDocument, assertArrangementRevisionLocks } from '../../../../../services/control-plane/src/arrangement.mjs';

// Synthetic persistence shared by the browser fixture and its mounted DOM test.
// Every read is detached; advancing a revision must use the same strict append
// path as an ordinary save and must preserve the original revision forever.
export function createSyntheticArrangementPlanStore(initialPlan) {
  let saved = structuredClone(initialPlan), sequence = 10;
  const revisions = new Map([[saved.currentRevision.id, structuredClone(saved.currentRevision)]]);
  return {
    read: () => structuredClone(saved),
    history: () => [...revisions.values()].map(value => structuredClone(value)),
    readRevision: id => revisions.has(id) ? structuredClone(revisions.get(id)) : null,
    append(input) {
      assert.equal(input.baseRevisionId, saved.currentRevision.id, 'fixture append must use the current saved revision');
      validateArrangementDocument(input.document.arrangement);
      assertArrangementRevisionLocks(saved.currentRevision.document, input.document);
      const previous = structuredClone(saved.currentRevision);
      const currentRevision = { id: `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`, revisionNumber: sequence, parentRevisionId: previous.id, document: structuredClone(input.document) };
      assert.equal(revisions.has(currentRevision.id), false, 'synthetic revisions must never replace existing history');
      revisions.set(currentRevision.id, structuredClone(currentRevision));
      saved = { ...saved, currentRevision, undoTarget: { id: previous.id, revisionNumber: previous.revisionNumber, document: previous.document } };
      return structuredClone(saved);
    }
  };
}
