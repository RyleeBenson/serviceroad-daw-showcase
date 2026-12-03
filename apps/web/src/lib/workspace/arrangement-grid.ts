import type {ArrangementDocument,SongPlanComposition} from '../control-api';
import {arrangementGridFromComposition as projectGrid} from '../../../../../services/control-plane/src/arrangement-grid.mjs';
export function arrangementGridFromComposition(composition:SongPlanComposition|undefined,sourceRevisionId:string|null):ArrangementDocument['grid']{
 return projectGrid(composition,sourceRevisionId) as ArrangementDocument['grid'];
}
