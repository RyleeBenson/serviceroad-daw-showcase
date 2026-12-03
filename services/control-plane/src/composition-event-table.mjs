import {sha256Hex,stableJson} from './domain.mjs';
const hash=value=>sha256Hex(stableJson(value)),bytes=value=>Buffer.byteLength(stableJson(value),'utf8');
const stringFields=new Set(['partId','voiceId','occurrenceId','hitName','motifId','tieGroupId']);
const rationalFields=new Set(['startBeat','durationBeats']);
const kinds=new Set(['note','chord','percussion','rest']);
/** Exact, readable columns for complete scores; musical records remain unchanged. */
export function encodeCompositionEventTable(events){
  if(!Array.isArray(events)||!events.length)return null;
  const grouped=new Map();
  for(const [index,event] of events.entries()){
    if(!event||!kinds.has(event.kind)||Object.values(event).some(value=>value==null))return null;
    const group=grouped.get(event.kind)||[];group.push({index,event});grouped.set(event.kind,group);
  }
  const groups=[...grouped].map(([kind,records])=>{
    const columns=[...new Set(records.flatMap(({event})=>Object.keys(event).filter(key=>key!=='kind')))].sort();
    const dictionaries={};
    for(const column of columns)if(stringFields.has(column))dictionaries[column]=[...new Set(records.flatMap(({event})=>Object.hasOwn(event,column)?[event[column]]:[]))];
    const rows=records.map(({index,event})=>[index,...columns.map(column=>{
      if(!Object.hasOwn(event,column))return null;
      const value=event[column];
      if(Object.hasOwn(dictionaries,column))return dictionaries[column].indexOf(value);
      if(rationalFields.has(column))return[value.n,value.d];
      return structuredClone(value);
    })]);
    return{kind,columns,dictionaries,rationalColumns:columns.filter(column=>rationalFields.has(column)),rows};
  });
  const eventTable={schemaVersion:1,encoding:'exact_event_table_v1',eventCount:events.length,groups};
  const restored=decodeCompositionEventTable(eventTable);
  if(hash(restored)!==hash(events))throw new Error('The event table does not reconstruct the exact authored events.');
  const expandedEventBytes=bytes({events}),selectedEventBytes=bytes({eventTable});
  if(selectedEventBytes>=expandedEventBytes)return null;
  return{eventTable,proof:{encoding:'exact_event_table_v1',eventsSha256:hash(events),eventCount:events.length,expandedEventBytes,selectedEventBytes,savedBytes:expandedEventBytes-selectedEventBytes}};
}
export function decodeCompositionEventTable(table){
  if(table?.schemaVersion!==1||table.encoding!=='exact_event_table_v1'||!Number.isSafeInteger(table.eventCount)||table.eventCount<1||!Array.isArray(table.groups))throw new Error('Invalid exact event table.');
  const restored=new Array(table.eventCount),seen=new Set();
  for(const group of table.groups){
    if(!kinds.has(group.kind)||!Array.isArray(group.columns)||new Set(group.columns).size!==group.columns.length||group.columns.includes('kind')||!Array.isArray(group.rows)||!Array.isArray(group.rationalColumns)||!group.dictionaries||typeof group.dictionaries!=='object')throw new Error('Invalid event table group.');
    if(stableJson(group.rationalColumns)!==stableJson(group.columns.filter(column=>rationalFields.has(column))))throw new Error('Invalid event table rational column declaration.');
    for(const row of group.rows){
      if(!Array.isArray(row)||row.length!==group.columns.length+1)throw new Error('Invalid event table row width.');
      const index=row[0];if(!Number.isSafeInteger(index)||index<0||index>=table.eventCount||seen.has(index))throw new Error('Invalid or duplicate event table index.');
      const event={kind:group.kind};
      group.columns.forEach((column,at)=>{
        const value=row[at+1];if(value===null)return;
        if(Object.hasOwn(group.dictionaries,column)){
          const dictionary=group.dictionaries[column];
          if(!Array.isArray(dictionary)||!Number.isSafeInteger(value)||value<0||value>=dictionary.length)throw new Error('Invalid event table dictionary reference.');
          event[column]=structuredClone(dictionary[value]);
        }else if(group.rationalColumns.includes(column)){
          if(!Array.isArray(value)||value.length!==2||!Number.isSafeInteger(value[0])||!Number.isSafeInteger(value[1])||value[1]<1)throw new Error('Invalid event table rational beat.');
          event[column]={n:value[0],d:value[1]};
        }else event[column]=structuredClone(value);
      });
      restored[index]=event;seen.add(index);
    }
  }
  if(seen.size!==table.eventCount)throw new Error('Incomplete event table.');
  return restored;
}
