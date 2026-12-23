import { createBookCycleApi } from './adapter.mjs';
const api=createBookCycleApi(location.origin);
const byId=id=>document.getElementById(id);
let draft=null, currentOperation=null, state=null, busy=false, refreshing=false;
const value=id=>byId(id).value;
const notice=text=>byId('notice').textContent=text;

// Render only backend-confirmed state; the console does not control the servo.
async function refresh() {
  if(refreshing) return;
  refreshing=true;
  try {
    const [locker,listings,logs]=await Promise.all([api.locker(),api.listings(),api.logs()]);
    state=locker;
    byId('status').textContent=locker.health+(locker.available?' · available':' · unavailable');
    byId('details').textContent='Presence: '+locker.presence+' | Door: '+locker.door+' | '+locker.operation;
    byId('deposit').disabled=busy || !draft || draft.owner!==value('student') || !locker.available || locker.presence!=='EMPTY';
    byId('review').disabled=busy || locker.health!=='REVIEW' || locker.door!=='CLOSED' || !locker.valid;
    byId('listings').replaceChildren();
    if(!listings.length) {
      const item=document.createElement('li');item.textContent='No published item.';byId('listings').append(item);
    }
    for(const listing of listings) {
      const item=document.createElement('li');
      item.textContent=listing.title+' · '+listing.category;
      const button=document.createElement('button');button.textContent='Request pickup';
      button.disabled=busy || !listing.available;
      button.onclick=()=>perform('PICKUP',listing.id);item.append(button);byId('listings').append(item);
    }
    if(currentOperation) byId('operation').textContent=JSON.stringify(await api.operation(currentOperation),null,2);
    byId('logs').textContent=logs.slice(0,15).map(x=>new Date(x.at).toLocaleTimeString()+' '+x.event).join('\n');
  } catch(e) {
    state=null;byId('status').textContent='Backend unavailable';
    byId('deposit').disabled=true;byId('review').disabled=true;byId('listings').replaceChildren();
  } finally {refreshing=false;}
}
async function task(run) {
  if(busy) return;busy=true;
  try{await run();}catch(e){notice(e.message);}
  finally{busy=false;await refresh();}
}
function perform(action,listingId) {
  return task(async()=>{
    const op=await api.access({requestId:crypto.randomUUID(),userId:value('student'),action,listingId,qr:value('qr')});
    currentOperation=op.id;notice('Request accepted for processing. Wait for the start event before moving the virtual door.');
  });
}
byId('draft').onclick=()=>task(async()=>{
  draft=await api.createDraft({userId:value('student'),title:value('title'),category:value('category'),description:'Manual demo draft'});
  byId('draftId').textContent='Draft: '+draft.title;notice('Draft saved; not published yet.');
});
byId('deposit').onclick=()=>draft && perform('DEPOSIT',draft.id);
byId('review').onclick=()=>task(async()=>{
  await api.review({userId:value('student'),confirmedPresence:value('presence'),note:value('note')});
  notice('Review recorded. Await fresh synchronization.');
});
byId('student').onchange=refresh;
await refresh();setInterval(refresh,1500);
