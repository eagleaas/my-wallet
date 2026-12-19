(function(root){
 'use strict';
 var months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
 function fileName(month){if(!/^\d{4}-(0[1-9]|1[012])$/.test(month))throw new Error('Choose a valid month');return months[Number(month.slice(5))-1]+' - '+month.slice(0,4)+' - MA7FAZTY';}
 function summary(month,currency,tables,dataSource){
  var spec=root.WalletExportTemplate,rows=Array.from({length:43},function(){return Array(10).fill('');}),metrics={};
  tables[0].rows.forEach(function(r){metrics[r[0]]=r[1];});
  spec.cells.forEach(function(c){var m=c.ref.match(/^([A-Z]+)(\d+)$/),col=m[1].charCodeAt(0)-65;rows[Number(m[2])-1][col]=c.value;});
  rows[2][1]=month;rows[3][1]=currency;
  var mapping={8:'Total cash-in',9:'Money in House',10:'Home expenses',11:'All expenses',12:'Convenience',22:'Visa purchases this month',23:'Installments outstanding',27:'Add money',28:'Cash-in (INSTAPAY)',29:'Total Cash-out',30:'Cash (normal expenses)',31:'Instapay (normal expenses)',32:'Visa (normal expenses, excluding others)',33:'Pending receivables',34:'Visa credit limit',35:'Card adjustments through month',36:'Visa limit left',37:'Wallet cash funding',38:'Earlier money (retained)'};
  Object.keys(mapping).forEach(function(r){rows[Number(r)-1][1]=metrics[mapping[r]]==null?'':metrics[mapping[r]];});
  var pockets=tables[3].rows.slice(1);
  for(var i=0;i<3;i++){var p=pockets[i] || ['','','','','','','',''];rows[15+i]=[p[0],p[1],p[4],p[5],p[6],p[2],p[3],'','',''];}
  rows[14]=['Pocket','Cash-in cash ('+currency+')','Cash spent ('+currency+')','Cash left ('+currency+')','Paid by Visa ('+currency+')','Cash-in Instapay ('+currency+')','Money in ('+currency+')','','',''];
  rows[39][1]=dataSource || 'Monthly wallet records';
  return rows;
 }
 function report(month,currency,tables,dataSource){return tables.map(function(s,i){return i?{key:s.key,rows:s.rows}:{key:'Summary',rows:summary(month,currency,tables,dataSource),layout:'test-Sheet1-v1'};});}
 function csvRows(report){var rows=report[0].rows.map(function(r){return r.slice(0,7);});report.slice(1).forEach(function(s){rows.push([], [s.key]);s.rows.forEach(function(r){rows.push(r);});});return rows;}
 root.WalletLayout={fileName:fileName,summary:summary,report:report,csvRows:csvRows};
 if(typeof module!=='undefined'&&module.exports)module.exports=root.WalletLayout;
})(typeof window!=='undefined'?window:globalThis);
