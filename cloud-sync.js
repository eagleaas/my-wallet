(function (root) {
 'use strict';
 var app,auth,db,functions,unsub,authUnsub,familyId='',queue={},remote=[],known=new Map(),writing=false,retryTimer,connectTimer,failures=0;
 var callbacks={},loaded=false,generation=0,status={user:null,familyId:'',error:'',pending:0,online:false,ready:false,phase:'',recordCount:0,projectId:''};
 function deadline(promise,label) {
  return new Promise(function(resolve,reject){var timer=setTimeout(function(){reject(new Error(label+' timed out. Try another network, then tap Retry wallet connection.'));},20000);
   promise.then(function(value){clearTimeout(timer);resolve(value);},function(error){clearTimeout(timer);reject(error);});});
 }
 // A single authenticated HTTP read avoids the WebChannel handshake for
 // onboarding. Firebase ID tokens keep these reads subject to the same rules.
 async function readDocument(path,user) {
  var token=await deadline(user.getIdToken(),'Firebase authentication');
  var options=app.options,base='https://firestore.googleapis.com/v1/';
  if(options.emulators)base='http://'+(options.emulators.host || '127.0.0.1')+':'+(options.emulators.firestore || 8080)+'/v1/';
  var url=base+'projects/'+encodeURIComponent(options.projectId)+'/databases/(default)/documents/'+path.split('/').map(encodeURIComponent).join('/');
  var controller=new AbortController(),timer=setTimeout(function(){controller.abort();},20000);
  try {
   var response=await root.fetch(url,{headers:{Authorization:'Bearer '+token},signal:controller.signal});
   var body=await response.json();
   if(response.status===404)return null;
   if(!response.ok)throw new Error((body.error && (body.error.status+': '+body.error.message)) || 'Firebase HTTP '+response.status);
   return body.fields || {};
  }catch(error){
   if(error.name==='AbortError')throw new Error('Reading '+path.split('/')[0]+' timed out. Try Wi-Fi or mobile data, then tap Retry wallet connection.');
   throw error;
  }finally{clearTimeout(timer);}
 }
 async function connectCurrent() {
  var user=auth && auth.currentUser;if(!user)throw new Error('Sign in first');
  var gen=generation;status.error='';status.phase='Checking wallet membership…';notify();
  try {
   var binding=JSON.parse(localStorage.getItem('wallet_firestore_binding') || '{}');
   var matches=binding.projectId===app.options.projectId && binding.uid===user.uid;
   if(!navigator.onLine && matches && binding.familyId){await start(binding.familyId,callbacks.initialRecords?callbacks.initialRecords():null);return;}
   var membership=await readDocument('wallet_memberships/'+user.uid,user);
   if(gen!==generation || !auth.currentUser || auth.currentUser.uid!==user.uid)return;
   var id=membership && membership.familyId && membership.familyId.stringValue;
   if(!id)throw new Error('No wallet membership for this account. Check wallet_memberships/'+user.uid+' in project '+app.options.projectId+'.');
   if(id.indexOf('/')!==-1)throw new Error('The membership familyId must be a document ID.');
   status.phase='Checking family access…';notify();
   var family=await readDocument('wallet_families/'+id,user);
   if(gen!==generation || !auth.currentUser || auth.currentUser.uid!==user.uid)return;
   if(!family)throw new Error('The family wallet '+id+' does not exist.');
   await start(id,matches && binding.familyId===id && callbacks.initialRecords?callbacks.initialRecords():null);
  }catch(error){if(gen===generation){status.error=error.message;status.phase='';notify();}throw error;}
 }
 function notify() { status.pending=Object.keys(queue).length; if(callbacks.status)callbacks.status(Object.assign({},status)); }
 function clean(r) {return {id:r.id,kind:r.kind,month:r.month || null,updatedAt:r.updatedAt || 0,deleted:!!r.deleted,data:r.data || null};}
 function key() {return 'wallet_firestore_outbox:'+app.options.projectId+':'+familyId+':'+auth.currentUser.uid;}
 function persist() {localStorage.setItem(key(),JSON.stringify(queue));}
 function emit() {if(callbacks.records && loaded)callbacks.records(root.WalletLedger.merge(remote,Object.values(queue)));}
 function stop() {generation++; if(unsub)unsub();unsub=null;clearTimeout(retryTimer);clearTimeout(connectTimer);familyId='';queue={};remote=[];known.clear();loaded=false;status.familyId='';status.ready=false;status.pending=0;status.online=false;status.phase='';status.recordCount=0;notify();}
 async function configure(config,handlers) {
  stop();if(authUnsub)authUnsub();callbacks=handlers || {};
  if(app)await app.delete();
  if(!config || !config.apiKey || !config.projectId || !config.appId)throw new Error('Firebase config needs apiKey, projectId and appId');
  app=root.firebase.initializeApp(config,'wallet');auth=app.auth();db=app.firestore();
  db.settings({experimentalForceLongPolling:true,useFetchStreams:false,experimentalLongPollingOptions:{timeoutSeconds:10}});
  status.projectId=config.projectId;
  if(!config.emulators){try{await db.enablePersistence({synchronizeTabs:true});}catch(e){/* The app also keeps its own durable local ledger and outbox. */}}
  functions=app.functions(config.functionsRegion || 'europe-west1');
  if(config.emulators) {
   var host=config.emulators.host || '127.0.0.1';
   auth.useEmulator('http://'+host+':'+(config.emulators.auth || 9099),{disableWarnings:true});
   db.useEmulator(host,config.emulators.firestore || 8080);
   functions.useEmulator(host,config.emulators.functions || 5001);
  }
  authUnsub=auth.onAuthStateChanged(async function(u){
   stop();status.user=u?{uid:u.uid,email:u.email}:null;status.error='';notify();
   if(u){try{await connectCurrent();}catch(e){/* connectCurrent publishes the exact failure. */}}
  });
 }
 async function start(id,seed) {
  stop();familyId=id;status.familyId=id;status.error='';status.phase='Downloading shared records…';var gen=generation;
  queue=JSON.parse(localStorage.getItem(key()) || '{}');
  if(seed)seed.forEach(function(r){queue[r.id]=clean(r);});
  persist();notify();
  return new Promise(function(resolve,reject){
   var first=true;
   connectTimer=setTimeout(function(){if(gen!==generation || status.online)return;status.error='Shared records have not arrived from Firebase. Try another network, then tap Retry wallet connection.';status.phase='';notify();if(first){first=false;reject(new Error(status.error));}},20000);
   unsub=db.collection('wallet_families').doc(id).collection('records').onSnapshot({includeMetadataChanges:true},function(snap){
    if(gen!==generation)return;
    // An empty cached snapshot must not wipe a restored local ledger.
    if(first && snap.metadata.fromCache && !snap.size)return;
    remote=snap.docs.map(function(d){return clean(d.data());});known=new Map(remote.map(function(r){return [r.id,root.WalletLedger.canonical(r)];}));
    loaded=true;status.ready=true;status.online=!snap.metadata.fromCache;status.error='';status.phase='';status.recordCount=snap.size;
    localStorage.setItem('wallet_firestore_binding',JSON.stringify({projectId:app.options.projectId,uid:auth.currentUser.uid,familyId:id}));
    if(status.online)clearTimeout(connectTimer);emit();notify();
    if(first){first=false;resolve(id);}flush();
   },function(e){if(gen!==generation)return;clearTimeout(connectTimer);status.error=e.message;status.phase='';status.ready=false;notify();if(first){first=false;reject(e);}});
  });
 }
 function schedule(records) {
  if(!familyId || !loaded)return;
  records.forEach(function(r){r=clean(r);var sig=root.WalletLedger.canonical(r);if(sig!==known.get(r.id))queue[r.id]=r;});
  persist();notify();clearTimeout(retryTimer);retryTimer=setTimeout(flush,60);
 }
 async function flush() {
  if(writing || !familyId || !loaded || !navigator.onLine)return;
  writing=true;var gen=generation,id=familyId,uid=auth.currentUser && auth.currentUser.uid;
  try {
   // Small transactions preserve record IDs and retry if another device writes concurrently.
   while(gen===generation && Object.keys(queue).length){
    var chunk=Object.values(queue).slice(0,30),sigs=chunk.map(root.WalletLedger.canonical);
    var written=await db.runTransaction(async function(tx){
     var refs=chunk.map(function(r){return db.doc('wallet_families/'+id+'/records/'+r.id);});
     var snaps=await Promise.all(refs.map(function(ref){return tx.get(ref);}));
     var result=[];
     chunk.forEach(function(r,i){
      var old=snaps[i].exists?clean(snaps[i].data()):null;
      var win=!old || r.updatedAt>old.updatedAt || (r.updatedAt===old.updatedAt && r.deleted && !old.deleted);
      if(win){tx.set(refs[i],Object.assign({},r,{modifiedBy:uid,committedAt:root.firebase.firestore.FieldValue.serverTimestamp()}));result.push(r);}
      else result.push(old);
     });return result;
    });
    if(gen!==generation)break;
    remote=root.WalletLedger.merge(remote,written);
    written.forEach(function(r){known.set(r.id,root.WalletLedger.canonical(r));});
    chunk.forEach(function(r,i){if(queue[r.id] && root.WalletLedger.canonical(queue[r.id])===sigs[i])delete queue[r.id];});
    persist();status.error='';failures=0;emit();notify();
   }
  }catch(e){
   status.error=e.message;notify();
   if(gen===generation){
    // Waiting cannot fix a quota or a rules failure, so retrying fast only
    // deepens it. Everything else gets a doubling delay, capped at 5 minutes.
    var why=((e && e.code) || '')+' '+((e && e.message) || '');
    var hard=/resource.?exhausted|quota|permission.?denied|unauthenticated/i.test(why);
    failures++;
    retryTimer=setTimeout(flush,hard?900000:Math.min(300000,5000*Math.pow(2,failures-1)));
   }
  }
  finally{writing=false;notify();if(gen!==generation && Object.keys(queue).length)retryTimer=setTimeout(flush,60);}
 }
 async function login(email,password,create) {
  if(!auth)throw new Error('Save Firebase settings first');
  return create?auth.createUserWithEmailAndPassword(email,password):auth.signInWithEmailAndPassword(email,password);
 }
 async function createFamily(records) {
  var result=(await functions.httpsCallable('createFamily')({})).data;
  await start(result.familyId,records);return result;
 }
 async function joinFamily(code) {
  var result=(await functions.httpsCallable('joinFamily')({code:code})).data;
  await start(result.familyId);return result;
 }
 async function invite() {return (await functions.httpsCallable('renewFamilyInvite')({})).data;}
 async function logout() {if(Object.keys(queue).length)throw new Error('Pending changes: connect and let them sync before signing out');stop();return auth.signOut();}
 function resetPassword(email){if(!auth)throw new Error('Save Firebase settings first');return auth.sendPasswordResetEmail(email);}
 function current(){return Object.assign({},status);}
 window.addEventListener('online',flush);
 document.addEventListener('visibilitychange',function(){if(!document.hidden)flush();});
 root.WalletCloud={configure:configure,start:start,reconnect:connectCurrent,schedule:schedule,flush:flush,login:login,createFamily:createFamily,joinFamily:joinFamily,invite:invite,logout:logout,resetPassword:resetPassword,current:current};
})(window);
