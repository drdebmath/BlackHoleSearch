import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initSync, Engine } from '../assets/wasm/ring_bhs.js?v=2';
import { Session } from '../assets/session.js';

initSync({ module: await readFile(new URL('../assets/wasm/ring_bhs_bg.wasm', import.meta.url)) });
const config = { nodes: 10, black_hole: 5, agents: 5, byzantine: [0], algorithm: 'one_two_two', launch_gap: 1 };
const ffb = { ...config, algorithm: 'two_forward_one_back' };
function finish(s) { while (!s.state.demo_complete) { assert.ok(s.cursor < 650); s.advance(); } }
function advance(s, count) { for (let i = 0; i < count; i++) s.advance(); }

test('compiled Wasm follows solo, first cautious pair, then conditional second pair', () => {
  const s = new Session(config);
  advance(s,10);
  assert.deepEqual(s.state.agents.slice(1).map(a=>a.node),[0,0,0,0]);
  assert.equal(s.state.pair_released[0],11);
  assert.equal(s.state.pair_released[1],null);
  s.advance(); assert.deepEqual(s.state.agents.slice(1).map(a=>a.node),[1,0,0,0]);
  s.advance(); assert.deepEqual(s.state.agents.slice(1).map(a=>a.node),[0,0,0,0]);
  s.advance(); assert.deepEqual(s.state.agents.slice(1).map(a=>a.node),[1,1,0,0]);
  finish(s);
  assert.equal(s.state.inferred_hole,5);
  assert.deepEqual(s.state.support[5],[1,3]);
  assert.ok(s.state.pair_released[1]>s.state.pair_released[0]);
  assert.equal(s.state.agents.filter(a=>a.alive&&!a.byzantine).length,2);
  s.dispose();
});

test('a local discovery does not give home agents remote knowledge', () => {
  const s = new Session({...config,byzantine:[]});
  while(s.state.inferred_hole===null) s.advance();
  assert.equal(s.state.agents[2].known_hole,5);
  assert.equal(s.state.agents[3].node,0);
  assert.equal(s.state.agents[3].known_hole,null);
  assert.equal(s.state.agents[4].known_hole,null);
  finish(s);
  assert.equal(s.state.pair_released[1],null);
  assert.ok(s.state.agents.filter(a=>a.alive).every(a=>a.known_hole===5));
  s.dispose();
});

test('a Byzantine follower can suppress the home report but cannot suppress P2 activation', () => {
  const s=new Session({...config,byzantine:[2]});
  finish(s);
  assert.ok(s.state.pair_released[1]);
  assert.deepEqual(s.state.support[5],[0,1]);
  assert.equal(s.state.agents.filter(a=>!a.alive).length,2);
  assert.ok(s.state.agents[3].alive);
  s.dispose();
});

test('patrol continues beyond the first completed period without new losses', () => {
  const s=new Session(config);finish(s);
  const losses=s.state.agents.filter(a=>!a.alive).length;
  advance(s,2*(config.nodes-2));
  assert.equal(s.state.patrol_cycles,2);
  assert.equal(s.state.agents.filter(a=>!a.alive).length,losses);
  assert.ok(s.state.agents.filter(a=>a.alive).every(a=>a.seen.filter(Boolean).length===9));s.dispose();
});

test('rewinding and replaying reproduces exactly the same Rust state', () => {
  for(const c of [config,ffb]) {
    const s=new Session(c);s.setPolicy(0,'false1');finish(s);
    const final=s.engine.snapshot(),length=s.cursor;
    for(const round of [0,1,3,10]) {s.seek(round);while(s.cursor<length)s.advance();assert.equal(s.engine.snapshot(),final);}
    s.dispose();
  }
});

test('a new action at an earlier round branches the run without altering prescribed movement', () => {
  const s=new Session(config);finish(s);s.seek(0);
  s.advance([{agent:0,action:'false1'}]);
  assert.equal(s.transitions.length,1);
  assert.equal(s.state.agents[0].node,1);
  assert.equal(s.state.decisions[0].action,'false1');
  assert.equal(s.state.board[0].kind,'warning');
  finish(s);assert.equal(s.state.inferred_hole,5);s.dispose();
});

test('both algorithm run files preserve decisions, cursor, defaults, and future rules', () => {
  for(const c of [config,ffb]) {
    const s=new Session(c);s.setPolicy(0,'alternate');s.setOverride({event:999,agent:0,action:'false1'});
    finish(s);s.seek(10);
    const data=JSON.parse(JSON.stringify(s.export()));const restored=Session.import(data);
    assert.deepEqual(restored.export(),data);assert.equal(restored.engine.snapshot(),s.engine.snapshot());
    finish(s);finish(restored);assert.equal(restored.engine.snapshot(),s.engine.snapshot());restored.dispose();s.dispose();
  }
});

test('illegal explicit lies stop atomically while defaults fall back to silence', () => {
  const s=new Session({...config,black_hole:1});s.setPolicy(0,'false0');
  assert.equal(s.resolve(s.state.pending[0]),'silence');s.setOverride({event:0,agent:0,action:'false0'});
  assert.throws(()=>s.advance(),/actual black hole/);assert.equal(s.cursor,0);
  s.removeOverride(0,0);s.advance();assert.equal(s.state.decisions[0].action,'silence');s.dispose();
});

test('editing recorded past or future events invalidates the affected continuation', () => {
  const s=new Session(config);finish(s);s.seek(0);
  const frame=s.frames.findIndex(f=>f.phase==='write'&&f.event===2);
  s.setOverride({event:2,agent:0,action:'false1'});
  assert.equal(s.cursor,0);assert.equal(s.transitions.length,frame);
  finish(s);s.setOverride({event:0,agent:0,action:'false1'});
  assert.equal(s.cursor,0);assert.equal(s.transitions.length,0);s.advance();
  assert.equal(s.state.decisions[0].action,'false1');s.dispose();
});

test('waiting agents cannot write and forbidden actions or forged IDs are rejected', () => {
  const waiting=new Session({...config,byzantine:[4]});assert.equal(waiting.state.pending.length,0);
  assert.throws(()=>waiting.advance([{agent:4,action:'silence'}]));waiting.dispose();
  assert.throws(()=>new Engine(JSON.stringify({...config,movement:'arbitrary'})));
  const s=new Session(config);
  for(const batch of [[{agent:4,action:'silence'}],[{agent:0,action:'teleport'}],[{agent:0,action:'silence',node:5}],[{agent:0,action:'silence'},{agent:0,action:'false0'}]]) assert.throws(()=>s.advance(batch));
  assert.equal(s.cursor,0);s.dispose();
});

test('import rejects old algorithms, tampering, and malformed schedules', () => {
  const s=new Session(config);s.advance();const copy=()=>structuredClone(s.export());
  let d=copy();d.transitions[0][0].action='false_safe';assert.throws(()=>Session.import(d));
  d=copy();d.cursor=100;assert.throws(()=>Session.import(d));
  d=copy();d.overrides.push({event:0,agent:4,action:'silence'});assert.throws(()=>Session.import(d));
  d=copy();d.version=1;assert.throws(()=>Session.import(d));
  d=copy();d.protocol='two_forward_one_back';assert.throws(()=>Session.import(d));
  d=copy();d.config.launch_gap=-1;assert.throws(()=>Session.import(d));s.dispose();
});

test('every walker follows F,F,B with its own launch round, including Byzantine agents', () => {
  const s=new Session({...ffb,nodes:20,black_hole:18,byzantine:[2],launch_gap:1});
  for(let round=1;round<=12;round++) {
    s.advance();
    for(const a of s.state.agents) {
      const moves=Math.max(0,round-a.id);
      const position=Math.floor(moves/3)+[0,1,2][moves%3];
      assert.equal(a.node,position,`A${a.id+1}, round ${round}`);
      assert.ok(a.alive);
    }
  }
  assert.ok(s.state.board.some(m=>m.kind==='back'));
  s.dispose();
});

test('simultaneous F,F,B starts retain honest failure instead of fabricating success', () => {
  const s=new Session({...ffb,launch_gap:0});finish(s);
  assert.equal(s.state.phase,'done');assert.equal(s.state.agents.filter(a=>a.alive).length,0);
  assert.equal(s.state.inferred_hole,null);assert.equal(s.state.patrol_cycles,0);
  assert.throws(()=>s.advance(),/destroyed/);s.dispose();
});

test('a three-round F,F,B launch gap can leave surviving readers of backward obligations', () => {
  const s=new Session({...ffb,launch_gap:3,byzantine:[]});finish(s);
  assert.equal(s.state.inferred_hole,5);assert.ok(s.state.agents.some(a=>a.alive));
  assert.ok(s.state.support[5].length>=2);assert.equal(s.state.patrol_cycles,1);s.dispose();
});

test('varied all-agent runs never certify safe nodes or silently alter the movement cycle', () => {
  for(const nodes of [3,5,9,20,40]) for(const bh of [1,nodes-1]) for(const gap of [0,1,3,8]) {
    const s=new Session({...ffb,nodes,black_hole:bh,launch_gap:gap,byzantine:[1]});s.setPolicy(1,'alternate');finish(s);
    if(s.state.inferred_hole!==null) {assert.equal(s.state.inferred_hole,bh);assert.ok(s.state.support[bh].length>=2);}
    s.state.edges.forEach((edge,i)=>{if(edge==='dangerous')assert.ok(i===bh||(i+1)%nodes===bh);});
    assert.ok(s.state.agents.filter(a=>a.alive).every(a=>a.node!==bh));s.dispose();
  }
});
