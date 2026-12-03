import type {LegacySongPlanComposition,SongPlanDocument,SongPlanRead} from './control-api';
export type LegacyPlanDocument=Omit<SongPlanDocument,'composition'> & {composition?:LegacySongPlanComposition};
export function legacyComposition(document:SongPlanDocument|undefined|null):LegacySongPlanComposition|undefined {
  return document?.composition?.schemaVersion===3?undefined:document?.composition;
}
export function legacyPlanDocument(document:SongPlanDocument):LegacyPlanDocument {
  return {...document,composition:legacyComposition(document)};
}
export function legacyPlanRead(plan:SongPlanRead|null){
  if(!plan)return null;
  return {...plan,currentRevision:{...plan.currentRevision,document:legacyPlanDocument(plan.currentRevision.document)}};
}
