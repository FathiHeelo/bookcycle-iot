import test from 'node:test';
import assert from 'node:assert/strict';
import { LockerService } from '../backend/store.mjs';

function harness() {
  let time=1000, seq=0, boot=10, session=20, lease=100, occupied=false;
  const service=new LockerService({now:()=>time});
  function msg(kind, fields={}) {
    const p={locker_id:'L01',boot_id:boot,session_id:session,seq:++seq,door:'CLOSED',
      valid:true,presence:occupied?'PRESENT':'EMPTY',distance_cm:occupied?8:35,
      operation:'IDLE',health:'HEALTHY',lock_commanded:'LOCKED',alert:false,operation_id:'',event:'TELEMETRY',...fields};
    return service.ingest(kind,p);
  }
  function ack(c,result='ACCEPTED') {
    msg('ack',{command_id:c.command_id,operation_id:c.operation_id,result});
  }
  function poll() {return service.dispatch(true).command?.payload;}
  function heartbeat(health='HEALTHY') {msg('heartbeat',{health,lease_id:++lease});}
  function sync() {
    service.dispatch(true);
    heartbeat('RECOVERY');
    const c=poll();
    assert.equal(c.action,'SYNC');
    ack(c);
    msg('sync',{event:'RECOVERY_COMPLETE'});
    assert.equal(service.status().available,true);
  }
  function renew() {heartbeat();const c=poll();assert.equal(c.action,'LEASE');ack(c);}
  const draft=()=>service.draft({userId:'student-01',title:'Calculus',category:'Book'});
  function start(action,listingId,key='first') {
    const op=service.request({requestId:key,userId:action==='DEPOSIT'?'student-01':'student-02',action,listingId});
    assert.ok(op);
    const c=poll();
    assert.equal(c.operation_id,op.id);
    ack(c);
    msg('event',{operation_id:op.id,event:action==='DEPOSIT'?'DEPOSIT_STARTED':'PICKUP_STARTED',operation:action==='DEPOSIT'?'DEPOSITING':'COLLECTING',lock_commanded:'UNLOCKED'});
    return op;
  }
  function finish(op, {noChange=false,skipDoor=false}={}) {
    const opName=op.action==='DEPOSIT'?'DEPOSITING':'COLLECTING';
    if (!skipDoor) msg('event',{operation:opName,door:'OPEN',event:'DOOR_OPENED',operation_id:op.id,lock_commanded:'UNLOCKED'});
    if (!noChange) occupied=op.action==='DEPOSIT';
    if (!skipDoor) msg('event',{operation:opName,door:'CLOSED',event:'DOOR_CLOSED',operation_id:op.id,lock_commanded:'UNLOCKED'});
    return msg('event',{event:noChange?'NO_CHANGE':op.action==='DEPOSIT'?'DEPOSIT_CONFIRMED':'PICKUP_CONFIRMED',operation_id:op.id});
  }
  return {service,msg,ack,poll,heartbeat,sync,renew,draft,start,finish,
    advance:ms=>time+=ms, gap:()=>seq++, changeSession:()=>{session++;seq=0;},
    setOccupied:value=>occupied=value};
}

test('normal deposit then collection; idempotent request and completion',()=>{
  const h=harness();h.sync();
  const d=h.draft(), op=h.start('DEPOSIT',d.id);
  assert.equal(h.service.request({requestId:'first',userId:'student-01',action:'DEPOSIT',listingId:d.id}).id,op.id);
  assert.equal(h.service.listings().length,0);
  const r=h.finish(op);
  assert.equal(h.service.listings()[0].title,'Calculus');
  assert.equal(h.service.operation(op.id).status,'COMPLETED');
  assert.equal(h.service.ingest('event',{...h.service.state().snapshot}).accepted,false);
  h.renew();
  const p=h.start('PICKUP',d.id,'pickup');
  h.finish(p);
  assert.equal(h.service.listings().length,0);
  assert.equal(h.service.get('SELECT status,collector FROM listings WHERE id=?',d.id).collector,'student-02');
  assert.ok(r.accepted); h.service.close();
});

test('two students request one locker: exactly one accepted',()=>{
  const h=harness();h.sync();const a=h.draft(),b=h.draft();
  const first=h.service.request({requestId:'1',userId:'student-01',action:'DEPOSIT',listingId:a.id});
  assert.ok(first);
  const second=h.service.request({requestId:'2',userId:'student-01',action:'DEPOSIT',listingId:b.id});
  assert.equal(second,null);
  assert.equal(h.service.all('SELECT * FROM operations').length,1);h.service.close();
});

test('no change leaves draft unpublished and pickup listing published',()=>{
  const h=harness();h.sync();const d=h.draft(),a=h.start('DEPOSIT',d.id);
  h.finish(a,{noChange:true});
  assert.equal(h.service.operation(a.id).status,'NO_CHANGE');
  assert.equal(h.service.listings().length,0);
  h.renew();const b=h.start('DEPOSIT',d.id,'deposit2');h.finish(b);
  h.renew();const c=h.start('PICKUP',d.id,'pickup');h.finish(c,{noChange:true});
  assert.equal(h.service.operation(c.id).status,'NO_CHANGE');
  assert.equal(h.service.listings().length,1);h.service.close();
});

test('missing door sequence cannot commit',()=>{
  const h=harness();h.sync();const d=h.draft(),a=h.start('DEPOSIT',d.id);
  h.finish(a,{skipDoor:true});
  assert.equal(h.service.operation(a.id).status,'REVIEW');
  assert.equal(h.service.listings().length,0);h.service.close();
});

test('gap during active operation keeps pending for review',()=>{
  const h=harness();h.sync();const d=h.draft(),a=h.start('DEPOSIT',d.id);
  h.gap(); h.msg('telemetry',{operation:'DEPOSITING'});
  assert.equal(h.service.operation(a.id).status,'REVIEW');
  assert.equal(h.service.status().available,false);h.service.close();
});

test('heartbeat timeout prevents access; fresh sync restores it',()=>{
  const h=harness();h.sync();h.advance(16000);h.service.dispatch(true);
  assert.equal(h.service.status().available,false);
  h.sync();assert.equal(h.service.status().available,true);h.service.close();
});

test('gateway timeout and MQTT loss during operation keep review',()=>{
  const h=harness();h.sync();const a=h.start('DEPOSIT',h.draft().id);
  h.service.dispatch(false);
  assert.equal(h.service.operation(a.id).status,'REVIEW');
  assert.equal(h.service.status().available,false);h.service.close();
});

test('device reboot rejects old session and preserves active operation',()=>{
  const h=harness();h.sync();const a=h.start('DEPOSIT',h.draft().id);
  const old=h.service.state().snapshot;
  h.changeSession();h.msg('sync',{event:'SYNC_REQUIRED',health:'RECOVERY'});
  assert.equal(h.service.operation(a.id).status,'REVIEW');
  assert.equal(h.service.ingest('event',old).reason,'STALE_SESSION');h.service.close();
});

test('sensor invalid, unexpected occupancy, and review require confirmed snapshot',()=>{
  const h=harness();h.sync();
  h.msg('telemetry',{valid:false,presence:'UNKNOWN',distance_cm:null});
  assert.equal(h.service.status().available,false);
  h.setOccupied(true);h.msg('telemetry');
  assert.equal(h.service.status().health,'REVIEW');
  assert.throws(()=>h.service.review({userId:'student-01',confirmedPresence:'PRESENT',note:'verified contents'}),/RECONCILE/);
  h.setOccupied(false);h.msg('telemetry');
  assert.equal(h.service.review({userId:'student-01',confirmedPresence:'EMPTY',note:'verified empty'}).available,false);
  h.sync();h.service.close();
});

test('ack loss times out, no repeated command',()=>{
  const h=harness();h.sync();const d=h.draft();
  const a=h.service.request({requestId:'lost',userId:'student-01',action:'DEPOSIT',listingId:d.id});
  assert.equal(h.poll().operation_id,a.id);
  assert.equal(h.poll(),undefined);
  h.advance(11000);h.service.dispatch(true);
  assert.equal(h.service.operation(a.id).status,'REVIEW');
  assert.equal(h.service.listings().length,0);h.service.close();
});

test('invalid sensor JSON and mock identity rejected',()=>{
  const h=harness();
  assert.throws(()=>h.msg('heartbeat',{distance_cm:-5,lease_id:1}),/INVALID_DISTANCE/);
  assert.throws(()=>h.service.draft({userId:'real student',title:'book'}),/SELECT_MOCK_USER/);
  h.service.close();
});

test('backend restart preserves ambiguous operation in SQLite',async()=>{
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const folder=await mkdtemp(join(tmpdir(),'bookcycle-restart-'));
  const path=join(folder,'persist.sqlite');
  const service=new LockerService({path});
  // Persist a pending operation, representing the state left at a sudden restart.
  const draft=service.draft({userId:'student-01',title:'Calculus'});
  service.run("INSERT INTO operations(id,request_id,action,listing_id,user_id,status,created,updated) VALUES (?,?,?,?,?,'ACTIVE',?,?)",
    'pending','pending-request','DEPOSIT',draft.id,'student-01',Date.now(),Date.now());
  service.close();
  const reopened=new LockerService({path});
  assert.equal(reopened.operation('pending').status,'REVIEW');
  assert.equal(reopened.status().available,false);
  assert.equal(reopened.get('SELECT status FROM listings WHERE id=?',draft.id).status,'DRAFT');
  reopened.close();await rm(folder,{recursive:true,force:true});
});

test('manual recovery records explicit reviewed completion once',()=>{
  const h=harness();h.sync();const d=h.draft(),a=h.start('DEPOSIT',d.id);
  h.service.dispatch(false);
  h.service.dispatch(true);
  h.setOccupied(true);h.msg('heartbeat',{lease_id:900,health:'RECOVERY'});
  assert.equal(h.service.operation(a.id).status,'REVIEW');
  h.service.review({userId:'student-02',confirmedPresence:'PRESENT',note:'Verified deposited item'});
  assert.equal(h.service.operation(a.id).status,'REVIEW_CONFIRMED');
  assert.equal(h.service.listings().length,1);
  assert.throws(()=>h.service.review({userId:'student-02',confirmedPresence:'PRESENT',note:'duplicate review'}),/REVIEW_REQUIRES/);
  h.service.close();
});
