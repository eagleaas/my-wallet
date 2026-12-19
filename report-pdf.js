/* PDF captures use the same point sizes, cell geometry, merges and styles as
   the reference. Canvas renders Unicode text with the device's Arial font or
   its browser fallback, so Arabic profile names are kept intact. */
(function(root){
 'use strict';
 function format(v,s){if(typeof v!=='number')return v==null?'':String(v);if(s.numberFormat==='General')return String(v);if(!v)return '\u2014';var n=Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});return v<0?'('+n+')':n;}
 function wrap(ctx,text,width){var lines=[],parts=text.split(/\n/);parts.forEach(function(part){var line='';part.split(/\s+/).forEach(function(word){var next=line?line+' '+word:word;if(ctx.measureText(next).width>width && line){lines.push(line);line=word;}else line=next;});lines.push(line);});return lines;}
 function drawCell(ctx,text,x,y,w,h,s){
  if(s.fill){ctx.fillStyle=s.fill;ctx.fillRect(x,y,w,h);}
  ctx.strokeStyle='#000000';ctx.lineWidth=0.5;
  var edges=s.borders || {};
  [['left',x,y,x,y+h],['right',x+w,y,x+w,y+h],['top',x,y,x+w,y],['bottom',x,y+h,x+w,y+h]].forEach(function(e){if(edges[e[0]]){ctx.beginPath();ctx.moveTo(e[1],e[2]);ctx.lineTo(e[3],e[4]);ctx.stroke();}});
  if(text==='')return;
  ctx.save();ctx.beginPath();ctx.rect(x+1,y+1,w-2,h-2);ctx.clip();
  ctx.font=(s.bold?'bold ':'')+s.size+'px "'+s.font+'",Arial,sans-serif';ctx.fillStyle=typeof text==='number' && text<0?'#ff0000':s.color;
  var lines=s.wrap?wrap(ctx,format(text,s),w-4):[format(text,s)],lh=s.size*1.18;
  ctx.textBaseline='middle';ctx.textAlign=s.align==='center'?'center':s.align==='right'?'right':'left';
  var tx=s.align==='center'?x+w/2:s.align==='right'?x+w-2:x+2;
  var ty=s.vertical==='center'?y+h/2-(lines.length-1)*lh/2:y+h-lines.length*lh+lh/2;
  lines.forEach(function(line,i){ctx.fillText(line,tx,ty+i*lh);});ctx.restore();
 }
 async function build(report,title){
  var spec=root.WalletExportTemplate,doc=await root.PDFLib.PDFDocument.create();doc.setTitle(title);doc.setProducer('MA7FAZTY');
  // A3 preserves the reference's original 10 pt type and cell dimensions.
  var pw=841.89,ph=1190.55,margin=36,scale=2,widths=Array(10).fill(72);
  spec.columns.forEach(function(c){for(var i=Number(c.min)-1;i<Number(c.max);i++)widths[i]=(Math.floor(Number(c.width)*7+5))*0.75;});
  var x=[margin];widths.forEach(function(w){x.push(x.at(-1)+w);});
  var sm={};spec.cells.forEach(function(c){sm[c.ref]=spec.styles[c.style];});
  var rows=report[0].rows,start=0;
  while(start<40){
   var canvas=document.createElement('canvas');canvas.width=Math.ceil(pw*scale);canvas.height=Math.ceil(ph*scale);var ctx=canvas.getContext('2d');ctx.scale(scale,scale);ctx.fillStyle='#fff';ctx.fillRect(0,0,pw,ph);
   var y=margin,r=start;
   for(;r<40;r++){
    var h=spec.rows[r].height;if(y+h>ph-margin)break;
    if(r===24 && start!==24)break;
    // Avoid leaving a section heading alone at a page boundary.
    if([0,5,13,19,24].includes(r) && y+h+spec.rows[r+1].height+spec.rows[r+2].height>ph-margin)break;
    for(var c=0;c<7;c++){
     var ref=String.fromCharCode(65+c)+(r+1),s=sm[ref] || spec.styles[0];
     var merge=spec.merges.find(function(m){return m.split(':')[0]===ref;});if(c===1 && spec.merges.includes('A'+(r+1)+':B'+(r+1)))continue;
     drawCell(ctx,rows[r][c],x[c],y,merge?widths[c]+widths[c+1]:widths[c],h,s);
    }
    y+=h;
   }
   var png=await doc.embedPng(canvas.toDataURL('image/png')),page=doc.addPage([pw,ph]);page.drawImage(png,{x:0,y:0,width:pw,height:ph});start=r;
  }
  // Detail tabs follow the reference summary, with repeated table headers.
  for(var tab=1;tab<report.length;tab++){
   var table=report[tab],index=1,middle=(1190.55-margin*2-130-220)/(table.rows[0].length-2),detailWidths=table.rows[0].map(function(_,i){return i===0?130:i===table.rows[0].length-1?220:middle;});
   do{
    var cw=1190.55,ch=841.89,dc=document.createElement('canvas');dc.width=Math.ceil(cw*scale);dc.height=Math.ceil(ch*scale);var dx=dc.getContext('2d');dx.scale(scale,scale);dx.fillStyle='#fff';dx.fillRect(0,0,cw,ch);dx.fillStyle='#000';dx.font='bold 10px Arial,sans-serif';dx.fillText(table.key+' — '+title,margin,margin);
    var ty=margin+14,header=Object.assign({},spec.styles[5],{size:10}),body=Object.assign({},spec.styles[2],{size:10});
    function tableRow(row,isHeader){
     var max=26;dx.font=(isHeader?'bold ':'')+'10px Arial,sans-serif';
     row.forEach(function(v,i){max=Math.max(max,wrap(dx,String(v==null?'':v),detailWidths[i]-4).length*12+8);});
     return max;
    }
    function paint(row,height,isHeader){var tx=margin;row.forEach(function(v,i){drawCell(dx,v,tx,ty,detailWidths[i],height,isHeader?header:typeof v==='number'?Object.assign({},spec.styles[3],{size:10}):body);tx+=detailWidths[i];});ty+=height;}
    paint(table.rows[0],tableRow(table.rows[0],true),true);
    while(index<table.rows.length){var rh=tableRow(table.rows[index],false);if(ty+rh>ch-margin && ty>margin+80)break;paint(table.rows[index],Math.min(rh,ch-margin-ty),false);index++;}
    var di=await doc.embedPng(dc.toDataURL('image/png')),dp=doc.addPage([cw,ch]);dp.drawImage(di,{x:0,y:0,width:cw,height:ch});
   }while(index<table.rows.length);
  }
  return doc.save();
 }
 root.WalletPdf={build:build};
})(window);
