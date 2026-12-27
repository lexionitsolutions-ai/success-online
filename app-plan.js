
import {randomBytes,randomInt,randomUUID,createHmac} from 'node:crypto';
import {cashAccount} from './cash-payments.js';
import {isPublicCustomer} from './public-customers.js';
import {operationsRows} from './operations-schema.js';

const stamp=()=>new Date().toISOString();
const validAmount=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000;
const clean=(s,max=150)=>typeof s==='string'&&s.trim().length<=max?s.trim():'';
const phone=s=>/^[6-9]\d{9}$/.test(s);
const fail=(status,message)=>{throw Object.assign(Error(message),{status})};

export function planRoutes({db,body,send,sessionFrom,hashPassword,verifyPassword,secret,origin,upsertSheetRow,upsertSheetRows}){
  const {one,all,run}=db;
  const lock=async key=>{if(db.cloud)await one('SELECT pg_advisory_xact_lock(hashtext($key))',{$key:key})};
  const read=async key=>JSON.parse((await one('SELECT payload FROM app_records WHERE id=$key',{$key:key}))?.payload || 'null');
  const put=(key,data)=>run('INSERT INTO app_records(id,payload) VALUES ($key,$data) ON CONFLICT(id) DO UPDATE SET payload=$data',{$key:key,$data:JSON.stringify(data)});
  const digest=value=>createHmac('sha256',secret).update(value).digest('hex');
  const profile=id=>read('profile:'+id);
  async function auth(req,res,action){
    const current=await sessionFrom(req);
    if(current&&!isPublicCustomer(current))return send(res,409,{error:'Sign out of staff first.'});
    const input=await body(req),mobile=clean(input.mobile,10),quick=action==='register'&&input.code===undefined&&input.password===undefined;
    const password=quick?randomBytes(12).toString('base64url'):input.password;
    if(!phone(mobile))return send(res,400,{error:'Enter a valid mobile number.'});
    const key='auth:'+digest(mobile);
    await lock(key);
    const state=await read(key)||{};
    const account=await one('SELECT * FROM customer_accounts WHERE mobile=$mobile',{$mobile:mobile});
    const owner=current&&await profile(current.id);
    if(owner&&action==='register')return send(res,409,{error:'Sign out before registering another account.'});
    if(action==='challenge'){
      if(state.sent>Date.now()-60000)return send(res,429,{error:'Wait a minute before requesting another code.'});
      const endpoint=process.env.CUSTOMER_SMS_URL;
      if(!endpoint||!(endpoint.startsWith('https://')||process.env.NODE_ENV==='test'&&endpoint.startsWith('http://127.0.0.1:')))return send(res,503,{error:'Mobile verification is not configured. Try later or continue as a guest.'});
      const code=String(randomInt(100000,1000000));
      const result=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.CUSTOMER_SMS_TOKEN},body:JSON.stringify({mobile,code}),signal:AbortSignal.timeout(8000),redirect:'error'}).catch(()=>null);
      if(!result?.ok)return send(res,503,{error:'Could not send code. Please retry.'});
      await put(key,{...state,sent:Date.now(),attempts:0,otp:digest(mobile+'|'+code)});
      return send(res,200,{ok:true});
    }
    const login=action==='login',edit=action==='profile',reset=action==='reset';
    if(quick&&account)return send(res,409,{error:'This mobile number is already registered. Log in instead.'});
    if(edit&&!owner)return send(res,403,{error:'Sign in to edit your profile.'});
    if(!edit || owner.mobile!==mobile){
      if(typeof password!=='string'||password.length>128||(!login&&password.length<10))return send(res,400,{error:'Enter your password (10–128 characters for a new password).'});
      if(state.blocked>Date.now())return send(res,429,{error:'Too many attempts. Retry after 15 minutes.'});
      if(login||edit){
        const u=await one("SELECT * FROM users WHERE id=$id AND active=1 AND role='customer'",{$id:edit?current.id:account?.user_id||''});
        if(!u||!verifyPassword(password,u.password_hash)){
          state.failed=(state.failed||0)+1;
          if(state.failed>=6){state.blocked=Date.now()+900000;state.failed=0;}
          await put(key,state);
          return send(res,401,{error:'Check your mobile number and password.'});
        }
      }
      if(!login&&!quick){
        if(!state.otp||state.sent<Date.now()-300000||state.attempts>=5||digest(mobile+'|'+clean(input.code,6))!==state.otp){
          state.attempts=(state.attempts||0)+1;await put(key,state);
          return send(res,400,{error:'Code invalid or expired. Retry or request a new code.'});
        }
        if(reset?!account:!!account)return send(res,409,{error:reset?'Register first.':'Mobile already registered. Log in instead.'});
      }
    }
    const id=edit?current.id:account?.user_id||(!owner&&current?.id)||'guest_'+randomUUID();
    await lock('profile:'+id);
    if(!login&&!reset){
      const name=clean(input.name),address=clean(input.address,500),occupation=clean(input.occupation),other=clean(input.other);
      if(!name||/\p{N}/u.test(name)||!/[\p{L}]/u.test(name)||occupation&&!['Education','Job','Business','Other'].includes(occupation)||occupation==='Other'&&!other)return send(res,400,{error:'Check your name, address and occupation.'});
      if(edit){
        await run('UPDATE customer_accounts SET mobile=$mobile WHERE user_id=$id',{$mobile:mobile,$id:id});
      }else{
        if(await profile(id))return send(res,409,{error:'Already registered.'});
        if(current)await run('UPDATE users SET password_hash=$hash WHERE id=$id',{$hash:hashPassword(password),$id:id});
        else await run("INSERT INTO users VALUES ($id,$username,'Customer','customer',$hash,1,$at)",{$id:id,$username:'customer_'+randomUUID(),$hash:hashPassword(password),$at:stamp()});
        await run('INSERT INTO customer_accounts(mobile,user_id) VALUES ($mobile,$id)',{$mobile:mobile,$id:id});
      }
      await put('profile:'+id,{name,mobile,mobileVerified:edit&&owner.mobile===mobile?owner.mobileVerified!==false:!quick,address,occupation,other:occupation==='Other'?other:'',contact:input.contact===true,updated:stamp()});
    }
    if(reset)await run('UPDATE users SET password_hash=$hash WHERE id=$id',{$hash:hashPassword(password),$id:id});
    if(!edit||owner.mobile!==mobile)await put(key,{sent:state.sent});
    const versionKey='STAFF_SESSION_'+id;
    if(!login && (!edit||owner.mobile!==mobile))await run('INSERT INTO integration_settings(name,value) VALUES ($key,$v) ON CONFLICT(name) DO UPDATE SET value=$v',{$key:versionKey,$v:randomUUID()});
    const version=await one('SELECT value FROM integration_settings WHERE name=$key',{$key:versionKey});
    const payload=id+'|'+(Date.now()+2592000000)+'|'+version.value;
    const token=Buffer.from(payload+'|'+digest(payload)).toString('base64url');
    send(res,200,quick?{ok:true,loginPassword:password}:{ok:true},{'set-cookie':'so_session='+token+'; HttpOnly; SameSite=Lax; Max-Age=2592000; Path=/'+(origin.startsWith('https:')?'; Secure':'')});
  }

  async function register(req,res,user){
    if(!cashAccount(user))return send(res,403,{error:'Main Branch only.'});
    if(req.method==='GET'){
      const rows=await all("SELECT payload FROM app_records WHERE id LIKE 'visit:%'");
      return send(res,200,{visits:rows.map(r=>JSON.parse(r.payload)).sort((a,b)=>b.updated.localeCompare(a.updated))});
    }
    if(req.method!=='POST')return send(res,405,{error:'Unsupported request.'});
    const b=await body(req);
    if(!/^[a-f0-9-]{36}$/.test(b.requestId))fail(400,'Collection identifier required.');
    const id=b.id||'VIS-'+b.requestId;
    if(!/^VIS-[a-f0-9-]{36}$/.test(id))fail(400,'Invalid visit.');
    const key='visit:'+id;
    await lock(key);
    const old=await read(key);
    if(old?.history.some(h=>h.key===b.requestId))return send(res,200,{visit:old});
    if(b.id&&!old)fail(404,'Visit not found.');
    if(b.retry){
      if(!old)fail(404,'Visit not found.');
      return send(res,200,{visit:old});
    }
    if((old?.version||0)!==b.version)fail(409,'Visit changed. Reopen the current record.');
    const items=Array.isArray(b.items)?b.items.map(x=>({work:clean(x.work),amount:x.amount})):[];
    if(!items.length||items.length>40||items.some(x=>!x.work||!validAmount(x.amount)||!x.amount))fail(400,'Enter work and a valid price for every item.');
    const total=items.reduce((n,i)=>n+i.amount,0),paid=(old?.paid||0)+b.collect;
    if(!validAmount(total)||!validAmount(b.collect)||paid>total||!['Cash','Other QR','UPI'].includes(b.mode))fail(400,'Invalid total or payment.');
    const name=clean(b.name),mobile=clean(b.mobile),worker=clean(b.worker);
    if(!name||!phone(mobile)||!/^\d{4}-\d\d-\d\d$/.test(b.date)||!Number.isFinite(Date.parse(b.date))||!worker||!['Pending','Received','Ready'].includes(b.documents)||!['Open','Ready for pickup','Delivered'].includes(b.status))fail(400,'Complete all visit fields.');
    if(b.status==='Delivered'&&paid<total)fail(409,'Collect the balance before delivery.');
    const linked=clean(b.linked);
    if(linked&&!await one("SELECT id FROM cases WHERE ref=$ref AND sales_user_id=$user AND status!='Deleted'",{$ref:linked,$user:user.id}))fail(400,'Choose an existing branch reference.');
    const updated=stamp(),entry={key:b.requestId,actor:user.id,operator:user.name,updated,amount:b.collect,mode:b.mode,total,worker,status:b.status,items,name,mobile,linked,documents:b.documents,date:b.date};
    const visit={id,name,mobile,date:b.date,worker,items,total,paid,linked,status:b.status,documents:b.documents,updated,version:b.version+1,history:[...(old?.history||[]),entry],sync:'pending'};
    await put(key,visit);
    return send(res,200,{visit});
  }
  async function mirror(id){
    if(process.env.SHEETS_MODE!=='live')return;
    await db.transaction(async()=>{
      await lock('visit-mirror');
      await lock('visit:'+id);
      const v=await read('visit:'+id);
      if(!v||v.sync!=='pending')return;
      const rows=operationsRows({ref:id,created_at:v.date,updated_at:v.updated,customer:v,service:{name:v.items.map(i=>i.work).join(', ')},sales:{name:v.history[0].operator},document_state:v.documents,backoffice:{name:v.worker},amounts:{total:v.total},status:v.status},
        v.history.filter(h=>h.amount).map(h=>({id:h.key,gateway:'counter',gateway_order_id:h.key,status:'PAID',payment_method:h.mode,amount:h.amount,created_at:h.updated,verified_at:h.updated})));
      await upsertSheetRow('All Workings',id,rows.working);
      await upsertSheetRows('Cash Flow',rows.cash,'H:H');
      await put('visit:'+id,{...v,sync:'done'});
    });
  }
  return {auth,profile,register,mirror};
}
