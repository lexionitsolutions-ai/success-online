
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
export async function receiptPDF(p){
  const {default:PDF}=await import('pdfkit');
  const doc=new PDF({size:'A4',margin:42,info:{Title:'Success Online '+(p.statement?'Balance statement':'Payment receipt')}});
  const chunks=[];
  const done=new Promise((resolve,reject)=>{
    doc.on('data',c=>chunks.push(c));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject);
  });
  doc.registerFont('mr',require.resolve('@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-400-normal.woff2'));
  function line(label,value){
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#50657e').text(label);
    const parts=String(value||'—').match(/[\u0900-\u097f\u200c\u200d]+|[^\u0900-\u097f\u200c\u200d]+/gu);
    parts.forEach((part,i)=>doc.font(part.match(/[\u0900-\u097f]/)?'mr':'Helvetica').fontSize(13).fillColor('#12294b').text(part,{continued:i<parts.length-1}));
    doc.moveDown(.55);
  }
  const rs=x=>'INR '+(x/100).toFixed(2);
  doc.font('Helvetica-Bold').fontSize(24).fillColor('#0b55ac').text('Success Online');
  doc.fontSize(16).fillColor('#12294b').text(p.statement?'Balance statement - no payment received':p.status==='REFUNDED'?'Original receipt - refunded':'Verified payment receipt').moveDown();
  if(!p.statement)line('Receipt number',p.id);
  line('Case reference',p.case_ref);
  line('Customer',[p.customer_name,p.customer_mobile?'******'+p.customer_mobile.slice(-4):''].join('  '));
  line('Service',[p.service_name,p.variantName].filter(Boolean).join(' / '));
  line('Date and time (IST)',new Date(p.verified_at||p.created_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}));
  if(!p.statement){
    line('Method and reference',[(p.payment_method||p.gateway),p.transaction_id||p.gateway_order_id].join(' / '));
    line('Verified collection',rs(p.payableAmount??p.amount));
  }
  line('Total',rs(p.balance?.total??p.amount));
  line('Remaining balance at download',rs(p.balance?.pendingAmount??(p.status==='REFUNDED'?p.amount:0)));
  for(const item of p.items||[])line(item.ref,item.service_name+' '+rs(item.amount));
  doc.end();return done;
}

export async function sendReceipt(res,p){
  const data=await receiptPDF(p);
  res.writeHead(200,{'content-type':'application/pdf','content-disposition':'attachment; filename="Success-Online-'+String(p.id).replace(/[^a-z0-9_-]/gi,'')+'.pdf"'});
  res.end(data);
}
