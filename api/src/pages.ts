/**
 * Two small customer-facing demo pages served by the Front Door:
 *  - /api/consent : the customer grants their AI assistant a mandate (stands in for a real "Connect your assistant" OAuth screen)
 *  - /api/phone   : the customer's phone, where step-up requests arrive for approval
 * The demo passcode stands in for the customer's real sign-in.
 */
const STYLE = `
:root{--ink:#1b1f24;--muted:#5b6570;--line:#dde2e7;--bg:#f6f7f9;--card:#fff;--accent:#0f6cbd;--ok:#0e7a3e;--bad:#b3261e}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 "Segoe UI",system-ui,sans-serif;color:var(--ink);background:var(--bg)}
main{max-width:560px;margin:32px auto;padding:0 16px}h1{font-size:22px;margin:0 0 4px}p.sub{color:var(--muted);margin:0 0 20px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px;margin-bottom:16px}
label{display:block;font-weight:600;margin:12px 0 4px}input,select{width:100%;padding:9px 10px;border:1px solid var(--line);border-radius:8px;font:inherit}
.row{display:flex;gap:12px}.row>div{flex:1}.scopes label{font-weight:400;display:flex;gap:8px;align-items:center;margin:6px 0}.scopes input{width:auto}
button{background:var(--accent);color:#fff;border:0;border-radius:8px;padding:10px 16px;font:inherit;font-weight:600;cursor:pointer}
button.secondary{background:#fff;color:var(--ink);border:1px solid var(--line)}button.deny{background:var(--bad)}button.ok{background:var(--ok)}
textarea{width:100%;height:110px;font:12px ui-monospace,Consolas,monospace;border:1px solid var(--line);border-radius:8px;padding:8px}
.muted{color:var(--muted);font-size:13px}.err{color:var(--bad);font-weight:600}.pill{display:inline-block;background:#eef4fb;color:var(--accent);border-radius:99px;padding:2px 10px;font-size:12px;font-weight:600}
.req{border-left:4px solid var(--accent)}.actions{display:flex;gap:8px;margin-top:12px}
`;

export function consentPage(): string {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect your AI assistant · Contoso</title><style>${STYLE}</style></head><body><main>
<h1>Connect your AI assistant</h1>
<p class="sub">Let a personal assistant contact Contoso support for you, with limits you choose. You can let a mandate expire at any time.</p>
<form class="card" id="f">
  <div class="row"><div><label for="c">Customer</label><select id="c"><option value="C-1042">Maya Rao (C-1042)</option><option value="C-2077">Leo Park (C-2077)</option></select></div>
  <div><label for="p">Passcode <span class="muted">(demo sign-in)</span></label><input id="p" type="password" inputmode="numeric" autocomplete="off"></div></div>
  <div class="row"><div><label for="a">Assistant id</label><input id="a" value="pip-assistant"></div><div><label for="o">Operator</label><input id="o" value="Pip Labs"></div></div>
  <label>The assistant may</label>
  <div class="scopes">
    <label><input type="checkbox" value="orders.read" checked> See my orders and their status</label>
    <label><input type="checkbox" value="returns.create" checked> Start returns</label>
    <label><input type="checkbox" value="refunds.request"> Request refunds</label>
    <label><input type="checkbox" value="profile.write"> Change delivery addresses <span class="muted">(I approve each one)</span></label>
  </div>
  <div class="row"><div><label for="m">Refund limit without asking me</label><input id="m" type="number" min="0" value="100"></div>
  <div><label for="t">Valid for</label><select id="t"><option value="3600">1 hour</option><option value="86400">24 hours</option><option value="300">5 minutes</option></select></div></div>
  <div class="actions"><button type="submit">Grant mandate</button></div>
  <p class="err" id="e"></p>
</form>
<div class="card" id="out" hidden>
  <span class="pill">Mandate issued</span>
  <p id="sum"></p>
  <label for="tok">Give this to your assistant</label><textarea id="tok" readonly></textarea>
  <div class="actions"><button class="secondary" id="copy" type="button">Copy</button></div>
</div>
<p class="muted">Signed ES256 JWT · RFC 8693 actor claim · public key at <a href="./jwks">/api/jwks</a></p>
</main><script>
const $=id=>document.getElementById(id);
$('f').onsubmit=async ev=>{ev.preventDefault();$('e').textContent='';
 const scopes=[...document.querySelectorAll('.scopes input:checked')].map(x=>x.value);
 const r=await fetch('./consent',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({customerId:$('c').value,passcode:$('p').value,agentId:$('a').value,operator:$('o').value,scopes,maxAmount:$('m').value,ttlSeconds:$('t').value})});
 const b=await r.json(); if(!r.ok){$('e').textContent=b.error||'Failed';return}
 $('out').hidden=false;$('tok').value=b.token;
 $('sum').textContent=b.claims.agentId+' ('+b.claims.operator+') may: '+(b.claims.scopes.join(', ')||'nothing')+(b.claims.maxAmount!==null?' · limit '+b.claims.maxAmount:'')+' · until '+new Date(b.claims.expiresAt).toLocaleString();};
$('copy').onclick=()=>navigator.clipboard.writeText($('tok').value);
</script></body></html>`;
}

export function phonePage(): string {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Contoso app · approvals</title><style>${STYLE} main{max-width:400px}</style></head><body><main>
<h1>Contoso</h1><p class="sub">Approvals for requests your AI assistant makes</p>
<div class="card" id="login"><div class="row"><div><label for="c">Customer</label><select id="c"><option value="C-1042">Maya Rao</option><option value="C-2077">Leo Park</option></select></div>
<div><label for="p">Passcode</label><input id="p" type="password" inputmode="numeric"></div></div><div class="actions"><button id="go">Open</button></div><p class="err" id="e"></p></div>
<div id="list"></div>
</main><script>
const $=id=>document.getElementById(id);let who=null;
const qs=new URLSearchParams(location.search);if(qs.get('customerId')){$('c').value=qs.get('customerId');}if(qs.get('passcode')){$('p').value=qs.get('passcode');}
async function load(){if(!who)return;const r=await fetch('./stepups?customerId='+encodeURIComponent(who.c)+'&passcode='+encodeURIComponent(who.p));const b=await r.json();
 if(!r.ok){$('e').textContent=b.error;who=null;$('login').hidden=false;return}
 $('list').innerHTML=b.pending.length?'':'<p class="muted">No requests waiting.</p>';
 for(const s of b.pending){const d=document.createElement('div');d.className='card req';
  d.innerHTML='<span class="pill"></span><p><b></b></p><p class="muted"></p><div class="actions"><button class="ok">Approve</button><button class="deny">Decline</button></div>';
  d.querySelector('.pill').textContent=s.code;d.querySelector('b').textContent=s.agentId+' ('+s.operator+') asks: '+s.detail;
  d.querySelector('.muted').textContent='Expires '+new Date(s.expiresAt).toLocaleTimeString();
  const [ok,no]=d.querySelectorAll('button');ok.onclick=()=>decide(s.code,true);no.onclick=()=>decide(s.code,false);$('list').appendChild(d);}}
async function decide(code,approve){await fetch('./stepups/'+code+'/decision',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({customerId:who.c,passcode:who.p,approve})});load();}
$('go').onclick=()=>{who={c:$('c').value,p:$('p').value};$('e').textContent='';$('login').hidden=true;load();};
if(qs.get('passcode'))$('go').click();
setInterval(load,3000);
</script></body></html>`;
}
