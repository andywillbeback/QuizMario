'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash, webcrypto } = require('node:crypto');

const root = path.join(__dirname, '..', 'grok', 'als');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const scriptTags = html => Array.from(html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi));
const [configTag] = scriptTags(html).filter(([, attrs]) => attrs.includes('id="als-choice-config"'));
const config = JSON.parse(configTag[2]);
const [app] = scriptTags(html).filter(([, attrs]) => !attrs.includes('type="application/json"'));
const shell = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');

function checkPublicBuild() {
  assert.deepEqual(Object.keys(config).sort(), ['account','intro','key','pin','receiver','spotlight','url']);
  assert.match(config.key, /^sb_publishable_[\w-]+$/);
  assert.equal(new URL(config.url).origin, config.url);
  assert.equal(new URL(config.spotlight).origin, config.spotlight);
  assert.equal(config.pin.kty, 'EC');
  assert.equal(config.pin.crv, 'P-256');
  assert.equal(config.receiver.crv,'P-256');
  assert.ok(!config.receiver.d && config.receiver.x !== config.pin.x);
  assert.ok(!Object.hasOwn(config.pin, 'd'));
  for (const field of ['x','y']) assert.equal(Buffer.from(config.pin[field], 'base64url').length, 32);

  const [, policy] = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/);
  const directives = new Map(policy.replace(/&#x27;|&#39;|&apos;/g, "'").split(';').map(part => {
    const [name,...values] = part.trim().split(/\s+/);
    return [name, values];
  }));
  const inline = [html, config.intro, config.account].flatMap(scriptTags)
    .filter(([, attrs]) => !/\b(?:type="application\/json"|src=)/i.test(attrs));
  const hashes = inline.map(([, , text]) => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'");
  assert.deepEqual(new Set(directives.get('script-src')), new Set(["'self'", ...hashes]), 'CSP must authorize each actual script by its content');
  for (const directive of ['base-uri','default-src']) assert.deepEqual(directives.get(directive), ["'none'"]);
  assert.deepEqual(new Set(directives.get('connect-src')), new Set([config.url, 'https://*.trycloudflare.com']));

  const refs = scriptTags(config.account).map(([, attrs]) => attrs.match(/\bsrc="([^"]+)"/)?.[1]).filter(Boolean);
  const preloads = [...shell.matchAll(/<link\b[^>]*rel="preload"[^>]*>/gi)].map(([tag]) => tag.match(/href="([^"]+)"/)[1]);
  assert.deepEqual(preloads.sort(), refs.slice().sort());
  const assets = fs.readdirSync(path.join(root, 'entry-assets')).filter(name => /\.js$/.test(name));
  for (const asset of assets) {
    const [, fingerprint] = asset.match(/^[a-z0-9-]+-([0-9a-f]{16})\.js$/);
    const data = fs.readFileSync(path.join(root, 'entry-assets', asset));
    assert.equal(createHash('sha256').update(data).digest('hex').slice(0,16), fingerprint, asset);
  }
  assert.equal(refs.filter(ref => /\/account-[0-9a-f]{16}\.js$/.test(ref)).length, 1);
  assert.equal(refs.filter(ref => /\/supabase-[0-9a-f]{16}\.js$/.test(ref)).length, 1);
  for (const ref of refs) assert.ok(assets.some(file => ref === './entry-assets/' + file));
  for (const field of ['email','password']) {
    const [, tag] = config.account.match(new RegExp('(<input\\b[^>]*id="' + field + '"[^>]*>)'));
    assert.doesNotMatch(tag, /\bvalue="[^"]+"/i);
  }
  for (const id of ['cover','enter','work','account','lesson','prompt','choices','send','next','note','feedback','explain','lexical','model','recover','resume','switch-course','replay','sound','motion']) {
    assert.equal(shell.split('id="' + id + '"').length, 2, 'single ' + id);
  }
  for (const section of ['grammar','notebook','papers','practice','tutor']) assert.ok(shell.includes('data-go="' + section + '"'));
  assert.match(shell, /<main\b[^>]*id="lesson"[^>]*\bhidden\b[^>]*>/);
  for (const id of ['prompt','choices','feedback','explain']) {
    assert.match(shell, new RegExp('<(\\w+)\\b[^>]*id="' + id + '"[^>]*>\\s*</\\1>'));
  }
}

function storage(source) {
  const values = new Map();
  for (let i=0; source && i<source.length; i++) {
    const key = source.key(i);
    values.set(key,source.getItem(key));
  }
  return {get length(){return values.size;},key(index){return [...values.keys()][index] ?? null;},
    getItem(key){return values.get(String(key)) ?? null;},setItem(key,value){values.set(String(key),String(value));},
    removeItem(key){values.delete(String(key));},clear(){values.clear();}};
}

function fixtureToken(sub, session, revision = 1) {
  const exp = Math.floor(Date.now()/1000) + 3600;
  const body = Buffer.from(JSON.stringify({sub,session_id:session,exp,revision})).toString('base64url');
  return 'test.' + body + '.fixture';
}

async function checkReturnedAccountWidget(authOptions) {
  const accountRef = scriptTags(config.account).map(([,attrs])=>attrs.match(/src="([^"]+)"/)?.[1])
    .find(ref=>ref && ref.includes('/account-'));
  const widget = fs.readFileSync(path.join(root, accountRef),'utf8');
  const elements = new Map(), rendered = [], peerMessages = [];
  const document = {body:{getBoundingClientRect(){return {height:80};}},getElementById(id){
    if (!elements.has(id)) elements.set(id,{});
    return elements.get(id);
  }};
  const parent = {location:{href:config.spotlight+'/QuizMario/grok/als/'},
    alsPublicRoute:{authOptions:()=>authOptions},postMessage(data){rendered.push(data);}};
  let onMessage, providerOptions, reads=0;
  const supabase = {createClient(_url,_key,options){
    providerOptions = options;
    return {auth:{onAuthStateChange(){},async getSession(){reads++;return {data:{session:null}};}}};
  }};
  const window = {origin:config.spotlight,parent,supabase,top:{opener:{postMessage(data){peerMessages.push(data);}}},
    addEventListener(name,cb){if (name === 'message') onMessage=cb;}};
  vm.runInNewContext(widget,{window,document,supabase,crypto:webcrypto,URL,ResizeObserver:class {observe(){}},
    setTimeout(){},setInterval(){},clearTimeout(){},clearInterval(){}});
  onMessage({source:parent,origin:window.origin,data:{type:'streamlit:render',
    args:{url:config.url,public_key:config.key,spotlight_origin:config.spotlight,spotlight_entry:true}}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(providerOptions.auth.storageKey,authOptions.storageKey);
  assert.equal(providerOptions.auth.storage,authOptions.storage);
  assert.equal(reads,1,'the returned widget checks its isolated session');
  assert.equal(peerMessages.length,0,'the returned widget must not reacquire a login from the opener');
  assert.equal(document.getElementById('login').hidden,false);
  assert.ok(!rendered.some(event=>event.value?.action === 'session'));
}

// Exercise the shipped JS with an isolated signing fixture and a fake DOM. No live student, network or key is used.
async function checkEntry() {
  const keys = await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'}, true, ['sign','verify']);
  const receiver=await webcrypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
  const fixture = {...config,pin:await webcrypto.subtle.exportKey('jwk',keys.publicKey),receiver:await webcrypto.subtle.exportKey('jwk',receiver.publicKey)};
  const target = 'https://classroom-test.trycloudflare.com';
  const nodes = new Map(), listeners = new Map(), calls = [], navigated = [], forms = [];
  const token = fixtureToken('student-a','session-a'), code = 'transient-fixture-code-123456789';
  const localStorage = storage(), sessionStorage = storage();
  function element(id) {
    if (!nodes.has(id)) nodes.set(id, {contentWindow:{postMessage(){}},textContent:'',style:{},classList:{remove(){}},
      hidden:id === 'lesson',addEventListener(){},removeAttribute(){},replaceChildren(){this.textContent='';}});
    return nodes.get(id);
  }
  element('als-choice-config').textContent = JSON.stringify(fixture);
  const document = {getElementById:element,querySelectorAll:()=>[],addEventListener(){},
    head:{append(){}}, body:{append(form){forms.push(form);}}, createElement(tag) {return {tag,append(el){this.field=el;},submit(){this.sent=true;}};}};
  const window = {addEventListener(name,cb){listeners.set(name,cb);}};
  const location = {origin:config.spotlight,pathname:'/QuizMario/grok/als/',search:'',hash:'',
    assign(url){navigated.push(new URL(url));}};
  const history = {replaceState(_state,_name,url){
    const next = new URL(url, location.origin);location.pathname=next.pathname;location.search=next.search;location.hash=next.hash;
  }};
  const fetch = async (url, options) => {
    url = String(url); calls.push({url,options});
    const json=body=>new Response(JSON.stringify(body),{status:200});
    if (new URL(url).pathname === '/rest/v1/rpc/als_student_origin_v1') {
      assert.equal(new URL(url).searchParams.get('apikey'),config.key);
      assert.ok(!options.headers?.Authorization);return json(target);
    }
    if(url===target+'/_als/secure-open') {
      const plain=(x)=>Buffer.from(x,'base64url'), api=webcrypto.subtle, outer=JSON.parse(options.body);
      assert.deepEqual(Object.keys(options.headers),['Content-Type']);
      assert.match(options.headers['Content-Type'],/^text\/plain/);
      assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
      assert.ok(!options.body.includes(token));
      const peer=await api.importKey('raw',plain(outer.epk),{name:'ECDH',namedCurve:'P-256'},false,[]);
      const secret=await api.deriveBits({name:'ECDH',public:peer},receiver.privateKey,256);
      const seed=await api.importKey('raw',secret,'HKDF',false,['deriveBits']);
      const ctx=['ALS-SECURE-OPEN-V1',location.origin,target,outer.iat,outer.nonce].join('\n');
      const both=await api.deriveBits({name:'HKDF',hash:'SHA-256',salt:plain(outer.nonce),info:Buffer.from(ctx)},seed,512);
      const [send,reply]=await Promise.all([api.importKey('raw',both.slice(0,32),'AES-GCM',false,['decrypt']),
        api.importKey('raw',both.slice(32),'AES-GCM',false,['encrypt'])]);
      const decoded=await api.decrypt({name:'AES-GCM',iv:plain(outer.iv),additionalData:Buffer.from(ctx+'\nrequest')},send,plain(outer.data));
      assert.deepEqual(JSON.parse(Buffer.from(decoded).toString()),{op:'open',track:'gaokao',token});
      const iv=webcrypto.getRandomValues(new Uint8Array(12));
      const data=await api.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from(ctx+'\nresponse')},reply,
        Buffer.from(JSON.stringify({status:200,body:{mode:'choice',prompt:'fixture'}})));
      return json({v:1,iv:Buffer.from(iv).toString('base64url'),data:Buffer.from(data).toString('base64url')});
    }
    if (url === target + '/_als/practice' && options.headers.Authorization?.startsWith('ALS-Route-Probe ')) {
      const nonce = options.headers.Authorization.slice('ALS-Route-Probe '.length);
      const expires = Math.floor(Date.now()/1000) + 60;
      const message = ['ALS-PUBLIC-CLASSROOM-V1',target,nonce,expires].join('\n');
      const signature = await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},keys.privateKey,new TextEncoder().encode(message));
      return json({origin:target,nonce,expires,signature:Buffer.from(signature).toString('base64url')});
    }
    if (url === target + '/_als/handoff') return json({code});
    throw new Error('unexpected request ' + url);
  };
  async function boot(tabStorage) {
    vm.runInNewContext(app[2], {document,window,location,history,navigator:{},sessionStorage:tabStorage,localStorage,
      fetch,crypto:webcrypto,performance,TextEncoder,TextDecoder,atob,btoa,URL,URLSearchParams,Uint8Array,
      AbortSignal,setTimeout,clearTimeout,setInterval(){}});
    await new Promise(resolve=>setImmediate(resolve));
    return window.alsPublicRoute.authOptions();
  }
  const initialAuth = await boot(sessionStorage);
  element('enter').onclick();
  for (const [origin,source] of [['https://other.example',element('account').contentWindow],[location.origin,{}]]) {
    listeners.get('message')({origin,source,data:{type:'streamlit:setComponentValue',value:{action:'session',access_token:token}}});
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length,1,'an anonymous entry only reads the public directory');
  const result=await window.alsPublicRoute.sealedOpen('gaokao',token,()=>true);
  assert.equal(result.prompt,'fixture');
  assert.equal(calls.length,2,'server authentication and opening the question share one request');
  assert.ok(element('lesson').hidden);
  assert.equal(element('prompt').textContent, '');
  await window.alsPublicRoute.full('grammar','gaokao','');
  assert.deepEqual(Object.fromEntries(navigated[0].searchParams), {classroom:'full',from:'spotlight',entered:'1',workspace:'grammar',track:'gaokao'});
  await window.alsPublicRoute.full('notebook','ielts',token);
  assert.equal(calls.at(-1).options.headers.Authorization, 'Bearer ' + token);
  assert.equal(calls.at(-1).options.method, 'POST');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {workspace:'notebook',track:'ielts'});
  assert.equal(forms.length, 1);
  const [form] = forms;
  assert.equal(form.sent, true);
  assert.equal(form.method.toLowerCase(), 'post');
  assert.equal(form.field.value, code);
  assert.equal(form.action, target + '/_als/enter');
  for (const address of [...calls.map(call=>call.url),...navigated,form.action]) {
    const url = new URL(address);
    assert.equal(url.username+url.password+url.hash,'');
    assert.ok(!url.href.includes(token) && !url.href.includes(code));
    for (const name of url.searchParams.keys()) assert.ok((['classroom','from','entered','workspace','track'].includes(name) || (name==='apikey' && url.origin===config.url && url.searchParams.get(name)===config.key)));
  }

  for (const id of ['prompt','choices','feedback','explain','draft']) element(id).textContent = 'previous student content';
  element('lesson').hidden = false;
  listeners.get('message')({origin:location.origin,source:element('account').contentWindow,
    data:{type:'streamlit:setComponentValue',value:{action:'signed_out'}}});
  assert.equal(element('lesson').hidden,true);
  for (const id of ['prompt','choices','feedback','explain','draft']) assert.equal(element(id).textContent,'');

  const encoded = access_token => JSON.stringify({access_token});
  const key = initialAuth.storageKey;
  initialAuth.storage.setItem(key,encoded(token));
  assert.equal(localStorage.getItem(key),encoded(token));
  const otherTab = await boot(storage());
  assert.equal(otherTab.storage.getItem(key),encoded(token));
  const tag = createHash('sha256').update('ALS-EXIT-V1\n' + code).digest('hex');

  const pendingKey = 'als.public.handoff.v1';
  const pending = JSON.parse(sessionStorage.getItem(pendingKey));
  assert.equal(pending.tag,tag);
  assert.ok(pending.until > Date.now(),'this return tests a still-valid session');
  const backSnapshot = storage(sessionStorage);

  location.hash = '#als-exit='+'f'.repeat(64);
  const unmatched = await boot(sessionStorage);
  assert.equal(unmatched.privateTab,false,'a mismatched return must not sign the student out');
  assert.equal(location.hash,'');
  assert.equal(localStorage.getItem(key),encoded(token));
  assert.equal(unmatched.storage.getItem(key),encoded(token));
  assert.equal(JSON.parse(sessionStorage.getItem(pendingKey)).tag,tag,'a mismatch must preserve the legitimate return');

  const expiredSnapshot = storage(sessionStorage);
  expiredSnapshot.setItem(pendingKey,JSON.stringify({...pending,until:Date.now()-1000}));
  const timedOut = await boot(expiredSnapshot);
  assert.equal(timedOut.privateTab,true,'an expired handoff cannot revive a tab login');
  assert.equal(localStorage.getItem(key),encoded(token),'an expired handoff does not log another tab out');

  location.hash = '#als-exit='+tag;
  const returned = await boot(sessionStorage);
  assert.equal(location.hash,'','strip the completed return from the visible address');
  assert.equal(returned.privateTab,true);
  assert.equal(returned.storage.getItem(returned.storageKey),null);
  await checkReturnedAccountWidget(returned);
  assert.equal(localStorage.getItem(key),null,'a fresh visit must not inherit the departed session');
  const backAuth = await boot(backSnapshot);
  assert.equal(backAuth.privateTab,true,'a restored Back snapshot honors the completed logout receipt');
  assert.equal(backAuth.storage.getItem(backAuth.storageKey),null);

  const rotated = encoded(fixtureToken('student-a','session-a',2));
  otherTab.storage.setItem(key,rotated);
  assert.equal(otherTab.storage.getItem(key),rotated,'an already-open tab can keep working');
  assert.equal(localStorage.getItem(key),null,'refresh in the other tab must not restore shared access');
  const cleanTab = await boot(storage());
  assert.equal(cleanTab.storage.getItem(key),null);
  const newer = encoded(fixtureToken('student-b','session-b'));
  cleanTab.storage.setItem(key,newer);
  otherTab.storage.removeItem(key);
  assert.equal(localStorage.getItem(key),newer,'logging out an old tab must preserve the newly signed-in student');
}

(async () => {
  checkPublicBuild();
  await checkEntry();
  console.log('PASS static ALS classroom: policy, assets, views, anonymous entry, private handoff and shared-device logout');
})().catch(error => {console.error(error); process.exitCode = 1;});
