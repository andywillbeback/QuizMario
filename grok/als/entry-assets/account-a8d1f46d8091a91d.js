/* Tokens travel in the component channel, never a URL, log or question record. */
(function(){
  'use strict';
  const $=id=>document.getElementById(id),nonce=crypto.randomUUID();
  const parentOrigin=window.origin;
  let client=null,args={},lastToken=null,peer=null,usingPeer=false,peerTimer=null,peerWait=null;
  function parent(type,extra={}){window.parent.postMessage({isStreamlitMessage:true,type,...extra},parentOrigin)}
  function resize(){parent('streamlit:setFrameHeight',{height:document.body.getBoundingClientRect().height+3})}
  function status(text){$('status').textContent=text;resize()}
  function emit(value){parent('streamlit:setComponentValue',{value,dataType:'json'})}
  function publish(session){
    const token=session?.access_token;
    if(args.startup){
      if(token){
        $('password').value='';$('login').hidden=true;$('connected').hidden=true;
        status('账号已登录，正在打开课堂…');
        parent('als:startupSignedIn');
      }else{
        $('login').hidden=false;status('请登录聚光账号。');
      }
      return;
    }
    if(!token){
      if(lastToken!==''&&(lastToken||args.identity||args.expired))emit({action:'signed_out'});
      lastToken='';
      $('identity').textContent='';$('connected').hidden=true;$('login').hidden=false;status('请登录聚光账号。');return;
    }
    $('password').value='';$('login').hidden=true;$('connected').hidden=false;
    if(token!==lastToken){lastToken=token;emit({action:'session',access_token:token,nonce});status('正在校验并接收你的学习记录…')}
  }
  function askPeer(){
    try{
      if(!peer||peer.closed)return;
      peer.postMessage({type:'als:ready',nonce},args.spotlight_origin);
    }catch(_){/* The login form remains available if the opener is lost. */}
  }
  function detachPeer(){
    clearTimeout(peerWait);clearInterval(peerTimer);
    peer=null;usingPeer=false;
  }
  function boundedFetch(input,init={}){
    const controller=new AbortController();let timer;
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('登录服务暂未响应，请重试。'))},12000)});
    const request=fetch(input,{...init,signal:controller.signal}).then(async response=>{await response.clone().arrayBuffer();return response});
    return Promise.race([request,deadline]).finally(()=>clearTimeout(timer));
  }
  const handoffKey='als.full.handoff.v1';
  let handoffMode=false,handoffExpiry=null;
  const closedPrefix='als.full.closed.v1.';
  function recordExit(tag,until){
    for(let i=localStorage.length-1;i>=0;i--){
      const k=localStorage.key(i);
      if(k?.startsWith(closedPrefix) && Number(localStorage.getItem(k))<=Date.now())localStorage.removeItem(k);
    }
    localStorage.setItem(closedPrefix+tag,String(until));
  }
  function enterHandoff(){
    if(args.startup)return false;
    try{
      if(new URL(window.parent.location.href).searchParams.get('fast_handoff')!=='1')return false;
      let token=sessionStorage.getItem(handoffKey);
      const receipt=sessionStorage.getItem('als.full.exit.v1');
      if(receipt && Number(localStorage.getItem(closedPrefix+receipt))>Date.now())token=null;
      if(token==='manual')return false;
      handoffMode=true;
      const topPage=window.parent;
      if(!topPage.__alsHandoffHistoryGuard){
        topPage.__alsHandoffHistoryGuard=true;
        topPage.addEventListener('pagehide',()=>{topPage.document.documentElement.style.visibility='hidden';});
        topPage.addEventListener('pageshow',e=>{if(e.persisted)topPage.location.reload();});
      }
      if(token){
        const segment=token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
        const remaining=JSON.parse(atob(segment)).exp*1000-Date.now();
        if(Number.isFinite(remaining)&&remaining>0){
          publish({access_token:token});
          handoffExpiry=setTimeout(()=>{sessionStorage.removeItem(handoffKey);publish(null);},
            Math.min(2147483647,remaining));
          return true;
        }
      }
    }catch(_){if(!handoffMode)return false}
    sessionStorage.removeItem(handoffKey);
    publish(null);
    return true;
  }
  function initialize(){
    if(client||!args.url||!window.supabase)return;
    let publicAuth=null;
    try{publicAuth=window.parent.alsPublicRoute?.authOptions?.();}catch(_){}
    const stored=publicAuth?{storageKey:publicAuth.storageKey,storage:publicAuth.storage}:{storageKey:'als-student-auth-v1'};
    client=supabase.createClient(args.url,args.public_key,{auth:{...stored,persistSession:true,autoRefreshToken:!args.startup,detectSessionInUrl:false},global:{fetch:boundedFetch}});
    $('submit').disabled=false;
    if(enterHandoff())return;
    try{
      peer=!publicAuth?.privateTab&&args.spotlight_entry&&args.spotlight_origin?window.top.opener:null;
    }catch(_){peer=null}
    usingPeer=Boolean(peer);
    client.auth.onAuthStateChange((event,session)=>{queueMicrotask(()=>{if(!usingPeer)publish(session)})});
    if(usingPeer){
      $('login').hidden=true;
      status('正在连接当前聚光账号…');
      askPeer();
      peerWait=setTimeout(()=>{
        if(!args.identity){
          $('login').hidden=false;
          status('如果聚光连接未恢复，可以使用同一个账号登录。');
        }
      },3500);
      peerTimer=setInterval(askPeer,25000);
    }else{
      client.auth.getSession().then(res=>{
        if(res.error)throw res.error;
        if(!usingPeer)publish(res.data?.session);
      }).catch(()=>status('暂时无法检查登录，请重试。'));
    }
  }
  window.addEventListener('message',event=>{
    if(event.source===window.parent&&event.origin===parentOrigin&&event.data?.type==='streamlit:render'){
      args=event.data.args||{};initialize();
      if(args.identity&&lastToken!==''){$('identity').textContent=args.identity;$('login').hidden=true;$('connected').hidden=false;status(args.sync_status||'聚光账号已连接，学习记录自动接收。')}
      else if(args.expired){
        $('login').hidden=false;$('connected').hidden=true;
        status('聚光登录已过期，正在检查连接。也可以重新登录。');
      }
    }else if(peer&&event.source===peer&&event.origin===args.spotlight_origin&&event.data?.nonce===nonce){
      if(event.data.type==='quizmario:als-session'&&typeof event.data.access_token==='string'&&
          /^[A-Za-z0-9_.-]{21,19999}$/.test(event.data.access_token)){
        clearTimeout(peerWait);
        publish({access_token:event.data.access_token});
      }else if(event.data.type==='quizmario:als-signed-out'){
        clearTimeout(peerWait);
        publish(null);
      }
    }
  });
  $('login').onsubmit=async event=>{
    event.preventDefault();if(!client){status('登录组件尚未准备好，请刷新。');return}
    $('submit').disabled=true;detachPeer();status('正在登录…');
    try{const res=await client.auth.signInWithPassword({email:$('email').value.trim(),password:$('password').value});if(res.error)throw res.error;
      if(handoffMode){
        clearTimeout(handoffExpiry);sessionStorage.setItem(handoffKey,'manual');handoffMode=false;
        client.auth.onAuthStateChange((event,session)=>{queueMicrotask(()=>publish(session))});
      }
      publish(res.data.session)}
    catch(error){status(/Invalid login credentials/i.test(error.message)?'邮箱或密码不正确。':error.message||'登录未完成，请重试。')}
    finally{$('submit').disabled=false;resize()}
  };
  $('logout').onclick=async()=>{
    detachPeer();clearTimeout(handoffExpiry);
    if(handoffMode){
      const tag=sessionStorage.getItem('als.full.exit.v1');
      if(tag){
        let until=Date.now()+3600000;
        try{until=JSON.parse(atob(lastToken.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).exp*1000;}catch(_){}
        recordExit(tag,until);
      }
      sessionStorage.removeItem(handoffKey);sessionStorage.removeItem('als.full.exit.v1');
      publish(null);
      if(/^[a-f0-9]{64}$/.test(tag||'')){
        // Both the destination and its command are fixed. Only the originating
        // tab can consume the one-time return tag; it cannot authenticate anyone.
        const back='https://andywillbeback.github.io/QuizMario/grok/als/#als-exit='+tag;
        window.parent.location.replace(back);
      }
      return;
    }
    if(client)await client.auth.signOut({scope:'local'});
    publish(null);
  };
  new ResizeObserver(resize).observe(document.body);
  parent('streamlit:componentReady',{apiVersion:1});resize();
})();
