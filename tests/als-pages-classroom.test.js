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
  assert.deepEqual(Object.keys(config).sort(), ['account','intro','key','pin','spotlight','url']);
  assert.match(config.key, /^sb_publishable_[\w-]+$/);
  assert.equal(new URL(config.url).origin, config.url);
  assert.equal(new URL(config.spotlight).origin, config.spotlight);
  assert.equal(config.pin.kty, 'EC');
  assert.equal(config.pin.crv, 'P-256');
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
  assert.ok(refs.length >= 2);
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

// Exercise the shipped JS with an isolated signing fixture and a fake DOM. No live student, network or key is used.
async function checkEntry() {
  const keys = await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'}, true, ['sign','verify']);
  const fixture = {...config,pin:await webcrypto.subtle.exportKey('jwk',keys.publicKey)};
  const target = 'https://classroom-test.trycloudflare.com';
  const nodes = new Map(), listeners = new Map(), calls = [], navigated = [], forms = [];
  const token = 'private-test-account-token', code = 'transient-fixture-code-123456789';
  function element(id) {
    if (!nodes.has(id)) nodes.set(id, {contentWindow:{},textContent:'',style:{},classList:{remove(){}},
      hidden:id === 'lesson',addEventListener(){},removeAttribute(){},replaceChildren(){}});
    return nodes.get(id);
  }
  element('als-choice-config').textContent = JSON.stringify(fixture);
  const document = {getElementById:element,querySelectorAll:()=>[],addEventListener(){},
    body:{append(form){forms.push(form);}}, createElement(tag) {return {tag,append(el){this.field=el;},submit(){this.sent=true;}};}};
  const window = {addEventListener(name,cb){listeners.set(name,cb);}};
  const location = {origin:config.spotlight,search:'',assign(url){navigated.push(new URL(url));}};
  const fetch = async (url, options) => {
    url = String(url); calls.push({url,options});
    const json = body => ({ok:true,async json(){return body;}});
    if (url === config.url + '/rest/v1/rpc/als_student_origin_v1') return json(target);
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
  vm.runInNewContext(app[2], {document,window,location,fetch,crypto:webcrypto,performance,TextEncoder,atob,
    URL,URLSearchParams,Uint8Array,AbortSignal,setTimeout,clearTimeout,setInterval(){},localStorage:{getItem(){return null;}}});
  await window.alsPublicRoute.origin();
  element('enter').onclick();
  for (const [origin,source] of [['https://other.example',element('account').contentWindow],[location.origin,{}]]) {
    listeners.get('message')({origin,source,data:{type:'streamlit:setComponentValue',value:{action:'session',access_token:token}}});
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2, 'an anonymous entry only discovers and verifies the public route');
  assert.equal(calls[1].options.body, '{}');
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
    for (const name of url.searchParams.keys()) assert.ok(['classroom','from','entered','workspace','track'].includes(name));
  }
}

(async () => {
  checkPublicBuild();
  await checkEntry();
  console.log('PASS static ALS classroom: policy, assets, views, anonymous entry and private handoff');
})().catch(error => {console.error(error); process.exitCode = 1;});
