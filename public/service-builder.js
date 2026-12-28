const types={text:'Short answer',textarea:'Long answer',digits:'Numbers only',tel:'Contact number',email:'Email address',select:'Dropdown',date:'Date'};
const stages=['Service','Questions','Documents','Price'];
const money=value=>Number(value).toLocaleString('en-IN',{style:'currency',currency:'INR'});
const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const action=(key,label,extra='')=>'<button type="button" data-action="'+key+'" '+extra+'>'+label+'</button>';
const copy=(key,text,checked)=>'<label class="sb-check"><input type="checkbox" data-key="'+key+'" '+(checked?'checked':'')+'>'+text+'</label>';

export function openBuilder(save){
  if(document.querySelector('.service-builder'))return;
  const modal=document.createElement('dialog');
  modal.className='service-builder';
  modal.setAttribute('aria-labelledby','builder-title');
  document.body.append(modal);
  const state={name:'',Regular:[],Pro:[],documents:[],sameQuestions:true,samePrice:true,regularPrice:'',proPrice:''};
  let step=0,busy=false;
  const group=key=>state[key];
  function row(key,item,i){
    const isDoc=key==='documents';
    const label=isDoc?'Document':'Question';
    return `<fieldset data-list="${key}" data-index="${i}">
      <div class="sb-row"><strong>${label} ${i+1}</strong>${action('remove','Remove','aria-label="Remove '+label.toLowerCase()+' '+(i+1)+'"')}</div>
      <div class="${isDoc?'':'sb-columns'}">
        <label>${label} name<input data-prop="label" required maxlength="120" value="${escape(item.label)}" placeholder="${isDoc?'e.g. Address proof':'e.g. Which district?'}"></label>
        ${isDoc?'':`<label>Answer type<select data-prop="type">${Object.entries(types).map(([v,t])=>`<option value="${v}" ${v===item.type?'selected':''}>${t}</option>`).join('')}</select></label>`}
      </div>
      ${item.type==='select'?`<label>Dropdown options <small>One per line, at least two</small><textarea required rows="3" data-prop="choices" placeholder="Pune&#10;Mumbai">${escape(item.choices)}</textarea></label>`:''}
      <label class="sb-check"><input type="checkbox" data-prop="required" ${item.required?'checked':''}>Required</label>
    </fieldset>`;
  }
  function list(key,title,description){
    const doc=key==='documents';
    return `<section class="sb-group"><h3>${title}</h3><p>${description}</p>
      ${group(key).map((item,i)=>row(key,item,i)).join('')}
      ${action('add',doc?'+ Add document':'+ Add question','data-target="'+key+'"')}</section>`;
  }
  function screen(){
    if(step===0)return `<h3>What service are you offering?</h3>
      <label>Service name<input required maxlength="120" data-key="name" value="${escape(state.name)}" placeholder="e.g. Police Bharti"></label>
      <section class="sb-example"><strong>Applicant details</strong><p>Every application starts with these two fields. You don't need to add them again.</p>
      <div class="sb-columns"><label>Full name<input disabled placeholder="Applicant's name"></label>
      <label>Contact number<input disabled placeholder="10-digit number"></label></div></section>`;
    if(step===1)return list('Regular','Regular questions','For regular staff and independent applicants. Add only what you need.')+
      `<section class="sb-group"><h3>Pro questions</h3>${copy('sameQuestions','Use the Regular questions',state.sameQuestions)}</section>`+
      (state.sameQuestions?'':list('Pro','Custom Pro questions','Edit the copied questions or remove any you do not need.'));
    if(step===2)return list('documents','Which documents do you need?','Regular applicants upload each document separately. Pro staff can upload all documents together or scan pages. Leave this list empty if no documents are needed.');
    const summary=(key,title,items)=>`<div class="sb-summary"><div class="sb-row"><strong>${title}</strong>${action('edit','Edit','data-step="'+key+'"')}</div>
      ${items.length?items.map(item=>`<p><span>${escape(item.label)}${item.type==='select'?'<br><small>'+escape(item.choices.split('\n').filter(Boolean).join(', '))+'</small>':''}</span> <small>${item.type?types[item.type]+' · ':''}${item.required?'Required':'Optional'}</small></p>`).join(''):'<p>None</p>'}</div>`;
    const price=(key,label)=>`<label>${label} price (₹)<input required data-key="${key}" type="number" min="0.01" max="1000000" step="0.01" inputmode="decimal" placeholder="0.00" value="${escape(state[key])}"></label>`;
    return `<h3>${escape(state.name)}</h3><p>Set the amount payable for one application. No payment is taken when you create a service.</p>
      ${price('regularPrice','Regular')}${copy('samePrice','Use the same price for Pro',state.samePrice)}
      ${state.samePrice?'':price('proPrice','Pro')}
      <div class="sb-example"><strong>Review before publishing</strong>
      <p data-total></p>
      <div class="sb-row"><span>Full name and contact number</span>${action('edit','Edit service','data-step="0"')}</div>
      ${summary(1,state.sameQuestions?'Regular and Pro questions':'Regular questions',state.Regular)}
      ${state.sameQuestions?'':summary(1,'Pro questions',state.Pro)}
      ${summary(2,'Documents',state.documents)}</div>`;
  }
  function total(){
    const out=modal.querySelector('[data-total]');
    if(out)out.textContent=['Regular','Pro'].map(key=>{
      const value=key==='Regular'||state.samePrice?state.regularPrice:state.proPrice;
      return key+' '+(value?money(value):'—');
    }).join('   ·   ');
  }
  function draw(focus,scroll=0){
    modal.innerHTML=`<form><header><div class="sb-row"><h2 id="builder-title">Create a Service</h2>${action('cancel','Cancel')}</div>
      <ol>${stages.map((s,i)=>`<li ${i===step?'aria-current="step"':''} class="${i<=step?'reached':''}">${i+1}. ${s}</li>`).join('')}</ol></header>
      <div class="sb-body">${screen()}</div>
      <footer><div role="alert"></div><div class="sb-row">${step?action('back','Back'):'<span></span>'}
      <button type="submit">${step===3?'Create a Service':'Continue'}</button></div></footer></form>`;
    total();
    modal.querySelector('.sb-body').scrollTop=scroll;
    const target=focus?modal.querySelector(focus):modal.querySelector('h2');
    if(target){target.tabIndex=focus?0:-1;target.focus({preventScroll:true});if(focus)target.scrollIntoView({block:'nearest'});}
  }
  function report(message,input){
    modal.querySelector('[role=alert]').textContent=message;
    input?.focus();
  }
  function validate(){
    for(const key of step===1?(state.sameQuestions?['Regular']:['Regular','Pro']):step===2?['documents']:[]){
      const seen=new Set(key==='documents'?[]:['full name','mobile number','contact number']);
      for(const [i,item] of state[key].entries()){
        const input=modal.querySelector(`[data-list="${key}"][data-index="${i}"] input`);
        const name=item.label.trim().toLowerCase();
        if(!name||seen.has(name))return report('Enter a unique name for each item.',input);
        seen.add(name);
        if(item.type==='select'){
          const options=item.choices.split('\n').map(v=>v.trim().toLowerCase()).filter(Boolean);
          if(options.length<2||options.length>60||new Set(options).size!==options.length)
            return report('Enter 2 to 60 different options, one per line.',input.closest('fieldset').querySelector('textarea'));
        }
      }
    }
    if(!state.name.trim())return report('Enter the service name.',modal.querySelector('[data-key=name]'));
    return true;
  }
  modal.oninput=event=>{
    const input=event.target,{key,prop}=input.dataset;
    const value=input.type==='checkbox'?input.checked:input.value;
    if(key)state[key]=value;
    if(prop){
      const {list,index}=input.closest('fieldset').dataset;
      group(list)[index][prop]=value;
    }
    modal.querySelector('[role=alert]').textContent='';
    total();
  };
  modal.onchange=event=>{
    const {key,prop}=event.target.dataset;
    if(key==='sameQuestions'&&!state.sameQuestions&&!state.Pro.length)state.Pro=structuredClone(state.Regular);
    if(prop==='type'||key==='sameQuestions'||key==='samePrice'){
      const field=event.target.closest('fieldset')?.dataset;
      draw(field?`[data-list="${field.list}"][data-index="${field.index}"] select`:'[data-key="'+key+'"]',modal.querySelector('.sb-body').scrollTop);
    }
  };
  modal.onclick=e=>{
    const b=e.target.closest('button[data-action]');
    if(!b||busy)return;
    const {action,target}=b.dataset;
    if(action==='cancel')return modal.close();
    if(action==='back'||action==='edit'){step=action==='back'?step-1:Number(b.dataset.step);return draw();}
    if(action==='add'){
      const items=group(target),doc=target==='documents';
      if(items.length>=(doc?80:60))return report('Maximum number of items reached.');
      items.push({label:'',required:true,...(doc?{}:{type:'text',choices:''})});
      return draw(`[data-list="${target}"][data-index="${items.length-1}"] input`);
    }
    if(action==='remove'){
      const {list,index}=b.closest('fieldset').dataset;
      group(list).splice(Number(index),1);
      draw(null,modal.querySelector('.sb-body').scrollTop);
    }
  };
  modal.onsubmit=async e=>{
    e.preventDefault();
    if(busy||!validate())return;
    if(step<3){step++;return draw();}
    const questions=items=>items.map(({label,type,required,choices})=>({label,type,required,options:type==='select'?choices.split('\n').map(v=>v.trim()).filter(Boolean):undefined}));
    busy=true;modal.inert=true;
    try{
      await save({name:state.name.trim(),documents:state.documents,
        Regular:{price:Math.round(state.regularPrice*100),questions:questions(state.Regular)},
        Pro:{price:Math.round((state.samePrice?state.regularPrice:state.proPrice)*100),questions:questions(state.sameQuestions?state.Regular:state.Pro)}});
      modal.close();
    }catch(error){report(error.message);}
    finally{busy=false;modal.inert=false;}
  };
  modal.oncancel=e=>{if(busy)e.preventDefault();};
  modal.onclose=()=>modal.remove();
  draw();modal.showModal();
}
export {types,escape,action};
