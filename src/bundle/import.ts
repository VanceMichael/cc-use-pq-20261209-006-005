import { encodeMatch, MAX_EVENTS, MAX_SECOND, type Action } from './match.js';
import { int, key, MatchError, name } from './wire.js';
import { list, object } from '../competition/register.js';

function side(value: unknown): 'home' | 'away' {
  if (value !== 'home' && value !== 'away') {
    throw new MatchError('invalid','participant side must be home or away');
  }
  return value;
}

function action(value: unknown,index: number): Action {
  const data = object(value,'match action');
  const base = { sequence:index+1,second:int(data.second,'event time',0,MAX_SECOND) };
  if (data.sequence !== undefined && data.sequence !== base.sequence) {
    throw new MatchError('invalid','sequence does not match written order');
  }
  const kind = data.kind;
  switch (kind) {
    case 'start':
    case 'half':
    case 'resume':
    case 'finish':
      return {...base,kind};
    case 'goal':
      if (typeof data.own !== 'boolean') {
        throw new MatchError('invalid','goal must indicate whether it was an own goal');
      }
      return {...base,kind,side:side(data.side),actor:int(data.actor,'player jersey',1,99),own:data.own};
    case 'card':
      if (data.card !== 'red' && data.card !== 'yellow') {
        throw new MatchError('invalid','unknown card type');
      }
      return {...base,kind,side:side(data.side),actor:int(data.actor,'player jersey',1,99),card:data.card};
    case 'substitute':
      return {...base,kind,side:side(data.side),out:int(data.out,'outgoing jersey',1,99),
        into:int(data.into,'incoming jersey',1,99)};
    case 'remark':
      return {...base,kind,text:name(data.text,'technical remark',512)};
    case 'review':
      if (data.outcome !== 'upheld' && data.outcome !== 'overturned') {
        throw new MatchError('invalid','review outcome must be upheld or overturned');
      }
      return {...base,kind,target:int(data.target,'reviewed event sequence',1,MAX_EVENTS),outcome:data.outcome};
    default:
      throw new MatchError('invalid','unknown match event');
  }
}

export function compileBundle(value: unknown): Buffer {
  const data = object(value,'editable match bundle');
  return encodeMatch({
    match:key(data.match,'fixture reference'),
    recorder:key(data.recorder,'recorder reference'),
    serial:int(data.serial,'device serial',1,0xffffffff),
    actions:list(data.actions,'event',1,MAX_EVENTS).map(action),
  });
}
