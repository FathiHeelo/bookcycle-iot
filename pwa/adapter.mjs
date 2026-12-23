// A portable frontend adapter; no Firebase writes or AI credentials here.
export function createBookCycleApi(baseUrl = 'http://localhost:3001') {
  const base=baseUrl.replace(/\/$/,'');
  async function request(path,body) {
    const response=await fetch(base+path,body===undefined?{}:{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await response.json();
    if(!response.ok) throw new Error(data.error || 'API_' + response.status);
    return data;
  }
  return {
    locker:()=>request('/api/lockers/L01'),
    listings:()=>request('/api/listings'),
    logs:()=>request('/api/logs'),
    createDraft:({userId,title,category,description})=>request('/api/drafts',{userId,title,category,description}),
    access:({requestId,userId,action,listingId,qr})=>{
      if(!['L01','bookcycle://locker/L01'].includes(qr)) throw new Error('INVALID_LOCKER_QR');
      return request('/api/operations',{requestId,userId,action,listingId});
    },
    operation:id=>request('/api/operations/'+encodeURIComponent(id)),
    review:({userId,confirmedPresence,note})=>request('/api/review',{userId,confirmedPresence,note})
  };
}
