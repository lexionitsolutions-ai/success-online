import {panLabel} from './public/document-patterns.js';
import {randomUUID} from 'node:crypto';
import {manageService} from './service-editor.js';
export const CHECKLIST_KEY='_intakeChecklist';
const key=id=>'SERVICE_CHECKLIST_'+id;
const parse=value=>{try{return JSON.parse(value || 'null');}catch{return null;}};
export function caseChecklist(c,variant) {
  const details=parse(c.details_json),saved=details?.[CHECKLIST_KEY];
  const docs=Array.isArray(saved?.documents) ? saved.documents : parse(variant?.documents_json) || [];
  if(details?._intakeUploads?.deferred && !docs.some(d=>panLabel.test(d.label) && (globalThis.IntakeRules?.matches(d.when,details,true) ?? true))){
    return [...docs,{label:'PAN Card',required:false}];
  }
  return docs;
}
export async function checklistOverrides(db) {
  return new Map((await db.all("SELECT name,value FROM integration_settings WHERE name LIKE 'SERVICE_CHECKLIST_%'")).map(row=>[row.name.slice('SERVICE_CHECKLIST_'.length),parse(row.value)]));
}
export function withChecklist(variant,overrides) {
  const saved=overrides.get(variant.id);
  return {...variant,...(saved ? {documents_json:JSON.stringify(saved.documents)} : {}),checklist_revision:saved?.revision || 0};
}
export function editedDocuments(input,current) {
  const fail=message=>{throw Object.assign(new Error(message),{status:400});};
  if(!Array.isArray(input) || input.length>80) fail('A checklist can contain up to 80 documents.');
  const seen=new Set();
  return input.map((item,index)=>{
    if(!item || typeof item!=='object') fail('Enter a valid document.');
    const label=typeof item.label==='string'?item.label.trim():'';
    if(!label || label.length>140 || /[<>\u0000-\u001f]/u.test(label) || label==='Received Document') fail('Use a document name between 1 and 140 characters.');
    if(seen.has(label.toLowerCase())) fail('Document names must be unique.');seen.add(label.toLowerCase());
    if(typeof item.required!=='boolean' || typeof item.multiple!=='boolean' || typeof item.note!=='string' || item.note.length>2000) fail('Enter valid document options and notes (up to 2000 characters).');
    const previous=item.originalLabel ? current.find(d=>d.label===item.originalLabel) : null;
    if(item.originalLabel && !previous) fail('This checklist has changed. Reload it and try again.');
    const result={...(previous || {}),label,required:item.required,multiple:item.multiple,note:item.note.trim(),checklistOrder:index};
    if(previous && previous.label!==label) {delete result.displayLabel;delete result.marathiLabel;}
    return result;
  });
}
const invalid=message=>{throw Object.assign(new Error(message),{status:400});};
const cleanLabel=(value,kind)=>{
  const label=typeof value==='string'?value.normalize('NFC').trim().replace(/\s+/g,' '):'';
  if(!label||label.length>120||/[<>\u0000-\u001f]/u.test(label))invalid('Enter a valid '+kind+' (up to 120 characters).');
  return label;
};
function customFields(list,version){
  if(!Array.isArray(list)||list.length>60)invalid('Use up to 60 questions per version.');
  const seen=new Set(['full name','mobile number','contact number']);
  return list.map(q=>{
    const label=cleanLabel(q?.label,'question'),key=label.toLowerCase();
    if(seen.has(key)||key in Object.prototype||/^_|password/i.test(key))invalid('Choose a different question in '+version+': '+label);
    seen.add(key);
    const field={label,required:q.required!==false,optional:q.required===false,allowNumbers:true};
    switch(q.type){
      case 'digits':return {...field,type:'text',digitsOnly:true,inputMode:'numeric',pattern:'[0-9]+',maxLength:50};
      case 'tel':return {...field,type:'tel',digitsOnly:true,inputMode:'tel',pattern:'[6-9][0-9]{9}',maxLength:10,placeholder:'10-digit mobile number'};
      case 'text':case 'textarea':case 'date':case 'email':return {...field,type:q.type};
      case 'select':{
        if(!Array.isArray(q.options)||q.options.length<2||q.options.length>60)invalid('Add 2 to 60 options for '+label);
        const options=q.options.map(v=>cleanLabel(v,'dropdown option'));
        if(new Set(options.map(v=>v.toLowerCase())).size!==options.length)invalid('Remove repeated options for '+label);
        return {...field,type:'select',options};
      }
      default:invalid('Select an answer type for '+label);
    }
  });
}
async function createService(db,user,input){
  const name=cleanLabel(input?.name,'service name');
  if(!Array.isArray(input.documents)||input.documents.length>80)invalid('Use up to 80 document requirements.');
  const docs=editedDocuments(input.documents.map(d=>{
    const label=cleanLabel(d?.label,'document name').replaceAll("'","’");
    if(keyReserved(label)||/^(other documents|received document)$/i.test(label))invalid('Choose a different document name.');
    return {label,required:d.required!==false,multiple:true,note:''};
  }),[]);
  const variants=['Regular','Pro'].map(version=>{
    const config=input[version];
    if(!Number.isSafeInteger(config?.price)||config.price<1||config.price>100000000)invalid('Enter a positive '+version+' price up to ₹10,00,000.');
    return {version,price:config.price,fields:customFields(config.questions,version)};
  });
  if(db.cloud)await db.one('SELECT pg_advisory_xact_lock(73194207)');
  const services=await db.all('SELECT name FROM services WHERE active=1');
  if(services.some(s=>s.name.normalize('NFC').trim().replace(/\s+/g,' ').toLowerCase()===name.toLowerCase())||name.toLowerCase()==='other services')
    throw Object.assign(new Error('A service with this name already exists.'),{status:409});
  const id='svc_'+randomUUID(),stamp=new Date().toISOString();
  await db.run(`INSERT INTO services(id,name,slug,active,description,official_url,processing_period,admin_review_required)
    VALUES ($id,$name,$slug,1,'','','Confirm at intake',1)`,{$id:id,$name:name,$slug:'custom-'+randomUUID()});
  for(const {version,price,fields} of variants){
    const variant='var_'+randomUUID();
    await db.run(`INSERT INTO variants(id,service_id,name,service_charge,official_fee,tax_rate,fields_json,documents_json,instructions,checklist_version,active)
      VALUES ($id,$service,$name,$price,0,0,$fields,$docs,'',1,1)`,{$id:variant,$service:id,$name:version,$price:price,$fields:JSON.stringify(fields),$docs:JSON.stringify(docs)});
    await db.run(`INSERT INTO service_prices(variant_id,price,original_price,original_config,updated_by,updated_at)
      VALUES ($id,$price,$price,$config,$actor,$stamp)`,{$id:variant,$price:price,$config:JSON.stringify({serviceCharge:price,officialFee:0,taxRate:0}),$actor:user.id,$stamp:stamp});
  }
  await db.run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:'aud_'+randomUUID(),$actor:user.id,$action:'service.create',$type:'service',$entity:id,$reason:name,$at:stamp});
  return {id,name};
}
function keyReserved(label){return label in Object.prototype||label.startsWith('_');}
export function createChecklistAdmin({db,send,body}) {
  return {handle:async(req,res,url,user)=>{
    const item=url.pathname.match(/^\/api\/admin\/services\/([^/]+)$/);
    if(item){
      if(user.role!=='admin'){send(res,403,{error:'Admin access required.'});return true;}
      const input=req.method==='GET'?null:await body(req);
      send(res,200,await manageService(db,user,item[1],req.method,input,customFields));return true;
    }
    const match=url.pathname.match(/^\/api\/admin\/services(?:\/([^/]+)\/checklist)?$/);
    if(!match) return false;
    if(user.role!=='admin') {send(res,403,{error:'Admin access required.'});return true;}
    if(req.method==='POST'&&!match[1]){
      send(res,201,{service:await createService(db,user,await body(req))});return true;
    }
    if(req.method==='GET' && !match[1]) {
      const [services,variants,overrides]=await Promise.all([db.all('SELECT * FROM services WHERE active=1 ORDER BY name'),db.all('SELECT * FROM variants WHERE active=1 ORDER BY name'),checklistOverrides(db)]);
      send(res,200,{services:services.map(s=>({...s,variants:variants.filter(v=>v.service_id===s.id).map(v=>{const current=withChecklist(v,overrides);return {id:v.id,name:v.name,documents:parse(current.documents_json) || [],revision:current.checklist_revision};})}))});return true;
    }
    if(req.method!=='PUT' || !match[1]) {send(res,405,{error:'Method not allowed.'});return true;}
    const b=await body(req),variant=await db.one('SELECT * FROM variants WHERE id=$id AND active=1',{$id:match[1]});
    if(!variant) {send(res,404,{error:'Service request type not found.'});return true;}
    if(db.cloud) await db.one('SELECT pg_advisory_xact_lock(73194206)');
    const overrides=await checklistOverrides(db),current=withChecklist(variant,overrides);
    if(!Number.isInteger(b.revision) || b.revision!==current.checklist_revision) {send(res,409,{error:'Someone updated this checklist. Reload it before saving.'});return true;}
    const targets=b.allVariants===true ? await db.all('SELECT * FROM variants WHERE service_id=$service AND active=1',{$service:variant.service_id}) : [variant];
    const changes=targets.map(v=>{
      const selected=withChecklist(v,overrides);
      if(v.id!==variant.id && b.revisions?.[v.id]!==selected.checklist_revision) throw Object.assign(new Error('Another request type was updated. Reload before saving all checklists.'),{status:409});
      return {variant:v,documents:editedDocuments(b.documents,parse(selected.documents_json) || []),revision:selected.checklist_revision+1};
    });
    for(const change of changes) {
      const value={documents:change.documents,revision:change.revision,updatedBy:user.id,updatedAt:new Date().toISOString()};
      await db.run('INSERT INTO integration_settings(name,value) VALUES ($name,$value) ON CONFLICT(name) DO UPDATE SET value=excluded.value',{$name:key(change.variant.id),$value:JSON.stringify(value)});
    }
    await db.run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:'aud_'+randomUUID(),$actor:user.id,$action:'service.checklist_update',$type:'service',$entity:variant.service_id,$reason:`Updated ${changes.length} checklist(s); ${b.documents.length} document requirements; existing cases preserved.`,$at:new Date().toISOString()});
    send(res,200,{ok:true,updated:changes.map(c=>({id:c.variant.id,revision:c.revision}))});return true;
  }};
}
