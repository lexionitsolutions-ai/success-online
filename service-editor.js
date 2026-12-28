import {randomUUID,createHash} from 'node:crypto';
import {quotedServices} from './case-quotes.js';
import './public/intake-rules.js';

const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const versions=['Regular','Pro'];
const identity=s=>s.trim().replace(/\s+/g,' ').normalize('NFC').toLowerCase();
const available=(service,v,version)=>IntakeRules.availableVariant(service.slug,v.name,version==='Pro');
const parse=value=>JSON.parse(value||'{}');

export function intakeForm(slug,variant,pro){
  const form=IntakeRules.form(slug,variant.name,JSON.parse(variant.fields_json||'[]'),JSON.parse(variant.documents_json||'[]'),pro);
  const saved=parse(variant.editor).forms?.[variant.id]?.[pro?'Pro':'Regular'];
  if(!saved)return form;
  const names=new Set(saved.map(f=>f.label));
  const removed=new Set(form.fields.filter(f=>!names.has(f.label)).map(f=>f.label));
  const orphan=when=>Array.isArray(when)?when.some(orphan):when&&removed.has(when.field);
  // A removed parent must not leave invisible required fields or impossible uploads.
  form.fields=saved.map(f=>{
    const field={...f};
    if(orphan(f.when)){delete field.when;field.required=false;field.optional=true;}
    if(orphan(f.defaultWhen))delete field.defaultWhen;
    if(f.computedSum?.some(k=>removed.has(k)))delete field.computedSum;
    return field;
  });
  form.documents=form.documents.map(d=>orphan(d.when)?{...d,when:undefined,required:false}:d);
  return form;
}

export async function restoreEditedServices(db){
  for(const row of await db.all("SELECT id,payload FROM app_records WHERE id LIKE 'service-editor:%'")){
    const data=parse(row.payload);
    await db.run('UPDATE services SET name=$name,description=$description,active=$active WHERE id=$id',
      {$name:data.name,$description:data.description,$active:data.deleted?0:1,$id:row.id.slice('service-editor:'.length)});
  }
}

function editable(f){
  const type=f.digitsOnly&&f.type==='text'?'digits':f.type||'text';
  return {key:f.label,label:f.displayLabel||f.label,type,required:f.type==='select'?!f.optional:!!f.required,
    choices:(f.options||[]).join('\n'),special:!!(f.sensitive||f.computedSum),conditional:!!f.when};
}
function format(service,variants){
  const result={name:service.name,description:service.description||'',variants:variants.map(v=>{
    const forms={};
    for(const version of versions)if(available(service,v,version))
      forms[version]=intakeForm(service.slug,v,version==='Pro').fields.map(editable);
    return {id:v.id,name:v.name,price:v.price??v.service_charge,forms,
      quote:quotedServices.includes(service.slug)&&!(service.slug==='passport'&&v.name!=='Application')&&!parse(v.editor).fixed?.[v.id]};
  })};
  result.revision=createHash('sha256').update(JSON.stringify(result)).digest('hex');
  return result;
}
function updateQuestions(current,items,customFields,version,slug){
  if(!Array.isArray(items)||items.length>Math.max(100,current.length))fail(400,'Check the question list.');
  const used=new Set(),labels=new Set(),keys=new Set();
  return items.map(item=>{
    const original=current.find(f=>f.label===item.key);
    if(item.key&&(!original||used.has(item.key)))fail(409,'Questions changed. Reopen the editor.');
    if(original)used.add(item.key);
    const title=typeof item.label==='string'?item.label.trim():'';
    const before=original&&editable(original);
    if(!title||labels.has(identity(title))||title!==before?.label&&(title.length>200||/[<>\u0000-\u001f]/.test(title)))fail(400,'Use unique, non-empty questions in '+version+'.');
    labels.add(identity(title));
    const same=before&&item.type===before.type&&item.choices===before.choices;
    const route={passport:IntakeRules.age,'domicile-certificate':IntakeRules.birth,gazette:IntakeRules.evidence}[slug];
    if(original&&route&&original.label===route&&(!same||item.required!==before.required))
      fail(400,'This dropdown selects a price. Keep its options or delete it to use the request type selector.');
    let field;
    if(same)field={...original};
    else{
      if(before?.special)fail(400,'Keep the original answer type for a protected or calculated field.');
      const options=typeof item.choices==='string'?item.choices.split('\n').map(v=>v.trim()).filter(Boolean):[];
      const [fresh]=customFields([{label:original?'Edited question':title,type:item.type,required:item.required,options}],version);
      field={...fresh,when:original?.when,section:original?.section,fullWidth:original?.fullWidth};
    }
    if(original){
      field.label=original.label;
      if(title!==before.label)field.displayLabel=title;
      else if(original.displayLabel)field.displayLabel=original.displayLabel;
      if(before.required!==item.required){field.required=!!item.required;field.optional=!field.required;delete field.answerGroup;}
    }
    if(keys.has(field.label))fail(400,'A question already uses this name.');
    keys.add(field.label);
    return field;
  });
}

export async function manageService(db,user,id,method,input,customFields){
  if(!['GET','PUT','DELETE'].includes(method))fail(405,'Method not allowed.');
  if(db.cloud&&method!=='GET')await db.one('SELECT pg_advisory_xact_lock(73194207)');
  const service=await db.one('SELECT * FROM services WHERE id=$id AND active=1',{$id:id});
  if(!service)fail(404,'Service no longer available.');
  const record='service-editor:'+id;
  const saved=await db.one('SELECT payload FROM app_records WHERE id=$record',{$record:record});
  const data=parse(saved?.payload);
  const variants=await db.all('SELECT v.*,p.price FROM variants v LEFT JOIN service_prices p ON p.variant_id=v.id WHERE v.service_id=$id AND v.active=1 ORDER BY v.name,v.id',{$id:id});
  for(const variant of variants)variant.editor=saved?.payload;
  const model=format(service,variants);
  if(method==='GET')return model;
  if(input?.revision!==model.revision)fail(409,'Service changed. Reopen it to see the latest version.');
  const deleted=method==='DELETE';
  const name=deleted?service.name:typeof input.name==='string'?input.name.trim():'';
  const description=deleted?service.description||'':typeof input.description==='string'?input.description.trim():'';
  if(!deleted){
    if(!name||name.length>120||/[<>\u0000-\u001f]/.test(name)||description.length>1500)fail(400,'Check the service name and description.');
    const others=await db.all('SELECT name FROM services WHERE active=1 AND id!=$id',{$id:id});
    if(identity(name)==='other services'||others.some(s=>identity(s.name)===identity(name)))fail(409,'This service name is already in use.');
    data.forms||={};data.fixed||={};
    for(const v of variants){
      const old=model.variants.find(item=>item.id===v.id);
      const change=input.variants?.find?.(item=>item.id===v.id);
      if(!change)fail(400,'Missing service option.');
      for(const version of Object.keys(old.forms)){
        const submitted=change.forms?.[version];
        if(JSON.stringify(submitted)===JSON.stringify(old.forms[version]))continue;
        const current=intakeForm(service.slug,v,version==='Pro').fields;
        const updated=updateQuestions(current,submitted,customFields,version,service.slug);
        (data.forms[v.id]||={})[version]=updated;
      }
      if(change.price!==old.price){
        if(!Number.isSafeInteger(change.price)||change.price<1||change.price>100000000)fail(400,'Enter a positive price up to INR 10,00,000.');
        await db.run('UPDATE service_prices SET price=$price,updated_by=$actor,updated_at=$at WHERE variant_id=$id',
          {$price:change.price,$actor:user.id,$at:new Date().toISOString(),$id:v.id});
        if(old.quote)data.fixed[v.id]=true;
      }
    }
  }
  Object.assign(data,{name,description,deleted});
  await db.run('INSERT INTO app_records(id,payload) VALUES ($id,$data) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload',{$id:record,$data:JSON.stringify(data)});
  await db.run('UPDATE services SET name=$name,description=$description,active=$active WHERE id=$id',{$name:name,$description:description,$active:deleted?0:1,$id:id});
  await db.run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:'aud_'+randomUUID(),$actor:user.id,$action:deleted?'service.delete':'service.edit',$type:'service',$entity:id,$reason:name,$at:new Date().toISOString()});
  return {ok:true,id,name};
}
