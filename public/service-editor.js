import {types,escape,action} from './service-builder.js';

export function editServiceDialog(model,persist,deleting=false){
  const dialog=document.createElement('dialog');
  dialog.className='service-builder service-editor';
  dialog.setAttribute('aria-labelledby','edit-service-title');
  document.body.append(dialog);
  const sections=['Details','Questions','Pricing'];
  let section=0,version='Regular',expanded=-1,variant,busy=false;
  const variants=()=>model.variants.filter(v=>v.forms[version]);
  const questions=()=>variant.forms[version];
  const error=msg=>dialog.querySelector('[role=alert]').textContent=msg;
  const btn=(key,text,i)=>action(key,text,'data-i="'+i+'"');
  function selectVersion(value){
    version=value;
    variant=variants()[0];
    expanded=-1;
  }
  selectVersion(model.variants.some(v=>v.forms.Regular)?'Regular':'Pro');
  function question(q,i){
    const labels={...types,number:'Numeric amount',password:'Protected answer'};
    const controls=expanded!==i?
      `<div class="sb-row"><div><strong>${i+1}. ${escape(q.label)}</strong>
      <p>${escape(labels[q.type]||q.type)} · ${q.required?'Required':'Optional'}${q.conditional?' · Conditional':''}</p></div>
      ${btn('expand','Edit',i)}</div>`:
      `<label>Question ${i+1}<input value="${escape(q.label)}" maxlength="200" data-prop="label" required></label>
      <label>Answer type<select data-prop="type" ${q.special?'disabled':''}>
      ${Object.entries(labels).filter(([type])=>type in types||type===q.type).map(([type,name])=>`<option value="${type}" ${q.type===type?'selected':''}>${name}</option>`).join('')}</select></label>
      ${q.type==='select'?`<label>Dropdown options <small>One per line</small><textarea rows="4" data-prop="choices" required>${escape(q.choices)}</textarea></label>`:''}
      <label class="sb-check"><input type="checkbox" data-prop="required" ${q.required?'checked':''}>Required</label>`;
    return `<fieldset data-index="${i}">${controls}
      <div class="sb-row">${btn('remove','Delete question',i)}${expanded===i?btn('collapse','Done',i):''}</div>
    </fieldset>`;
  }
  function sectionBody(){
    if(deleting)return `<h3>${escape(model.name)}</h3><p>Remove this service from new applications and pricing lists? Existing cases, documents and payments will be kept.</p>`;
    if(section===0)return `<label>Service name<input data-prop="name" maxlength="120" required value="${escape(model.name)}"></label>
      <label>Description<textarea rows="4" maxlength="1500" data-prop="description">${escape(model.description)}</textarea></label>
      <section class="sb-example"><strong>Applicant details</strong><p>Full name and contact number are included automatically.</p>
      <p>To add or remove documents, use Edit checklist on the service card.</p></section>`;
    if(section===2)return `<h3>Default prices</h3><p>These apply to new applications. Individual salesperson rates and Main Branch overrides still take priority.</p>
      ${model.variants.map((v,i)=>`<label>${escape(v.name)} (₹)
      <input data-price="${i}" type="number" inputmode="decimal" value="${v.price===null?'':(v.price/100).toFixed(2)}" min="0" max="1000000" step=".01" required>
      ${v.quote?'<small>Currently quoted by back office. Enter a positive amount to switch to fixed pricing.</small>':''}</label>`).join('')}`;
    return `<div class="sb-columns"><label>Version<select data-mode>${['Regular','Pro'].filter(m=>model.variants.some(v=>v.forms[m])).map(m=>`<option ${version===m?'selected':''}>${m}</option>`).join('')}</select></label>
      ${variants().length>1?`<label>Request type<select data-variant>${variants().map(v=>`<option value="${escape(v.id)}" ${variant===v?'selected':''}>${escape(v.name)}</option>`).join('')}</select></label>`:''}</div>
      <p>Changes apply to this version and request type. Removing a question can affect the fields or documents that depend on it.</p>
      ${action('add','+ Add question')}
      ${questions().map(question).join('')||'<p>No additional questions.</p>'}`;
  }
  function draw(focus,position=0){
    dialog.innerHTML=`<form><header><div class="sb-row"><h2 id="edit-service-title">${deleting?'Delete service?':'Edit service'}</h2>${action('cancel','Cancel')}</div>
      ${deleting?'':`<nav class="editor-tabs">${sections.map((name,i)=>action('tab',name,'data-i="'+i+'" aria-pressed="'+(section===i)+'"')).join('')}</nav>`}</header>
      <div class="sb-body">${sectionBody()}</div>
      <footer><div role="alert"></div><div class="sb-row"><small>${deleting?'':'Changes apply to new applications.'}</small><button type="submit" class="${deleting?'delete-service':''}">${deleting?'Delete service':'Save changes'}</button></div></footer></form>`;
    dialog.querySelector('.sb-body').scrollTop=position;
    if(focus){
      const target=dialog.querySelector(focus);
      target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest'});
    }
  }
  function validate(){
    if(deleting)return true;
    if(!dialog.querySelector('form').reportValidity())return false;
    if(section===1&&expanded>=0){
      const q=questions()[expanded];
      if(!q.label.trim())return error('Enter a question.');
      if(q.type==='select'&&!q.choices.trim())return error('Add dropdown options.');
    }
    return true;
  }
  dialog.oninput=e=>{
    const el=e.target,{prop,price}=el.dataset;
    if(price!==undefined)model.variants[price].price=el.value===''?null:Math.round(Number(el.value)*100);
    if(prop)(section===1?questions()[expanded]:model)[prop]=el.type==='checkbox'?el.checked:el.value;
    error('');
  };
  dialog.onchange=e=>{
    const el=e.target;
    if(el.hasAttribute('data-mode')){selectVersion(el.value);draw();}
    if(el.hasAttribute('data-variant')){variant=variants().find(v=>v.id===el.value);expanded=-1;draw();}
    if(el.dataset.prop==='type')draw('[data-prop=type]',dialog.querySelector('.sb-body').scrollTop);
  };
  dialog.onclick=e=>{
    const button=e.target.closest('[data-action]');
    if(!button||busy)return;
    const key=button.dataset.action,i=Number(button.dataset.i);
    if(key==='cancel')return dialog.close();
    if(key!=='remove'&&!validate())return;
    const at=dialog.querySelector('.sb-body').scrollTop;
    if(key==='tab'){section=i;expanded=-1;return draw();}
    if(key==='add'){
      expanded=questions().length;
      questions().push({label:'',type:'text',required:true,choices:''});
    }
    if(key==='expand')expanded=i;
    if(key==='collapse')expanded=-1;
    if(key==='remove'){questions().splice(i,1);expanded=-1;}
    draw(expanded>=0?'[data-prop=label]':null,at);
  };
  dialog.onsubmit=async e=>{
    e.preventDefault();if(busy||!validate())return;
    busy=true;dialog.inert=true;
    try{await persist(deleting?{revision:model.revision}:model);dialog.close();}
    catch(err){error(err.message);}
    finally{dialog.inert=false;busy=false;}
  };
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  dialog.onclose=()=>dialog.remove();
  draw();dialog.showModal();
}
