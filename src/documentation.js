import {configValue} from './config.js';

// Suggestions are conditional on changed facts. Project rules determine actual writes.
export function documentationPlan(root, event='no-change') {
  const events={
    'no-change':[],
    'task-completed':['registry','checkpoint'],
    'specification-changed':['specification'],
    'milestone':['checkpoint'],
  };
  if (!Object.hasOwn(events,event)) throw new Error('Unknown documentation event');
  const mode=configValue(root,'documentation.mode')[1];
  if (!['lean','standard','comprehensive'].includes(mode)) {
    return {mode:'existing',event,records:null};
  }
  const records=[...events[event]];
  if (mode!=='lean' && event==='milestone') records.push('progress-summary');
  if (mode==='comprehensive' && event==='task-completed') records.push('task-evidence');
  return {mode,event,records};
}
