import {createHmac,timingSafeEqual} from 'node:crypto';
import {CASH_SALES_ID} from './cash-payments.js';
// Customer sessions use the existing ownership checks, without creating staff accounts.
export const isPublicCustomer = user => user?.role === 'customer' || user?.id?.startsWith('guest_');
// An inactive, non-login owner keeps the pricing foreign key separate from staff.
export const independentId='pricing_independent';
export async function ensureIndependentPricing(db) {
  if(await db.one('SELECT id FROM users WHERE id=$id',{$id:independentId})) return;
  await db.transaction(async()=>{
    await db.run("INSERT INTO users(id,name,role,active,created_at) VALUES ($id,'Independent Customers','pricing',0,$at) ON CONFLICT(id) DO NOTHING",{$id:independentId,$at:new Date().toISOString()});
    await db.run("INSERT INTO salesperson_prices(sales_user_id,variant_id,price,updated_by,updated_at) SELECT $id,p.variant_id,p.price,p.updated_by,p.updated_at FROM salesperson_prices p JOIN variants v ON v.id=p.variant_id JOIN services s ON s.id=v.service_id WHERE p.sales_user_id=$branch AND s.slug!='income-certificate' ON CONFLICT(sales_user_id,variant_id) DO NOTHING",{$id:independentId,$branch:CASH_SALES_ID});
  });
}
export const customerPricingOwner = user => isPublicCustomer(user) ? independentId : user.id;
export function customerSession(user) {
  return isPublicCustomer(user) ? {...user, role:'sales', publicCustomer:true} : user;
}
export function publicCustomerRoute(method, path) {
  if (method === 'GET') return ['/api/me','/api/services','/api/cases','/api/customers','/api/notifications','/api/payments','/api/payment-settings','/api/workspace/documents'].includes(path)
    || /^\/api\/cases\/[^/]+(?:\/messages)?$/.test(path)
    || /^\/api\/documents\/[^/]+\/(download|preview|view)$/.test(path)
    || /^\/api\/payments\/[^/]+(?:\/receipt)?$/.test(path);
  if (method === 'POST') return ['/api/cases','/api/notifications/read'].includes(path)
    || /^\/api\/cases\/[^/]+\/(documents|upload-url|finish-uploads|resume-upload|remove-document|submit-review|submit-reupload|payment-order|remark|enquiry)$/.test(path)
    || /^\/api\/payments\/[^/]+\/(initiate|submit|cancel|check)$/.test(path);
  return method === 'DELETE' && /^\/api\/cases\/[^/]+$/.test(path);
}
export function customerContact(input) {
  const mobile = String(input?.whatsapp || input?.mobile || '').trim();
  if (!/^[6-9]\d{9}$/.test(mobile) || input?.whatsappConsent !== true) {
    throw Object.assign(new Error('Enter your 10-digit WhatsApp number and agree to receive your case documents on WhatsApp.'), {status:400});
  }
  return {number:'91'+mobile, consentAt:new Date().toISOString(), channel:'device'};
}

const equal=(a,b)=>typeof a==='string' && typeof b==='string' && Buffer.byteLength(a)===Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));

export function createCustomerDownloads({db,secret,caseRow,send,body,serveDocument}) {
  const sign=(id,expires)=>createHmac('sha256',secret).update(`customer-document|${id}|${expires}`).digest('hex');
  async function released(c) {
    if(!c || !['Closed','Delivered'].includes(c.status)) return null;
    const row=await caseRow(c);
    return row.publicCustomerContact && row.payment_state==='paid' && row.received_document ? row : null;
  }
  async function handle(req,res,url,user) {
    if(url.pathname==='/api/public/documents') {
      if(req.method!=='POST') {send(res,405,{error:'Method not allowed'});return true;}
      const b=await body(req),mobile=String(b.mobile || '').trim();
      if(!/^[6-9]\d{9}$/.test(mobile)) {send(res,400,{error:'Enter the valid 10-digit mobile number you gave in customer details.'});return true;}
      const ip=process.env.VERCEL ? req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress : req.socket?.remoteAddress;
      const key='PUBLIC_DOWNLOAD_LIMIT_'+createHmac('sha256',secret).update(String(ip)+'|'+Math.floor(Date.now()/3600000)).digest('hex');
      if(db.cloud) await db.one('SELECT pg_advisory_xact_lock(hashtext($key))',{$key:key});
      const limit=Number((await db.one('SELECT value FROM integration_settings WHERE name=$name',{$name:key}))?.value || 0);
      if(limit>=30) {send(res,429,{error:'Too many document searches. Please try again later.'});return true;}
      await db.run('INSERT INTO integration_settings(name,value) VALUES ($name,$value) ON CONFLICT(name) DO UPDATE SET value=$value',{$name:key,$value:String(limit+1)});
      const rows=await db.all("SELECT c.* FROM cases c JOIN customers cu ON cu.id=c.customer_id WHERE cu.mobile=$mobile AND c.status!='Deleted' AND c.details_json LIKE '%\"_intakePublicCustomer\"%' ORDER BY c.created_at DESC LIMIT 1000",{$mobile:mobile});
      const documents=[];
      for(const c of rows) {
        if(c.sales_user_id!==user?.id)continue;
        const row=await released(c);if(!row) continue;
        const doc=row.received_document,expires=String(Date.now()+15*60*1000);
        documents.push({ref:c.ref,service:row.service.name,fileName:doc.file_name,downloadUrl:`/api/public/documents/${encodeURIComponent(doc.id)}?expires=${expires}&signature=${sign(doc.id,expires)}`});
        if(documents.length===50) break;
      }
      send(res,200,{documents,message:documents.length?'Your completed documents are ready to download.':'No completed document is available. Check your mobile number or try again after completion.'});return true;
    }
    const match=url.pathname.match(/^\/api\/public\/documents\/([^/]+)$/);
    if(!match) return false;
    if(req.method!=='GET') {send(res,405,{error:'Method not allowed'});return true;}
    const expires=url.searchParams.get('expires') || '',signature=url.searchParams.get('signature') || '';
    if(!/^\d{13}$/.test(expires) || Number(expires)<Date.now() || !equal(signature,sign(match[1],expires))) {send(res,403,{error:'This download link is invalid or expired. Search for your document again.'});return true;}
    const doc=await db.one("SELECT * FROM documents WHERE id=$id AND doc_type='Received Document' AND state='uploaded'",{$id:match[1]});
    const c=doc && await db.one('SELECT * FROM cases WHERE id=$id',{$id:doc.case_id}),row=await released(c);
    if(!row || c.sales_user_id!==user?.id || row.received_document.id!==doc.id) {send(res,404,{error:'This document is not available for download.'});return true;}
    await serveDocument(res,doc);return true;
  }
  return {handle};
}
