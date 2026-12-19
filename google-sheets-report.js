(function(root){
 'use strict';
 function build(month,currency,c,adjustments){
  var md=c.md,unit=currency || 'EGP',sp=c.monthlySpending,ci=c.monthlyCashIn;
  function sheet(key,headers,rows){return {key:key,rows:[headers].concat(rows)};}
  function method(e){return e.method==='Insta'?'Instapay':e.method==='Visa'?'Visa':'Cash';}
  function status(e){return e.forOther?'Paid for others':root.WalletLedger.isConvenience(e)?'Convenience':'Normal';}
  var expenses=(md.expenses || []).slice().sort(function(a,b){return (a.date || '').localeCompare(b.date || '');});
  var transactions=expenses.map(function(e){return [e.id,e.date || '',e.pocket || '',e.payer || '',method(e),e.category || '',Number(e.amount) || 0,status(e),e.otherName || '',e.note || ''];});
  var loans=expenses.filter(function(e){return e.forOther;}).map(function(e){return [e.id,e.date || '',e.otherName || '',e.payer || '',method(e),Number(e.amount) || 0,e.collected?'Collected':'Pending',e.collectionDate || '',e.collectionDestination==='add_money'?'Add money':e.collectionDestination==='bank'?'Bank':'',e.note || ''];});
  var pockets=Object.keys(c.pockets).map(function(name){var p=c.pockets[name];return [name,p.manualAlloc,p.instaAuto,p.alloc,p.spent,p.left,p.visaSpent,p.totalExpense];});
  var visa=expenses.filter(function(e){return e.method==='Visa';}).map(function(e){return [e.id,e.date || month,'Purchase',e.payer || '',e.category || '',Number(e.amount) || 0,Number(e.amount) || 0,'','',status(e),e.note || ''];});
  // Adjustments are period-tagged card records, not pocket expenses. Include
  // prior applicable months because they are part of the available-limit sum.
  (adjustments || []).filter(function(x){return !x.month || x.month<=month;}).forEach(function(x){visa.push([x.id,x.month || '',x.amount<0?'Refund / cashback':'Extra charge','', '',Number(x.amount) || 0,Number(x.amount) || 0,'','','Card adjustment',x.note || '']);});
  (c.visaInstallmentRows || []).forEach(function(r){visa.push([r.rec.id,r.rec.startMonth || month,'Installment',r.rec.payer || '',r.rec.note || '',r.total,r.outstanding,r.outstanding,r.months,'Installment',r.rec.note || '']);});
  visa.sort(function(a,b){return String(a[1]).localeCompare(String(b[1]));});
  var funding=(md.budgets || []).map(function(x){return [x.id,x.date || '', 'Earlier money',Number(x.amount) || 0,'',x.note || ''];});
  root.WalletLedger.depositEntries(md).forEach(function(x){funding.push([x.id,x.date || '',x.collectionExpenseId?'Collected repayment':'Add money',Number(x.amount) || 0,x.source || '',x.note || '']);});
  (md.cashins || []).forEach(function(x){funding.push([x.id,x.date || '', 'Legacy cash-in',Number(x.amount) || 0,x.channel || '',x.note || '']);});
  funding.sort(function(a,b){return String(a[1]).localeCompare(String(b[1]));});
  return [
   sheet('Summary',['Metric','Value'],[['Month',month],['Currency',unit],['Earlier money (retained)',c.budget],['Add money',ci.addedMoney],['Cash-in (INSTAPAY)',ci.instapay],['Total cash-in',ci.totalCashIn],['Total Cash-out',sp.cashOut],['Money in House',c.unallocated],['Cash (normal expenses)',sp.cash],['Instapay (normal expenses)',sp.instapay],['Visa (normal expenses, excluding others)',sp.visa],['Home expenses',sp.total],['Convenience',sp.convenience],['All expenses',sp.complete],['Pending receivables',c.owed],['Visa credit limit',c.visaLimit],['Visa purchases this month',c.visaSpent],['Installments outstanding',c.visaInstallmentOutstanding],['Card adjustments through month',c.visaRefundSum],['Visa limit left',c.visaLeft],['Wallet cash funding',c.income]]),
   sheet('Transactions',['Record ID','Date','Pocket','Who pays','Method','Category','Amount ('+unit+')','Classification','Borrower','Note'],transactions),
   sheet('Loans',['Record ID','Date','Borrower','Who paid','Funding method','Amount ('+unit+')','Status','Collected date','Collection destination','Note'],loans),
   sheet('Pockets',['Pocket','Cash-in cash ('+unit+')','Cash-in Instapay ('+unit+')','Money in ('+unit+')','Cash spent ('+unit+')','Cash left ('+unit+')','Paid by Visa ('+unit+')','Total expenses ('+unit+')'],pockets),
   sheet('Visa',['Record ID','Date / month','Type','Person','Category / title','Amount ('+unit+')','Limit used change ('+unit+')','Outstanding ('+unit+')','Months','Classification','Note'],visa),
   sheet('Funding',['Record ID','Date','Type','Amount ('+unit+')','Source','Note'],funding)
  ];
 }
 root.WalletReport={build:build};
 if(typeof module!=='undefined' && module.exports)module.exports=root.WalletReport;
})(typeof window!=='undefined'?window:globalThis);
