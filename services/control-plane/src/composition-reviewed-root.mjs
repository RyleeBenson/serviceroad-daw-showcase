import {reconcileVocalAlignment} from './vocal-alignment.mjs';
import {supersedeAppliedProduction} from './production-archive.mjs';
import {rebindSongRootDependencies} from './song-root-dependencies.mjs';
import {assertSongRevisionPreservation} from './song-revision-guards.mjs';

/** The composer and its persisted Apply validator reconstruct the same complete
 * root; replacement scores cannot silently retain current alignment claims or
 * discard a prior applied producer receipt. */
export function materializeReviewedCompositionRoot({beforeDocument,composition,baseRevisionId}){
  const afterDocument={...structuredClone(beforeDocument),schemaVersion:2,composition:structuredClone(composition)};
  if(beforeDocument.vocalAlignment)afterDocument.vocalAlignment=reconcileVocalAlignment(beforeDocument,afterDocument);
  supersedeAppliedProduction(beforeDocument,afterDocument,{baseRevisionId});
  if(beforeDocument.rootDependencies)afterDocument.rootDependencies=rebindSongRootDependencies(beforeDocument,afterDocument);
  assertSongRevisionPreservation(beforeDocument,afterDocument);
  return afterDocument;
}
