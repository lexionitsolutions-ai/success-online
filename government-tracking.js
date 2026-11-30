import {randomUUID, timingSafeEqual} from 'node:crypto';
import {load} from 'cheerio';
import {governmentService,governmentServiceCatalog,trackingPortal} from './government-tracking-services.js';

export const GOVERNMENT_TRACKING_KEY = '_governmentTracking';
export const trackingPortals = Object.freeze({
  passport:'https://www.passportindia.gov.in/psp/trackApplicationService',
  gazette:'https://egazzete.mahaonline.gov.in/Forms/CitizenApplicationStatus.aspx',
  aaplesarkar:'https://aaplesarkar.mahaonline.gov.in/en'
});
const passportEndpoint = 'https://api1.passportindia.gov.in/v1/online/trackStatusForFileNo';
const closed = new Set(['Deleted','Cancelled','Closed','Delivered']);
const problem = (code,message,status=400) => Object.assign(new Error(message),{code,status});
const plain = value => load(`<div>${String(value ?? '')}</div>`).text().replace(/\s+/g,' ').trim();
const boundedStatus = value => {
  if(typeof value!=='string') throw problem('portal_changed','The official portal returned an unrecognized status.',502);
  const text=plain(value);
  if(!text || text.length>2000) throw problem('portal_changed','The official portal returned an unrecognized status.',502);
  return text;
};
export function validateTracking(provider,input,today=new Date().toISOString().slice(0,10)) {
  if(!input || typeof input!=='object' || Array.isArray(input)) throw problem('invalid','Enter valid government tracking details.');
  const capability=governmentServiceCatalog.find(service=>service.slug===provider);
  if(!capability) throw problem('unsupported','An official tracking route has not been configured for this service.');
  if(input.enabled!==undefined && typeof input.enabled!=='boolean') throw problem('invalid','Choose whether automatic checking is enabled.');
  if(capability.mode==='manual' || input.trackingMethod==='manual') {
    const applicationReference=String(input.applicationReference || '').trim();
    if(!/^[a-zA-Z0-9/-]{1,80}$/.test(applicationReference)) throw problem('invalid','Enter the application or registration reference from the receipt.');
    return {provider:'manual',serviceSlug:provider,applicationReference,enabled:false};
  }
  if(capability.provider==='aaplesarkar') {
    const applicationId=String(input.applicationId || '').trim(),portalService=capability.portalServices.find(service=>service.id===String(input.portalServiceId || ''));
    if(!/^[a-zA-Z0-9/-]{1,80}$/.test(applicationId)) throw problem('invalid','Enter the Aaple Sarkar application ID from the receipt.');
    if(!portalService) throw problem('invalid','Choose the exact service shown on the Aaple Sarkar receipt.');
    return {provider:'aaplesarkar',serviceSlug:provider,applicationId,portalServiceId:portalService.id,department:portalService.department,enabled:input.enabled!==false};
  }
  if(provider==='passport') {
    const fileNumber=String(input.fileNumber || '').trim().toUpperCase(),dateOfBirth=String(input.dateOfBirth || '');
    if(!/^[A-Z]{2}\d{13}$/.test(fileNumber)) throw problem('invalid','Enter the 15-character passport file number from the acknowledgement, not the application reference number.');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) || !Number.isFinite(Date.parse(dateOfBirth)) || new Date(dateOfBirth).toISOString().slice(0,10)!==dateOfBirth || dateOfBirth>today || dateOfBirth<'1900-01-01') throw problem('invalid','Enter a valid applicant date of birth.');
    return {provider,fileNumber,dateOfBirth,enabled:input.enabled!==false};
  }
  const service=String(input.service || '').trim(),applicantId=String(input.applicantId || '').trim(),registrationNumber=String(input.registrationNumber || '').trim();
  if(!['Change in Name','Change in Date of Birth','Change in Religion'].includes(service)) throw problem('invalid','Choose the Gazette service.');
  if(![applicantId,registrationNumber].every(value=>/^[a-zA-Z0-9/-]{1,80}$/.test(value))) throw problem('invalid','Enter the Gazette applicant ID and registration number from the receipt.');
  return {provider,service,applicantId,registrationNumber,enabled:input.enabled!==false};
}
export function publicTracking(tracking,includeInputs=false) {
  if(!tracking) return null;
  const {provider,enabled,status,lastAttemptAt,lastCheckedAt,lastError,nextCheckAt,history=[],lastVerifiedAt,lastManualCheckAt,statusSource}=tracking;
  return {provider,enabled,status:status || null,lastAttemptAt,lastCheckedAt,lastError,nextCheckAt,history,lastVerifiedAt,lastManualCheckAt,statusSource,automaticChecksConfigured:Boolean(process.env.CRON_SECRET),portalUrl:trackingPortal(tracking),...(includeInputs ? {fileNumber:tracking.fileNumber,dateOfBirth:tracking.dateOfBirth,service:tracking.service,applicantId:tracking.applicantId,registrationNumber:tracking.registrationNumber,applicationId:tracking.applicationId,portalServiceId:tracking.portalServiceId,applicationReference:tracking.applicationReference,serviceSlug:tracking.serviceSlug,revision:tracking.revision} : {})};
}
function challenge(html) {
  const $=load(html);
  if($('.g-recaptcha,.h-captcha,[data-sitekey]').length || $('input:not([type=hidden])').toArray().some(el=>/captcha|verification.?code|otp/i.test([$(el).attr('name'),$(el).attr('id'),$(el).attr('placeholder')].join(' '))) || $('img').toArray().some(el=>/captcha/i.test($(el).attr('src') || '')) || /verify (?:that )?you are human|access denied|unusual traffic|checking your browser/i.test($('body').text())) throw problem('manual_required','The official portal requires a manual security check. Open the official tracker.',502);
  return $;
}
async function requestText(url,options,fetchImpl,signal) {
  const response=await fetchImpl(url,{...options,signal,redirect:'manual'});
  if([401,403,429].includes(response.status)) throw problem('manual_required','The official portal restricted automated checking. Open the official tracker.',502);
  if(response.status>=300 && response.status<400) throw problem('manual_required','The official portal redirected the check. Open the official tracker.',502);
  if(!response.ok) throw problem('unavailable','The official portal is temporarily unavailable. The last confirmed status is unchanged.',502);
  if(Number(response.headers.get('content-length'))>2_000_000) throw problem('portal_changed','The official portal response was too large.',502);
  let text='';const decoder=new TextDecoder();
  for await (const chunk of response.body || []) {
    text+=decoder.decode(chunk,{stream:true});
    if(Buffer.byteLength(text)>2_000_000) throw problem('portal_changed','The official portal response was too large.',502);
  }
  text+=decoder.decode();return {text,response};
}
export function parsePassportStatus(data,fileNumber) {
  const map=data?.requestResponseMap;
  if(map?.redirect_URL) throw problem('manual_required','This application requires checking on the official tracker.',502);
  const row=map?.applicationStatus?.[0];
  if(!row) {
    const message=plain((data?.actionErrors || []).join(' '));
    if(/captcha|otp|verification code|access denied/i.test(message)) throw problem('manual_required','The official portal requires a manual security check.',502);
    if(/not (?:found|available|exist)|invalid|no (?:record|data)|match/i.test(message)) throw problem('not_found','No matching application was returned. Verify the file number and date of birth.',502);
    throw problem('portal_changed','The official portal did not return a recognizable application status.',502);
  }
  if(String(row.FILE_NO || '').toUpperCase()!==fileNumber) throw problem('identity_mismatch','The official response did not match this file number. No status was saved.',502);
  return boundedStatus(row.STATUS_MESSAGE);
}
const fieldDescription = ($,element) => {
  const node=$(element),id=node.attr('id');
  const label=id ? $('label').filter((_,el)=>$(el).attr('for')===id).text() : '';
  return [label,node.attr('name'),id,node.attr('placeholder'),node.attr('aria-label'),node.closest('td').prev('td').text()].join(' ');
};
function gazetteForm(html,config) {
  const $=challenge(html),form=$('form').first();
  if(!form.length) throw problem('portal_changed','The Gazette tracking form has changed. Use the official tracker.',502);
  const fields=new URLSearchParams();
  form.find('input[name]').each((_,el)=>{const node=$(el),type=(node.attr('type') || 'text').toLowerCase();if(!['submit','button','image','checkbox','radio','file'].includes(type)) fields.set(node.attr('name'),node.attr('value') || '');});
  form.find('select[name]').each((_,el)=>{const node=$(el);fields.set(node.attr('name'),node.find('option[selected]').attr('value') || node.find('option').first().attr('value') || '');});
  fields.set('__EVENTTARGET','');fields.set('__EVENTARGUMENT','');
  const serviceSelect=form.find('select[name]').filter((_,el)=>/service/i.test(fieldDescription($,el))).first();
  const applicant=form.find('input[name]').filter((_,el)=>/applicant/i.test(fieldDescription($,el)) && !/hidden/i.test($(el).attr('type') || '')).first();
  const registration=form.find('input[name]').filter((_,el)=>/registration|reg(?:no|number)/i.test(fieldDescription($,el)) && !/hidden/i.test($(el).attr('type') || '')).first();
  if(!serviceSelect.length || !applicant.length || !registration.length) throw problem('portal_changed','The Gazette tracking fields could not be recognized. Use the official tracker.',502);
  const serviceWords={'Change in Name':/name|नाव/i,'Change in Date of Birth':/birth|age|वय|जन्म/i,'Change in Religion':/religion|धर्म/i};
  const option=serviceSelect.find('option').filter((_,el)=>serviceWords[config.service].test($(el).text()) && !!$(el).attr('value')).first();
  if(!option.length) throw problem('portal_changed','The selected Gazette service is not available on the official tracker.',502);
  const serviceName=serviceSelect.attr('name'),serviceValue=option.attr('value');
  const needsPostback=/__doPostBack/.test(serviceSelect.attr('onchange') || '') && fields.get(serviceName)!==serviceValue;
  fields.set(serviceName,serviceValue);
  fields.set(applicant.attr('name'),config.applicantId);fields.set(registration.attr('name'),config.registrationNumber);
  const submit=form.find('input[type=submit],button[type=submit],input[type=image]').filter((_,el)=>/check|search|status|show|submit|पहा/i.test([$(el).attr('value'),$(el).text(),$(el).attr('name')].join(' '))).first();
  if(!submit.length) throw problem('portal_changed','The Gazette tracking button could not be recognized.',502);
  if(submit.attr('name')) {
    if(submit.attr('type')==='image') {fields.set(submit.attr('name')+'.x','1');fields.set(submit.attr('name')+'.y','1');}
    else fields.set(submit.attr('name'),submit.attr('value') || submit.text());
  }
  const action=new URL(form.attr('action') || trackingPortals.gazette,trackingPortals.gazette);
  if(action.origin!==new URL(trackingPortals.gazette).origin || !/\/forms\/CitizenApplicationStatus\.aspx$/i.test(action.pathname)) throw problem('portal_changed','The Gazette tracker address changed. Use the official tracker.',502);
  return {fields,action:action.href,needsPostback,serviceName,submitName:submit.attr('name')};
}
export function parseGazetteStatus(html,config) {
  const $=challenge(html);
  const candidates=[];
  $('table').each((_,table)=>{
    const rows=$(table).find('tr').filter((_,row)=>$(row).closest('table')[0]===table).toArray();
    for(let i=0;i<rows.length;i++) {
      const cells=$(rows[i]).children('td,th').toArray(),labels=cells.map(cell=>plain($(cell).text()));
      const column=labels.findIndex(label=>/^(?:application\s+)?status\s*:?$|^स्थिती\s*:?$/i.test(label));
      if(column<0) continue;
      if(labels.length===2 && column===0 && labels[1]) candidates.push(labels[1]);
      else if(rows[i+1]) {
        const result=$(rows[i+1]).children('td').toArray().map(cell=>plain($(cell).text()));
        if(result[column] && result.length===labels.length) {
          for(const [pattern,expected] of [[/registration|reg(?:istration)?\s*(?:no|number)/i,config.registrationNumber],[/applicant\s*(?:id|number)/i,config.applicantId]]) {
            const identity=labels.findIndex(label=>pattern.test(label));
            if(identity>=0 && result[identity]!==expected) throw problem('identity_mismatch','The Gazette response did not match this application. No status was saved.',502);
          }
          candidates.push(result[column]);
        }
      }
    }
  });
  $('[id]').filter((_,el)=>/lbl(?:application)?status$/i.test($(el).attr('id')) && !$(el).is('input,select')).each((_,el)=>{const text=plain($(el).text());if(text && !/^(?:check\s+)?(?:application\s+)?status\s*:?$/i.test(text))candidates.push(text);});
  const statuses=[...new Set(candidates)];
  if(statuses.length===1 && !/^no (?:record|data|application).*found|^invalid (?:applicant|registration)/i.test(statuses[0])) return boundedStatus(statuses[0]);
  if(/no (?:record|data|application).*found|invalid (?:applicant|registration)/i.test($('body').text())) throw problem('not_found','No matching Gazette application was returned. Verify the receipt details.',502);
  throw problem('portal_changed','The Gazette portal did not return one recognizable status. The last confirmed status is unchanged.',502);
}
export function parseAapleStatus(html,config) {
  const page=load(html),form=page('form#TheForm').first();
  if(!form.length) {challenge(html);throw problem('portal_changed','The Aaple Sarkar tracking result was not recognized.',502);}
  // The surrounding portal includes a separate login CAPTCHA. Inspect only the
  // application-result form, so that unrelated login controls are not submitted.
  const $=challenge(form.toString()),values=new Map();
  $('tr').each((_,row)=>{
    const cells=$(row).children('td,th');
    if(cells.length===2)values.set(plain(cells.eq(0).text()).replace(/[:*]/g,'').trim().toLowerCase(),plain(cells.eq(1).text()));
  });
  $('label,dt').each((_,el)=>{
    const label=plain($(el).text()).replace(/[:*]/g,'').trim().toLowerCase();
    const value=$(el).next('span,strong,dd');
    if(value.length)values.set(label,plain(value.text()));
  });
  const reference=values.get('application id') || values.get('application number') || values.get('application no.');
  const status=values.get('application status') || values.get('status');
  if(!reference || !status) {
    if(/not found|no (?:record|data|application)|invalid application/i.test($.text()))throw problem('not_found','No matching application was returned. Verify the Aaple Sarkar receipt details.',502);
    throw problem('portal_changed','Aaple Sarkar did not return an identifiable application status. The last confirmed status is unchanged.',502);
  }
  if(reference.toUpperCase()!==config.applicationId.toUpperCase())throw problem('identity_mismatch','The official response did not match this application ID. No status was saved.',502);
  return boundedStatus(status);
}
export async function fetchGovernmentStatus(config,{fetchImpl=fetch,timeoutMs=18000}={}) {
  if(config.provider==='manual')throw problem('manual_required','Open the official tracker and record the status after checking it.',502);
  const signal=AbortSignal.timeout(timeoutMs);
  try {
    if(config.provider==='aaplesarkar') {
      const service=governmentService(config.serviceSlug),option=service.portalServices?.find(option=>option.id===config.portalServiceId && option.department===config.department);
      if(!option)throw problem('portal_changed','The saved portal service is not supported. Review the tracking details.',502);
      const url=new URL('/en/TrackApplicationStatus/DisplyaTrackApplicationStatus',trackingPortals.aaplesarkar);
      url.search=new URLSearchParams({applicationId:config.applicationId,deptName:option.department,serviceId:option.id}).toString();
      const {text}=await requestText(url.href,{headers:{accept:'text/html'}},fetchImpl,signal);
      return parseAapleStatus(text,config);
    }
    if(config.provider==='passport') {
      const [year,month,day]=config.dateOfBirth.split('-');
      const {text}=await requestText(passportEndpoint,{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({requestResponseMap:{fileNo:config.fileNumber,applDob:`${day}/${month}/${year}`,optStatus:'Application_Status'}})},fetchImpl,signal);
      if(text.trim().startsWith('<')) {challenge(text);throw problem('portal_changed','Passport Seva returned a web page instead of a status.',502);}
      let data;try {data=JSON.parse(text);} catch {throw problem('portal_changed','Passport Seva returned an unreadable response.',502);}
      return parsePassportStatus(data,config.fileNumber);
    }
    let cookies=new Map();
    const visit=async(url,options={})=>{
      const result=await requestText(url,{...options,headers:{accept:'text/html',...(options.method==='POST'?{'content-type':'application/x-www-form-urlencoded'}:{}),...(cookies.size?{cookie:[...cookies].map(([key,value])=>`${key}=${value}`).join('; ')}:{})}},fetchImpl,signal);
      for(const cookie of result.response.headers.getSetCookie?.() || []) {const pair=cookie.split(';')[0],index=pair.indexOf('=');if(index>0)cookies.set(pair.slice(0,index),pair.slice(index+1));}
      return result.text;
    };
    let html=await visit(trackingPortals.gazette),form=gazetteForm(html,config);
    if(form.needsPostback) {
      const fields=new URLSearchParams(form.fields);fields.delete(form.submitName);fields.delete(form.submitName+'.x');fields.delete(form.submitName+'.y');fields.set('__EVENTTARGET',form.serviceName);fields.set('__EVENTARGUMENT','');
      html=await visit(form.action,{method:'POST',body:fields.toString()});form=gazetteForm(html,config);
    }
    html=await visit(form.action,{method:'POST',body:form.fields.toString()});
    return parseGazetteStatus(html,config);
  } catch(error) {
    if(error.code && error.status) throw error;
    throw problem('unavailable','The official portal could not be reached. The last confirmed status is unchanged.',502);
  }
}

export function createGovernmentTracking({db,requireUser,canSee,staffCanReadCase,body,send,caseDetailData,isSynthetic=()=>false,lookup=fetchGovernmentStatus,clock=()=>new Date()}) {
  const get=caseId=>db.one('SELECT * FROM cases WHERE id=$id'+(db.cloud?' FOR UPDATE':''),{$id:caseId});
  const detailsOf=c=>JSON.parse(c.details_json || '{}');
  const stamp=()=>clock().toISOString();
  const write=async(c,details)=>db.run('UPDATE cases SET details_json=$details,updated_at=$at WHERE id=$id',{$details:JSON.stringify(details),$at:stamp(),$id:c.id});
  const allowed=(user,c)=>user.role==='admin' || user.role==='backoffice' && c.backoffice_user_id===user.id;
  function eligibility(c,service,tracking) {
    if(service.mode==='manual' || tracking?.provider==='manual')return {code:'manual_required',label:'Manual check',message:service.note};
    if(!tracking)return {code:'missing_details',label:'Add tracking details',message:'Open this case and save the receipt details first.'};
    if(!tracking.enabled)return {code:'paused',label:'Paused',message:'Automatic checking is paused for this application.'};
    if(tracking.lastError?.code==='manual_required')return {code:'manual_required',label:'Manual check',message:tracking.lastError.message};
    if(tracking.lease?.until>stamp())return {code:'busy',label:'Check running',message:'A check is already running for this case.'};
    if(tracking.lastAttemptAt && clock()-new Date(tracking.lastAttemptAt)<60000)return {code:'rate_limit',label:'Recently checked',message:'Wait one minute before checking again.'};
    return {code:'ready',label:'Ready to check',message:'The common check will refresh this application.'};
  }
  async function overview(user,ids=null) {
    if(!['admin','backoffice'].includes(user.role))throw problem('forbidden','Only back office or admin can check application progress.',403);
    const params={...(user.role==='backoffice'?{$user:user.id}:{}),...(ids?Object.fromEntries(ids.map((id,index)=>['$case'+index,id])):{})};
    const selected=ids?` AND c.id IN (${ids.map((_,index)=>'$case'+index).join(',')})`:'';
    const rows=await db.all(`SELECT c.*,s.slug tracking_service_slug FROM cases c JOIN services s ON s.id=c.service_id WHERE c.status NOT IN ('Deleted','Cancelled','Closed','Delivered')${user.role==='backoffice'?' AND c.backoffice_user_id=$user':''}${selected} ORDER BY c.ref`,params);
    const cases=[];
    for(const c of rows) {
      if(isSynthetic(c) || !canSee(user,c) || !await staffCanReadCase(user,c))continue;
      const capability=governmentService(c.tracking_service_slug),tracking=detailsOf(c)[GOVERNMENT_TRACKING_KEY];
      cases.push({id:c.id,ref:c.ref,service:capability.name,serviceSlug:capability.slug,internalStatus:c.status,capability,tracking:publicTracking(tracking?{...tracking,history:[]}:null),eligibility:eligibility(c,capability,tracking),portalUrl:tracking?trackingPortal(tracking):capability.portalUrl});
    }
    return {cases,services:governmentServiceCatalog};
  }
  async function checkAll(user,input) {
    if(!['admin','backoffice'].includes(user.role))throw problem('forbidden','Only back office or admin can check application progress.',403);
    if(!input || !Array.isArray(input.caseIds) || !input.caseIds.length || input.caseIds.length>8 || input.caseIds.some(value=>typeof value!=='string' || !value || value.length>160))throw problem('invalid','Choose between one and eight cases for each check batch.');
    const ids=[...new Set(input.caseIds)],available=await overview(user,ids),byId=new Map(available.cases.map(c=>[c.id,c]));
    if(ids.some(id=>!byId.has(id)))throw problem('forbidden','One or more cases are unavailable to this account. Refresh the progress list.',403);
    const results=[];
    for(let i=0;i<ids.length;i+=4)results.push(...await Promise.all(ids.slice(i,i+4).map(async caseId=>{
      const item=byId.get(caseId);
      if(item.eligibility.code!=='ready')return {id:caseId,skipped:true,...item.eligibility};
      try {
        const result=await check(caseId,user);
        if(result.skipped)return {id:caseId,skipped:true,code:'changed',label:'Refresh needed',message:'The case or tracking details changed while checking.'};
        return {id:caseId,...result,code:result.ok?(result.changed?'updated':'current'):result.tracking.lastError.code,label:result.ok?(result.changed?'Status updated':'Up to date'):'Check needs attention',message:result.ok?'Confirmed status saved in Success Online.':result.tracking.lastError.message};
      }catch(error){return {id:caseId,skipped:true,code:error.code || 'unavailable',label:'Not checked',message:error.status && error.status<500?error.message:'The check could not be completed. Review this case.'};}
    })));
    return {results};
  }
  async function recordManual(caseId,user,input) {
    if(!input || input.confirmed!==true || typeof input.status!=='string' || !input.status.trim() || input.status.length>2000)throw problem('invalid','Enter the status and confirm you checked it on the official portal.');
    return db.transaction(async()=>{
      const c=await get(caseId);
      if(!c || !canSee(user,c) || !allowed(user,c))throw problem('forbidden','Only the assigned back-office employee or admin can record progress.',403);
      if(closed.has(c.status) || isSynthetic(c))throw problem('closed','Progress cannot be recorded for this case.',409);
      const details=detailsOf(c),tracking=details[GOVERNMENT_TRACKING_KEY];
      if(!tracking)throw problem('missing','Save the tracking reference before recording a status.',409);
      if(input.revision!==tracking.revision)throw problem('conflict','Tracking details changed. Refresh this case before recording progress.',409);
      const status=boundedStatus(input.status),changed=tracking.status!==status;
      tracking.status=status;tracking.statusSource='staff';tracking.lastManualCheckAt=stamp();tracking.lastVerifiedAt=stamp();
      // Invalidate a lookup that started before this staff confirmation.
      tracking.revision=randomUUID();tracking.lease=null;
      tracking.history=[...(tracking.history || []),{status,at:stamp(),source:'staff',actor:user.name || user.role}].slice(-50);
      await write(c,details);
      await db.run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:'aud_'+randomUUID(),$actor:user.id,$action:'government_tracking.manual_status',$type:'case',$entity:c.id,$reason:'Staff recorded an official-portal status after manual verification.',$at:stamp()});
      if(changed)for(const recipient of [...new Set([c.sales_user_id,c.backoffice_user_id].filter(Boolean))])await db.run('INSERT INTO notifications VALUES ($id,$user,$title,$body,NULL,$at)',{$id:'notice_'+randomUUID(),$user:recipient,$title:'Government application progress recorded',$body:JSON.stringify({caseId:c.id,ref:c.ref,status:c.status,actor:user.name || user.role,governmentStatus:status,source:'staff'}),$at:stamp()});
      return get(caseId);
    });
  }
  async function save(caseId,user,input) {
    return db.transaction(async()=>{
      const c=await get(caseId);
      if(!c || !canSee(user,c)) throw problem('forbidden','Not allowed.',403);
      if(!allowed(user,c)) throw problem('forbidden','Only the assigned back-office employee or admin can manage government tracking.',403);
      if(isSynthetic(c)) throw problem('synthetic','Government portal checks are unavailable for synthetic test cases.',409);
      if(closed.has(c.status)) throw problem('closed','Tracking cannot be changed for a closed or cancelled case.',409);
      const service=await db.one('SELECT slug FROM services WHERE id=$id',{$id:c.service_id});
      const config=validateTracking(service?.slug,input),details=detailsOf(c),previous=details[GOVERNMENT_TRACKING_KEY];
      if((input.revision || null)!==(previous?.revision || null)) throw problem('conflict','Tracking was changed by another staff member. Refresh this case.',409);
      const same=previous && Object.entries(config).filter(([key])=>key!=='enabled').every(([key,value])=>previous[key]===value);
      details[GOVERNMENT_TRACKING_KEY]={...(same?previous:{}),...config,revision:randomUUID(),updatedBy:user.id,nextCheckAt:stamp(),lease:null,history:same?previous.history || []:[],lastError:null};
      await write(c,details);
      await db.run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:'aud_'+randomUUID(),$actor:user.id,$action:'government_tracking.save',$type:'case',$entity:c.id,$reason:config.enabled?'Enabled government status checks':'Paused government status checks',$at:stamp()});
      return get(caseId);
    });
  }
  async function check(caseId,user=null) {
    const claim=await db.transaction(async()=>{
      const c=await get(caseId);
      if(!c || closed.has(c.status) || isSynthetic(c)) return null;
      if(user && (!canSee(user,c) || !allowed(user,c))) throw problem('forbidden','Only the assigned back-office employee or admin can check government tracking.',403);
      const details=detailsOf(c),tracking=details[GOVERNMENT_TRACKING_KEY];
      if(!tracking) throw problem('missing','Save the government tracking details first.',409);
      if(tracking.provider==='manual')throw problem('manual_required','Open the official tracker and record the checked status for this service.',409);
      if(!user && (!tracking.enabled || tracking.lastError?.code==='manual_required' || tracking.nextCheckAt>stamp())) return null;
      if(tracking.lease?.until>stamp()) throw problem('busy','A government status check is already running.',409);
      if(user && tracking.lastAttemptAt && clock()-new Date(tracking.lastAttemptAt)<60000) throw problem('rate_limit','Wait one minute before checking this application again.',429);
      const lease={id:randomUUID(),until:new Date(clock().getTime()+60000).toISOString()};
      tracking.lease=lease;tracking.lastAttemptAt=stamp();
      await write(c,details);
      return {tracking:{...tracking},lease};
    });
    if(!claim) return {skipped:true};
    let status,error;
    try {status=boundedStatus(await lookup(claim.tracking));} catch(failure) {error={code:['manual_required','not_found','portal_changed','identity_mismatch','unavailable'].includes(failure.code)?failure.code:'unavailable',message:['manual_required','not_found','portal_changed','identity_mismatch','unavailable'].includes(failure.code)?failure.message:'The official portal could not be reached. The last confirmed status is unchanged.'};}
    return db.transaction(async()=>{
      const c=await get(caseId);
      if(!c)return {skipped:true};
      const details=detailsOf(c),tracking=details[GOVERNMENT_TRACKING_KEY];
      if(closed.has(c.status) || tracking?.revision!==claim.tracking.revision || tracking?.lease?.id!==claim.lease.id) return {skipped:true};
      tracking.lease=null;tracking.lastError=error || null;
      tracking.nextCheckAt=new Date(clock().getTime()+(error?2:12)*3600000).toISOString();
      const changed=!error && tracking.status!==status;
      if(!error) {
        tracking.lastCheckedAt=stamp();tracking.lastVerifiedAt=stamp();tracking.statusSource='official';
        if(tracking.status!==status) {
          tracking.status=status;tracking.history=[...(tracking.history || []),{status,at:stamp(),source:'official'}].slice(-50);
          const recipients=[...new Set([c.sales_user_id,c.backoffice_user_id].filter(Boolean))];
          for(const recipient of recipients) await db.run('INSERT INTO notifications VALUES ($id,$user,$title,$body,NULL,$at)',{$id:'notice_'+randomUUID(),$user:recipient,$title:'Government application status updated',$body:JSON.stringify({caseId:c.id,ref:c.ref,status:c.status,actor:'Official portal',governmentStatus:status}),$at:stamp()});
        }
      }
      await write(c,details);
      return {ok:!error,changed,tracking:publicTracking(tracking)};
    });
  }
  async function runDue() {
    const json=path=>db.cloud ? `(details_json::jsonb #>> '{${GOVERNMENT_TRACKING_KEY},${path.replaceAll('.',',')}}')` : `json_extract(details_json,'$.${GOVERNMENT_TRACKING_KEY}.${path}')`;
    const rows=await db.all(`SELECT id FROM cases WHERE status NOT IN ('Deleted','Cancelled','Closed','Delivered') AND ${json('enabled')}=${db.cloud?"'true'":'1'} AND (${json('nextCheckAt')} IS NULL OR ${json('nextCheckAt')}<=$at) AND COALESCE(${json('lastError.code')},'')!='manual_required' ORDER BY ${json('nextCheckAt')} ASC LIMIT 8`,{$at:stamp()});
    const results=[];
    for(let i=0;i<rows.length;i+=4) results.push(...await Promise.all(rows.slice(i,i+4).map(async row=>{try{return await check(row.id);}catch{return {skipped:true};}})));
    return {checked:results.filter(result=>!result.skipped).length,updated:results.filter(result=>result.ok).length,failed:results.filter(result=>result.ok===false).length};
  }
  async function handle(req,res,url) {
    if(['/api/government-tracking','/api/government-tracking/check-all'].includes(url.pathname)) {
      const isCheck=url.pathname.endsWith('/check-all');
      if(req.method!==(isCheck?'POST':'GET')){send(res,405,{error:'Method not allowed'});return true;}
      const user=await requireUser(req,res);if(!user)return true;
      send(res,200,isCheck?await checkAll(user,await body(req)):await overview(user));return true;
    }
    if(url.pathname==='/api/cron/government-status') {
      if(req.method!=='GET') {send(res,405,{error:'Method not allowed'});return true;}
      const expected=process.env.CRON_SECRET,provided=Buffer.from(String(req.headers.authorization || '')),expectedBytes=Buffer.from(`Bearer ${expected}`);
      if(!expected || provided.length!==expectedBytes.length || !timingSafeEqual(provided,expectedBytes)) {send(res,401,{error:'Not authorized'});return true;}
      send(res,200,await runDue());return true;
    }
    const match=url.pathname.match(/^\/api\/cases\/([^/]+)\/government-tracking(?:\/(check|record))?$/);
    if(!match) return false;
    if(req.method!=='POST') {send(res,405,{error:'Method not allowed'});return true;}
    const user=await requireUser(req,res);if(!user)return true;
    const c=await db.one('SELECT * FROM cases WHERE id=$id OR ref=$id',{$id:match[1]});
    if(!c || c.status==='Deleted') {send(res,404,{error:'Case not found'});return true;}
    if(!canSee(user,c) || !await staffCanReadCase(user,c)) {send(res,403,{error:'Not allowed'});return true;}
    if(match[2]==='record')await recordManual(c.id,user,await body(req));
    else if(match[2]) {
      const result=await check(c.id,user);
      if(result.skipped)throw problem('conflict','No lookup was saved because this case or its tracking details changed. Refresh and review the case.',409);
    } else await save(c.id,user,await body(req));
    send(res,200,await caseDetailData(await db.one('SELECT * FROM cases WHERE id=$id',{$id:c.id}),user));return true;
  }
  return {handle,save,check,runDue,overview,checkAll,recordManual};
}
