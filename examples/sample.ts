import { encodeMatch, type MatchBundle } from '../src/bundle/match.js';
import type { Fixture, League, Team } from '../src/competition/register.js';

function school(id:string,caption:string):Team {
  return { id, group:'a',name:caption,sheet:[1,2,3,4,5,6].map(jersey=>({
    id:`${id}-${jersey}`,jersey,name:`合成队员 ${jersey}`,eligible:jersey!==6,
  })) };
}

function schedule(id:string,home:string,away:string,recorder:string):Fixture {
  return { id,home,away,recorder,half:300,maximum:750,substitutions:2,selections:[[1,2,3],[1,2,3]] };
}

export const league:League = {
  title:'河湾青少年联赛合成试赛',
  teams:[school('creek','小溪学校'),school('bay','湾边学校'),school('pine','松林学校')],
  fixtures:[
    schedule('creek-bay','creek','bay','field-one'),
    schedule('pine-creek','pine','creek','field-two'),
    schedule('bay-pine','bay','pine','field-one'),
  ],
};

export const first:MatchBundle = { match:'creek-bay',recorder:'field-one',serial:1,actions:[
  { sequence:1,second:0,kind:'start' },
  { sequence:2,second:34,kind:'goal',side:'home',actor:1,own:false },
  { sequence:3,second:155,kind:'card',side:'away',actor:2,card:'yellow' },
  { sequence:4,second:310,kind:'half' },
  { sequence:5,second:310,kind:'substitute',side:'home',out:1,into:4 },
  { sequence:6,second:310,kind:'resume' },
  { sequence:7,second:354,kind:'goal',side:'home',actor:4,own:false },
  { sequence:8,second:481,kind:'goal',side:'home',actor:3,own:true },
  { sequence:9,second:562,kind:'card',side:'away',actor:2,card:'yellow' },
  { sequence:10,second:610,kind:'finish' },
]};
export const second:MatchBundle = { match:'pine-creek',recorder:'field-two',serial:1,actions:[
  { sequence:1,second:0,kind:'start' },{ sequence:2,second:300,kind:'half' },
  { sequence:3,second:300,kind:'resume' },{ sequence:4,second:600,kind:'finish' },
]};
export const third:MatchBundle = { match:'bay-pine',recorder:'field-one',serial:2,actions:[
  { sequence:1,second:0,kind:'start' },
  { sequence:2,second:40,kind:'goal',side:'away',actor:3,own:false },
  { sequence:3,second:300,kind:'half' },{ sequence:4,second:300,kind:'resume' },
  { sequence:5,second:600,kind:'finish' },
]};
/** A referee review overturns the first goal, so the finished match ends 1-2. */
export const reviewed:MatchBundle = { match:'creek-bay',recorder:'field-one',serial:3,actions:[
  { sequence:1,second:0,kind:'start' },
  { sequence:2,second:34,kind:'goal',side:'home',actor:1,own:false },
  { sequence:3,second:120,kind:'card',side:'away',actor:2,card:'yellow' },
  { sequence:4,second:150,kind:'review',target:2,outcome:'overturned' },
  { sequence:5,second:310,kind:'half' },
  { sequence:6,second:310,kind:'resume' },
  { sequence:7,second:481,kind:'goal',side:'home',actor:3,own:true },
  { sequence:8,second:610,kind:'finish' },
]};
export function packet(bundle:MatchBundle=first):Buffer {
  return encodeMatch(structuredClone(bundle));
}
export function starting(bundle:MatchBundle=first,actions:number=4):MatchBundle {
  return {...bundle,actions:bundle.actions.slice(0,actions)};
}
