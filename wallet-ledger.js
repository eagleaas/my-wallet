(function (root) {
  'use strict';
  function parseCents(value) {
    var s = String(value == null ? '' : value).trim()
      .replace(/[٠-٩]/g, function (n) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(n); })
      .replace(/[۰-۹]/g, function (n) { return '۰۱۲۳۴۵۶۷۸۹'.indexOf(n); })
      .replace(/٫/g, '.').replace(/−/g, '-');
    if (!/^[+-]?(?:\d+)(?:\.\d{1,2})?$/.test(s)) throw new Error('Enter an amount with up to 2 decimal places');
    var sign = s[0] === '-' ? -1 : 1;
    var parts = s.replace(/^[+-]/, '').split('.');
    var result = sign * (Number(parts[0]) * 100 + Number(((parts[1] || '') + '00').slice(0, 2)));
    if (!Number.isSafeInteger(result) || Math.abs(result) > 100000000000) throw new Error('Amount is too large');
    return result;
  }
  function moneyCents(value) { return Math.round((Number(value) || 0) * 100); }
  function depositEntries(md) {
    var result=(md.deposits || []).slice();
    (md.expenses || []).forEach(function(e){
      // The expense is the single authoritative repayment record. A derived
      // deposit cannot be duplicated by retries or concurrent collections.
      if(!e.forOther || !e.collected || e.collectionDestination!=='add_money')return;
      result.push({id:'collection:'+e.id,amount:moneyCents(e.amount)/100,
        source:'Collected — '+(e.method==='Visa'?'VISA':e.method==='Insta'?'INSTAPAY':'Cash'),
        date:e.collectionDate || e.date,note:'Repayment from '+(e.otherName || 'Someone'),
        updatedAt:e.updatedAt,collectionExpenseId:e.id});
    });
    return result;
  }
  function collect(md,id,destination,date,time) {
    if(destination!=='add_money' && destination!=='bank')throw new Error('Choose Add money or Bank');
    var e=(md.expenses || []).find(function(x){return x.id===id && x.forOther;});
    if(!e)throw new Error('This payment no longer exists');
    if(e.collected)return false;
    e.collected=true;e.collectionDestination=destination;e.collectionDate=date;e.updatedAt=time;
    return true;
  }
  function undoCollection(md,id,time) {
    var e=(md.expenses || []).find(function(x){return x.id===id && x.forOther;});
    if(!e || !e.collected)return false;
    e.collected=false;delete e.collectionDestination;delete e.collectionDate;e.updatedAt=time;
    return true;
  }
  function monthlyCashIn(md) {
    // A payment-method activity summary, derived from the selected month's
    // items. No synthetic deposits are created, so edits/deletes reconcile.
    var added=0,instapay=0;
    (md.budgets || []).concat(depositEntries(md)).forEach(function(x){added+=moneyCents(x.amount);});
    (md.expenses || []).forEach(function(x){
      if(x.method==='Insta')instapay+=moneyCents(x.amount);
    });
    return {addedMoney:added/100,instapay:instapay/100,totalCashIn:(added+instapay)/100};
  }
  function monthlySpending(md) {
    var cash=0,instapay=0,visa=0,convenienceCash=0,convenienceInsta=0,convenienceVisa=0;
    (md.expenses || []).forEach(function(x){
      if(x.method==='Cash')cash+=moneyCents(x.amount);
      if(x.method==='Insta')instapay+=moneyCents(x.amount);
      if(x.method==='Visa' && !x.forOther)visa+=moneyCents(x.amount);
      if(isConvenience(x)){
        if(x.method==='Cash')convenienceCash+=moneyCents(x.amount);
        if(x.method==='Insta')convenienceInsta+=moneyCents(x.amount);
        if(x.method==='Visa')convenienceVisa+=moneyCents(x.amount);
      }
    });
    var complete=cash+instapay+visa,convenience=convenienceCash+convenienceInsta+convenienceVisa;
    // Classification changes spending reports; cash-out and card use still
    // include every actual payment.
    return {cash:(cash-convenienceCash)/100,instapay:(instapay-convenienceInsta)/100,
      visa:(visa-convenienceVisa)/100,cashOut:(cash+instapay)/100,
      total:(complete-convenience)/100,convenience:convenience/100,complete:complete/100};
  }
  function isConvenience(e) {
    return e.pocket==='Home' && !e.forOther && e.convenience===true;
  }
  function setConvenience(md,id,enabled,time) {
    var e=(md.expenses || []).find(function(x){return x.id===id && x.pocket==='Home' && !x.forOther;});
    if(!e)throw new Error('This Home expense no longer exists');
    if(enabled!==true && enabled!==false)throw new Error('Choose Convenience or normal expenses');
    if((e.convenience===true)===enabled)return false;
    e.convenience=enabled;e.updatedAt=time;
    return true;
  }
  function manualCents(md, pocket) {
    return (md.allocationMoves || []).reduce(function (v, x) {
      return v + (x.pocket === pocket ? x.centDelta : 0);
    }, moneyCents((md.allocations || {})[pocket]));
  }
  function move(md, pocket, input, id, time) {
    var delta = parseCents(input);
    if (delta === 0) throw new Error('Enter a non-zero amount');
    md.allocationMoves = md.allocationMoves || [];
    if (md.allocationMoves.some(function (x) { return x.id === id; })) return null;
    var rec = { id: id, pocket: pocket, centDelta: delta, updatedAt: time };
    md.allocationMoves.push(rec);
    return rec;
  }
  function canonical(r) {
    return JSON.stringify({id:r.id,kind:r.kind,month:r.month || null,updatedAt:r.updatedAt || 0,deleted:!!r.deleted,data:r.data || null});
  }
  function merge(a, b) {
    var map = new Map();
    [a || [], b || []].forEach(function (list) { list.forEach(function (r) {
      if (!r || !r.id) return;
      var old=map.get(r.id);
      if (!old || r.updatedAt > old.updatedAt || (r.updatedAt === old.updatedAt && r.deleted && !old.deleted)) map.set(r.id, r);
    }); });
    return Array.from(map.values());
  }
  var api={parseCents:parseCents,moneyCents:moneyCents,depositEntries:depositEntries,collect:collect,undoCollection:undoCollection,monthlyCashIn:monthlyCashIn,monthlySpending:monthlySpending,isConvenience:isConvenience,setConvenience:setConvenience,manualCents:manualCents,move:move,canonical:canonical,merge:merge};
  root.WalletLedger=api;
  if (typeof module !== 'undefined' && module.exports) module.exports=api;
})(typeof window !== 'undefined' ? window : globalThis);
