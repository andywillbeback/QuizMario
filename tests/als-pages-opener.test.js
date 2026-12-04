'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', 'grok');
const code = fs.readFileSync(path.join(root, 'als-handoff.js'), 'utf8');
const home = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const baseURI = 'https://andywillbeback.github.io/QuizMario/grok/';
const fixed = new URL('als/', baseURI);
const nonce = '42c3d9da-35cf-4e9c-8390-72f3dc90c83d';
const owner = 'test-owner-a';
const accessToken = 'test-session-for-owner-a';
const session = {user:{id:owner},access_token:accessToken};

function fixture() {
  const eventHandlers = new Map(), linkHandlers = new Map();
  const messages = [], opened = [], requests = [];
  const link = {href:fixed.href,addEventListener(name, handler){linkHandlers.set(name,handler);}};
  let sessionReads = 0, read = async () => ({data:{session}});
  const window = {
    __QM_ENTRY_AUTH_READY:true,__QM_ENTRY_OWNER:owner,__QM_ENTRY_REDIRECTING:false,
    QuizMarioCloudClient:{client:()=>({auth:{getSession(){sessionReads++;return read();}}})},
    addEventListener(name,handler){eventHandlers.set(name,handler);},
    open(url,target) {
      assert.equal(target,'_blank');
      const child = {location:new URL(url),closed:false};
      child.top = child;
      const post = function(data,origin){messages.push({receiver:this,origin,data:JSON.parse(JSON.stringify(data))});};
      child.postMessage = post;
      const account = {top:child,postMessage:post};
      const sibling = {top:child,postMessage:post};
      child.document = {getElementById:id => id === 'account' ? {contentWindow:account} : null};
      opened.push({child,account,sibling});
      return child;
    }
  };
  const document = {baseURI,getElementById:id => id === 'als-classroom' ? link : null};
  vm.runInNewContext(code,{document,window,URL,Date,AbortController,setTimeout,clearTimeout,
    async fetch(...args){requests.push(args);throw Error('no network on fixed route');}});
  function click() {
    let prevented = false;
    linkHandlers.get('click')({button:0,defaultPrevented:false,preventDefault(){prevented=true;}});
    return prevented;
  }
  function request(source, options={}) {
    return eventHandlers.get('message')({source,origin:fixed.origin,data:{type:'als:ready',nonce},...options});
  }
  return {window,link,messages,opened,requests,click,request,setReader(fn){read=fn;},get reads(){return sessionReads;}};
}

async function main() {
  const [, link] = home.match(/(<a\b[^>]*id="als-classroom"[^>]*>)/);
  const href = link.match(/href="([^"]+)"/)[1];
  assert.equal(new URL(href,baseURI).href,fixed.href);
  assert.match(home, /<script\b[^>]*\bsrc="als-handoff\.js(?:\?[^"]*)?"/);

  const x = fixture();
  assert.ok(x.click());
  const {child,account,sibling} = x.opened[0];
  assert.equal(child.location.href, fixed.href);
  await x.request(account);
  assert.equal(x.reads,1);
  assert.equal(x.requests.length,0);
  assert.equal(x.messages[0].receiver,account);
  assert.equal(x.messages[0].origin,fixed.origin);
  assert.deepEqual(x.messages[0].data,{type:'quizmario:als-session',nonce,access_token:accessToken});

  await x.request(sibling);
  await x.request(child);
  await x.request({top:{}});
  await x.request(account,{origin:'https://other.example'});
  for (const value of ['',null,'not-a-nonce',nonce+'-extra']) await x.request(account,{data:{type:'als:ready',nonce:value}});
  await x.request(account,{data:{type:'other',nonce}});
  child.location = new URL('unrelated.html',fixed);
  await x.request(account);
  child.location = fixed;
  child.closed = true;
  await x.request(account);
  child.closed = false;
  assert.equal(x.reads,1,'only the exact active account frame and valid request should read a session');
  assert.equal(x.messages.length,1);

  x.setReader(async () => ({data:{session:{...session,user:{id:'different-owner'}}}}));
  await x.request(account);
  assert.deepEqual(x.messages.at(-1).data,{type:'quizmario:als-signed-out',nonce});
  const beforeSwitch = x.messages.length;
  for (const transition of ['owner','redirect','ready','replace-child','leave-page']) {
    let finish;
    x.window.__QM_ENTRY_OWNER = owner;
    x.window.__QM_ENTRY_AUTH_READY = true;
    x.window.__QM_ENTRY_REDIRECTING = false;
    assert.ok(x.click());
    const current = x.opened.at(-1);
    x.setReader(() => new Promise(resolve => {finish=resolve;}));
    const pending = x.request(current.account);
    assert.equal(typeof finish,'function');
    if (transition === 'owner') x.window.__QM_ENTRY_OWNER = 'new-owner';
    if (transition === 'redirect') x.window.__QM_ENTRY_REDIRECTING = true;
    if (transition === 'ready') x.window.__QM_ENTRY_AUTH_READY = false;
    if (transition === 'replace-child') assert.ok(x.click());
    if (transition === 'leave-page') current.child.location = new URL('other.html',fixed);
    finish({data:{session}});
    await pending;
    assert.equal(x.messages.length,beforeSwitch,'never deliver stale account data after '+transition);
  }
  const y = fixture();
  y.link.href = new URL('other/',baseURI).href;
  assert.equal(y.click(),false);
  y.link.href = 'https://other.example/';
  assert.equal(y.click(),false);
  y.link.href = fixed.href;
  y.window.__QM_ENTRY_AUTH_READY = false;
  assert.equal(y.click(),false);
  assert.equal(y.opened.length,0);
  console.log('PASS ALS opener: fixed classroom/account frame, valid nonce, owner checks and stale session suppression');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
