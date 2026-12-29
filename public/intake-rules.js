// Shared by the browser and server so checklist, field and fee rules agree.
globalThis.IntakeRules = (() => {
  const available = 'Is Talathi Report available?';
  const willing = 'Will you bring a signed Talathi Report?';
  const addressProof = 'Do you have proof confirming the entered address?';
  function matches(when, details = {}, includeUnknown = false) {
    if (!when) return true;
    if (when.all) return when.all.every(rule => matches(rule, details, includeUnknown));
    if (when.any) return when.any.some(rule => matches(rule, details, includeUnknown));
    if (when.incomeAbove !== undefined) {
      return Object.entries(details).some(([label, value]) =>
        (details['Years of Certificate Required'] === '3 years' ? /^\d{4}-\d{4} income required/.test(label) : label.startsWith('Income amount required on certificate')) && Number(value) > when.incomeAbove);
    }
    let value = details[when.field];
    if ((value === undefined || String(value).trim() === '') && when.defaultValue !== undefined) value = when.defaultValue;
    return value === undefined || String(value).trim() === '' ? includeUnknown : String(value) === String(when.equals);
  }
  function surcharge() { return 0; }
  const withoutTalathiReport=details=>details[available]==='No' && (details._intakeProIncome===true || (details['Ration card area']==='City' && details[willing]==='No'));
  function withSurcharge(amounts,details={}) {
    if(!withoutTalathiReport(details) || amounts.noReportPrice==null) return {...amounts,surcharge:0};
    const total=amounts.noReportPrice;
    return {...amounts,total,serviceCharge:total-amounts.officialFee-amounts.tax,surcharge:total-amounts.total};
  }
  function applyComputed(fields, details) {
    for (const field of fields) {
      if (!field.computedSum) continue;
      const values = field.computedSum.map(label => String(details[label] ?? '').trim());
      details[field.label] = values.every(value => value !== '' && Number.isFinite(Number(value))) ? String(values.reduce((sum, value) => sum + Number(value), 0)) : '';
    }
  }
  function missingAnswerGroups(fields, details) {
    const groups = [...new Set(fields.map(field => field.answerGroup).filter(Boolean))];
    return groups.filter(group => !fields.some(field => field.answerGroup === group && String(details[field.label] ?? '').trim()));
  }
  function isMarathiName(value) {
    return /^[\u0900-\u0963\u0971-\u097F\s\u200C\u200D]+$/u.test(value) && /\p{L}/u.test(value);
  }
  const names = {
    'income-certificate':'उत्पन्नाचा दाखला', 'domicile-certificate':'डोमेसाइल दाखला',
    'non-creamy-layer':'नॉन क्रिमिलियर दाखला', 'caste-certificate':'जातीचा दाखला',
    'caste-validity':'जात पडताळणी दाखला', 'ews-certificate':'EWS दाखला',
    'police-clearance':'पोलीस चारित्र्य पडताळणी दाखला', gazette:'गॅजेट (राज्यपत्र)',
    passport:'पासपोर्ट', 'shop-act':'शॉप ॲक्ट रजिस्ट्रेशन', 'udyam-aadhaar':'उद्यम आधार रजिस्ट्रेशन',
    'food-license':'फूड लायसन', 'ration-card':'रेशन कार्ड', 'voting-card':'मतदान कार्ड',
    pan:'पॅन कार्ड', 'pf-assistance':'PF वर्किंग (प्रॉव्हिडंट फंड)'
  };
  const rank=slug=>slug?.startsWith('custom-')?Object.keys(names).length:Object.keys(names).indexOf(slug);
  const birth='Is beneficiary birth place in Maharashtra?';
  const evidence='Do you have any evidence of the new name?';
  const age='Applicant age';
  const bands=['Under 18','18 to 60','Above 60'];
  function optionRank(slug,name){
    const order=slug==='passport'?bands:slug==='caste-validity'?['Job','Education','Election']:['Without affidavit charges','With affidavit charges'];
    return slug==='food-license'?parseInt(name,10):order.indexOf(name);
  }
  const split=slug=>['passport','domicile-certificate'].includes(slug);
  function availableVariant(slug,name,pro) {
    if(slug?.startsWith('custom-'))return name===(pro?'Pro':'Regular');
    return !split(slug) || (pro ? (slug==='passport'?bands.includes(name):['With affidavit charges','Without affidavit charges'].includes(name)) : name==='Application');
  }
  function form(slug,name,fields,documents,pro) {
    if(!pro)return {fields,documents};
    const keep={
      'income-certificate':[available], 'domicile-certificate':[birth],
      'non-creamy-layer':['Caste category'], 'caste-certificate':['Caste category'],
      gazette:[evidence], 'caste-validity':[], 'ews-certificate':[], 'food-license':[],
      passport:[], 'police-clearance':[], 'shop-act':[], 'udyam-aadhaar':[]
    }[slug];
    if(!keep)return {fields,documents};
    fields=fields.filter(f=>keep.includes(f.label)).map(f=>({...f,required:true,when:undefined,
      displayLabel:f.label===available?available:f.label===evidence?'New Name Proof Available':f.displayLabel}));
    if(slug==='passport')fields=[{label:age,type:'select',required:true,options:bands}];
    const derived={'food-license':'Licence duration','caste-validity':'Caste Validity Certificate required for'}[slug];
    documents=documents.map(d=>{
      if(slug==='income-certificate' && d.label==='Talathi Report')return {...d,when:{field:available,equals:'Yes'}};
      if(slug==='caste-validity' && d.templateUrl)return {...d,templateTitle:'Caste Validity Information Form',formInstructions:'Download this form, fill it in and upload it with the documents below.'};
      if(slug==='police-clearance' && d.templateUrl)return {...d,required:true,templateTitle:'PCC application / declaration',note:'Upload the completed PCC application / भरलेला पोलीस अर्ज अपलोड करा.',formInstructions:'Download and complete the application. / अर्ज डाउनलोड करून भरा.'};
      if(d.when && !keep.includes(d.when.field))return {...d,when:undefined,required:false,note:[d.note,'Include if applicable / लागू असल्यास जोडा'].filter(Boolean).join(' ')};
      return d;
    });
    const title={'food-license':'Food Licence Information',passport:'Passport Information','police-clearance':'PCC Information','shop-act':'Shop Act Information','udyam-aadhaar':'Udyam Aadhaar Information'}[slug];
    if(title)documents.unshift({label:'Completed '+title,templateTitle:title,templateUrl:'/downloads/'+slug+'-information.pdf',required:true,
      formInstructions:slug==='police-clearance'?'Complete both forms and upload them with the supporting documents below.':'Download this form, fill it in and upload it with the documents below.'});
    return {fields,documents,derived:derived && {[derived]:name}};
  }
  return { names,rank,optionRank,birth,evidence,age,bands,split,availableVariant,form, matches, surcharge, withSurcharge, withoutTalathiReport, available, willing, addressProof, applyComputed, missingAnswerGroups, isMarathiName };
})();
