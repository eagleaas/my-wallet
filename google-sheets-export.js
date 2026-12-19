(function(root){
 'use strict';
 function spreadsheetId(url){
  var u=new URL(url),m=u.pathname.match(/^\/spreadsheets\/d\/([A-Za-z0-9_-]+)(?:\/|$)/);
  if(u.protocol!=='https:' || u.hostname!=='docs.google.com' || u.port || u.username || u.password || !m)throw new Error('Enter the HTTPS Google Sheets link');
  return m[1];
 }
 function validate(config){
  var cfg=config || {},u=new URL(cfg.webhookUrl || ''),token=String(cfg.token || '').trim();
  if(u.protocol!=='https:' || u.hostname!=='script.google.com' || u.port || u.username || u.password || !/^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(u.pathname) || u.search || u.hash)throw new Error('Enter the deployed Apps Script /exec HTTPS URL');
  if(token.length<32 || token.length>256)throw new Error('Use an export token between 32 and 256 characters');
  return {webhookUrl:u.href,sheetUrl:cfg.sheetUrl,spreadsheetId:spreadsheetId(cfg.sheetUrl),token:token};
 }
 function requestId(){
  if(root.crypto.randomUUID)return root.crypto.randomUUID();
  return Array.from(root.crypto.getRandomValues(new Uint8Array(16))).map(function(x){return x.toString(16).padStart(2,'0');}).join('');
 }
 async function exportRows(config,month,currency,rows,familyId){
  var cfg=validate(config);
  if(!/^\d{4}-(0[1-9]|1[012])$/.test(month))throw new Error('Choose a valid month');
  if(!Array.isArray(rows) || !rows.length || rows.length>10000 || rows.some(function(r){return !Array.isArray(r) || r.length>40 || r.some(function(v){return !(v==null || typeof v==='string' || typeof v==='number') || (typeof v==='number' && !Number.isFinite(v)) || (typeof v==='string' && v.length>4000);});}))throw new Error('Report is too large or contains invalid cells');
  var payload={version:1,token:cfg.token,requestId:requestId(),timestamp:Date.now(),spreadsheetId:cfg.spreadsheetId,month:month,currency:String(currency || 'EGP').slice(0,16),familyId:familyId || '',rows:rows};
  return transmit(cfg,payload);
 }
 async function exportReport(config,month,currency,sheets,familyId){
  var cfg=validate(config),keys=['Summary','Transactions','Loans','Pockets','Visa','Funding'];
  if(!/^\d{4}-(0[1-9]|1[012])$/.test(month))throw new Error('Choose a valid month');
  var count=0;
  if(!Array.isArray(sheets) || sheets.length!==keys.length || sheets.some(function(s,i){
   if(!s || s.key!==keys[i] || !Array.isArray(s.rows) || !s.rows.length || s.rows.length>10000)return true;
   count+=s.rows.length;
   return s.rows.some(function(r){return !Array.isArray(r) || !r.length || r.length>40 || r.some(function(v){return !(v==null || typeof v==='string' || typeof v==='number') || (typeof v==='number' && !Number.isFinite(v)) || (typeof v==='string' && v.length>4000);});});
  }) || count>20000)throw new Error('Invalid structured report');
  var layout=sheets[0].layout==='test-Sheet1-v1',fileName=layout?root.WalletLayout.fileName(month):'';
  var payload={version:layout?3:2,fileName:fileName,layout:layout?'test-Sheet1-v1':'',token:cfg.token,requestId:requestId(),timestamp:Date.now(),spreadsheetId:cfg.spreadsheetId,month:month,currency:String(currency || 'EGP').slice(0,16),familyId:familyId || '',sheets:sheets};
  var response=await transmit(cfg,payload),expected=keys.map(function(k){return month+' '+k;});
  if(!Array.isArray(response.tabNames) || JSON.stringify(response.tabNames)!==JSON.stringify(expected))throw new Error('Update and redeploy the supplied Apps Script to confirm all six report tabs');
  if(layout && (response.layout!=='test-Sheet1-v1' || response.fileName!==fileName))throw new Error('Update and redeploy the supplied Apps Script to apply the reference layout and file name');
  return response;
 }
 async function transmit(cfg,payload){
  var body=JSON.stringify(payload);if(body.length>4000000)throw new Error('Report exceeds the export size limit');
  var cap=root.Capacitor,http=cap && cap.Plugins && cap.Plugins.CapacitorHttp,response;
  if(http && typeof http.post==='function'){
   var nativeResponse=await http.post({url:cfg.webhookUrl,headers:{'Content-Type':'application/json'},data:payload,responseType:'json',connectTimeout:15000,readTimeout:45000});
   if(nativeResponse.status<200 || nativeResponse.status>=300)throw new Error('Google Sheets server returned '+nativeResponse.status);
   response=typeof nativeResponse.data==='string'?JSON.parse(nativeResponse.data):nativeResponse.data;
  }else{
   var controller=new AbortController(),timeout=setTimeout(function(){controller.abort();},45000);
   try{
    var result=await root.fetch(cfg.webhookUrl,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:body,redirect:'follow',credentials:'omit',signal:controller.signal});
    if(!result.ok)throw new Error('Google Sheets server returned '+result.status);
    response=await result.json();
   }finally{clearTimeout(timeout);}
  }
  if(!response || response.ok!==true)throw new Error(response && response.error || 'Google Sheets did not confirm this export');
  if(response.requestId!==payload.requestId || spreadsheetId(response.sheetUrl)!==cfg.spreadsheetId)throw new Error('Google Sheets confirmation did not match the request');
  return response;
 }
 root.WalletSheets={validate:validate,spreadsheetId:spreadsheetId,exportRows:exportRows,exportReport:exportReport};
 if(typeof module!=='undefined' && module.exports)module.exports=root.WalletSheets;
})(typeof window!=='undefined'?window:globalThis);
