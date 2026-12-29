import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {serviceCatalog} from '../service-catalog.js';

function client() {
  const context = vm.createContext({
    document: { querySelector: selector => selector === '#consent' ? { checked: true } : null,addEventListener() {} },
    window: {}, crypto, URL, URLSearchParams, console, setTimeout, clearTimeout
  });
  vm.runInContext(readFileSync('public/intake-rules.js', 'utf8'), context);
  vm.runInContext(readFileSync('public/app.js', 'utf8').replace(/boot\(\);\s*$/, ''), context);
  vm.runInContext(`
    const messages = [];
    toast = message => messages.push(message);
    rerenderWizard = () => {};
    load = async () => {};
    openCase = async () => {};
  `, context);
  return { context, run: source => vm.runInContext(source, context) };
}

test('customer receipt omits dashboard controls and WhatsApp uses the saved recipient',()=>{
  const {run}=client();
  run("me={id:'guest_one',role:'sales',publicCustomer:true};view='cases'");
  const html=run("customerMilestones({id:'c1',ref:'SO-2026-000001',customer:{name:'Asha',mobile:'9876543210'},service:{name:'PAN'},amounts:{total:100},downloadCode:'aabbccddeeff112233445566'},[])");
  assert.match(html,/Submitted/);assert.doesNotMatch(html,/Download certificate/);assert.doesNotMatch(html,/Private download code|private download code|aabb-ccdd|Using another device/);
  assert.doesNotMatch(html,/Active Requests|Pending Documents|Pending Payment|Case Pricing|Completed Requests|Notifications|Staff login|Employees|Business Reports/);
  run("draft={step:3,details:{},customer:{name:'Test',mobile:'9876543210'},docs:{}};const publicService={name:'PAN',slug:'pan'},publicVariant={amounts:{serviceCharge:100,officialFee:0,tax:0,total:100}}");
  const review=run('wizardBody(publicService,publicVariant)');
  assert.match(review,/>Pay<\/button>/);assert.doesNotMatch(review,/Save & create another|Save & pay later|Create & pay/);
  const correction=run("customerMilestones({id:'c1',ref:'SO',customer:{name:'Asha',mobile:'9876543210'},service:{name:'PAN'},status:'Correction Required',payment_state:'paid',amounts:{total:100}},[])");
  assert.match(correction,/Action required/);
  const awaiting=run("customerMilestones({id:'c1',ref:'SO',customer:{name:'Asha',mobile:'9876543210'},service:{name:'PAN'},payment_state:'AWAITING_VERIFICATION',amounts:{total:100}},[])");
  assert.match(awaiting,/Under verification/);assert.doesNotMatch(awaiting,/onclick="pay\(/);
  run("const publicItem={publicCustomerContact:{number:'919123456789'},customer:{name:'Asha & Patil'},service:{name:'PAN'},ref:'SO-2026-000001'}");
  const url=new URL(run('whatsAppChatUrl(publicItem)'));
  assert.equal(url.origin,'https://wa.me');assert.equal(url.pathname,'/919123456789');
  assert.match(url.searchParams.get('text'),/Asha & Patil/);
  assert.match(url.searchParams.get('text'),/SO-2026-000001/);
  assert.doesNotMatch(url.href,/api\/documents|supabase/);
  run("publicItem.publicCustomerContact.number='https://example.com'");
  assert.throws(()=>run('whatsAppChatUrl(publicItem)'),/valid WhatsApp/);
});

test('government tracking controls are restricted to assigned staff and render official text safely',()=>{
  const {run}=client();
  run(`me={id:'office',role:'backoffice'};const tracked={id:'p1',status:'Under Government Review',service:{slug:'passport'},backoffice:{id:'office'},governmentTracking:{enabled:true,status:'<script>unsafe</script>',lastError:{code:'unavailable',message:'<img src=x>'},history:[{status:'Pending',at:'2026-11-30T00:00:00Z'}]}};`);
  let html=run('governmentTrackingPanel(tracked)');
  assert.match(html,/name="fileNumber"/);assert.match(html,/Check now/);assert.match(html,/Awaiting activation/);
  assert.ok(html.includes('&lt;script&gt;'));assert.ok(!html.includes('<script>unsafe'));
  assert.ok(html.includes('&lt;img src=x&gt;'));
  run("me={id:'sales',role:'sales'}");html=run('governmentTrackingPanel(tracked)');
  assert.doesNotMatch(html,/name="fileNumber"|Check now|Save tracking/);assert.match(html,/Pending/);
  run("me={id:'another',role:'backoffice'}");assert.doesNotMatch(run('governmentTrackingPanel(tracked)'),/Save tracking details/);
  run("me={id:'admin',role:'admin'};tracked.service.slug='gazette'");
  html=run('governmentTrackingPanel(tracked)');assert.match(html,/name="applicantId"/);assert.match(html,/name="registrationNumber"/);
  run("tracked.status='Closed'");assert.doesNotMatch(run('governmentTrackingPanel(tracked)'),/Save tracking details/);
  assert.equal(run("governmentTrackingPanel({service:{slug:'pan'}})"),'');
});

test('admin and back office have a common progress button and concise service tracker headers',()=>{
  const {run}=client();
  for(const role of ['admin','backoffice']) {
    run(`me={id:'employee',role:'${role}',name:'Employee',username:'employee'};cases=[];`);
    assert.match(run('shell("")'),/track-all-progress-button/);
  }
  run("me={id:'sales',role:'sales',name:'Sales',username:'sales'}");
  assert.doesNotMatch(run('shell("")'),/track-all-progress-button/);
  const html=run("governmentTrackingPanel({id:'c',service:{slug:'caste-validity'},status:'Assigned',governmentTrackingCapability:{name:'Caste Validity Certificate',mode:'manual',provider:'manual',portalUrl:'https://cvc.barti.in/',note:'Remove this long paragraph'}})");
  assert.match(html,/Automatic tracking: Not available/);assert.match(html,/https:\/\/cvc.barti.in\//);
  assert.doesNotMatch(html,/Remove this long paragraph|tracking\. Internal case/);
  const support=run("governmentProgressBody({cases:[],services:[{name:'Caste Validity',mode:'manual',portalUrl:'https://cvc.barti.in/',note:'Remove this long paragraph'}]})");
  assert.doesNotMatch(support,/Remove this long paragraph/);assert.match(support,/Official tracker/);
});

test('every service shows the business-supplied average timeline and its qualifiers',()=>{
  const {context,run}=client();
  context.timelineServices=serviceCatalog;
  const expected={'caste-validity':'30–45 days','ews-certificate':'30–45 days','food-license':'Around 45 days','pf-assistance':'5–10 days','income-certificate':'10–15 days','domicile-certificate':'10–15 days','non-creamy-layer':'30–45 days',passport:'22–30 days','voting-card':'2–3 months',pan:'22–30 days','ration-card':'2–3 months','caste-certificate':'30–45 days',gazette:'15–20 days','police-clearance':'15–20 days','shop-act':'4–5 days','udyam-aadhaar':'4–5 days'};
  assert.equal(serviceCatalog.length,Object.keys(expected).length);
  for(const service of serviceCatalog) {
    context.timelineService=service;
    assert.equal(run('serviceTimelines[timelineService.slug].time'),expected[service.slug]);
    const html=run('serviceTimeline(timelineService)');
    assert.match(html,/class="service-timeline"/);
    assert.match(html,/Average processing time/);
    assert.ok(html.includes(expected[service.slug]));
  }
  assert.match(run("serviceTimeline({slug:'passport',name:'Passport'})"),/After the appointment/);
  assert.match(run("serviceTimeline({slug:'food-license',name:'Food License'})"),/Depending on the business/);
  assert.match(run("serviceTimeline({slug:'police-clearance',name:'Police Clearance'})"),/Depending on the police station/);
  run("intakeLanguage='mr'");
  assert.equal(run("intakeTranslate('30–45 days',intakeTranslationMap())"),'३०–४५ दिवस');
  assert.equal(run("serviceTimeline({slug:'unknown'})"),'');
});

test('SMS payment evidence remains provisional and all dynamic reference text is escaped',()=>{
  const {run}=client();
  const pending=run("smsPaymentAlert({smsEvidence:null})");
  assert.match(pending,/Waiting for payment alert/);
  const match=run("smsPaymentAlert({smsEvidence:{status:'matched',rrn:'<unsafe>',transactionAt:'2026-11-17T10:00:00Z'}})");
  assert.match(match,/Payment alert received/);assert.match(match,/Admin verification is still required/);
  assert.match(match,/&lt;unsafe&gt;/);
  assert.match(run("smsPaymentAlert({smsEvidence:{status:'amount_mismatch',rrn:'123456789012',transactionAt:'2026-11-17T10:00:00Z'}})"),/Payment alert needs review/);
});

test('Income Certificate pricing displays both configured Talathi report amounts',()=>{
  const {run}=client();
  run("pricingSalesId='sales';pricingData={prices:[{variant_id:'income',service_slug:'income-certificate',service_name:'Income Certificate',price:20000}],overrides:[{sales_user_id:'sales',variant_id:'income',price:21500}],noReportPrices:{sales:37550}}");
  const card=run('renderPricingCard(pricingData.prices[0])');
  assert.match(card,/Talathi Report Available.*215.00/);
  assert.match(card,/Talathi Report Not Available.*375.50/);
});

test('grouped pricing keeps a separate price for each selected variant',()=>{
  const {run}=client();
  run(`me={id:'admin',role:'admin'};pricingSalesId='sales';pricingData={salespeople:[{id:'sales',name:'Sales',username:'sales',active:true}],overrides:[{sales_user_id:'sales',variant_id:'food-2',price:25000}],prices:[...[1,2,3,4,5].map(n=>({variant_id:'food-'+n,service_name:'Food License',variant_name:n===1?'1 year':n+' years',price:n*10000})),...['Job','Education','Election'].map(name=>({variant_id:name,service_name:'Caste Validity Certificate',variant_name:name,price:90000}))]}`);
  let html=run('renderPricing()');
  assert.equal((html.match(/class="analytics-panel pricing-card"/g)||[]).length,2);
  for(const option of ['1 year','2 years','3 years','4 years','5 years','Job','Education','Election']) assert.ok(html.includes('>'+option+'</option>'));
  run("pricingVariants.set('Food License','food-2')");
  html=run('renderPricing()');
  assert.match(html,/saveSalespersonPrice\(event,'food-2'\)/);
  assert.match(html,/value="250.00"/);
  run("pricingVariants.set('Food License','food-3')");
  assert.match(run('renderPricing()'),/value="300.00"/);
});

test('case chat aligns by author, escapes messages and allows sales replies',()=>{
  const {run}=client();
  run(`me={id:'sales',role:'sales'};const chatCase={id:'case',status:'Awaiting Quoted Payment',quote:{submittedAt:'2026-11-16',reason:'Reviewed',reviewedBy:'office',reviewedAt:'2026-11-16'}};const chatNotes=[{actor_id:'office',actor:'Office',note:'Please confirm',created_at:'2026-11-16',next_action:'{"type":"backoffice_remark"}'},{actor_id:'sales',actor:'Sales',note:'<script>Confirmed</script>',created_at:'2026-11-17',next_action:'{"type":"case_message"}'}]`);
  const html=run('backofficeRemarks(chatCase,chatNotes)');
  assert.match(html,/chat-incoming/);assert.match(html,/chat-outgoing/);
  assert.match(html,/&lt;script&gt;Confirmed&lt;\/script&gt;/);
  assert.match(html,/Send message/);
  run("me={id:'office',role:'backoffice'}");
  assert.match(run('backofficeRemarks(chatCase,chatNotes)'),/chat-outgoing"><strong data-language-preserve>Office/);
});

test('quote submission clears price and remarks only after the request succeeds',async()=>{
  const {run}=client();
  run(`
    const quoteForm={elements:{amount:{value:'100'},reason:{value:'Reviewed documents'}},reset(){this.elements.amount.value='';this.elements.reason.value='';}};
    const quoteEvent={preventDefault(){},target:quoteForm};
    let rejectQuote=false,sentQuote;
    setDrawerBusy=message=>{drawerBusy=!!message;};
    api=async(path,options)=>{sentQuote=options.body;if(rejectQuote)throw Error('Could not send quote');return {};};
    renderSavedCase=()=>{};refreshCaseUpdates=async()=>{};
  `);
  await run("sendCaseQuote(quoteEvent,'case')");
  assert.equal(run('sentQuote.amount'),10000);
  assert.equal(run('sentQuote.reason'),'Reviewed documents');
  assert.equal(run('quoteForm.elements.amount.value'),'');
  assert.equal(run('quoteForm.elements.reason.value'),'');
  run("quoteForm.elements.amount.value='200';quoteForm.elements.reason.value='Retry this quote';rejectQuote=true;");
  await run("sendCaseQuote(quoteEvent,'case')");
  assert.equal(run('quoteForm.elements.amount.value'),'200');
  assert.equal(run('quoteForm.elements.reason.value'),'Retry this quote');
});

test('case messages clear after sending and preserve the text on failure',async()=>{
  const {run}=client();
  run(`
    me={id:'office',role:'backoffice'};selectedCase={case:{id:'case'},notes:[]};
    const chatInput={value:'Please confirm',readOnly:false},chatButton={disabled:false},chatResult={textContent:''};
    const chatForm={elements:{remark:chatInput},querySelector:selector=>selector==='button'?chatButton:chatResult};
    const chatEvent={preventDefault(){},target:chatForm};
    let rejectMessage=false;
    api=async()=>{if(rejectMessage)throw Error('Could not send message');return {note:{id:'sent',note:chatInput.value}};};
    updateChatMessages=()=>{};
  `);
  await run("saveBackofficeRemark(chatEvent,'case')");
  assert.equal(run('chatInput.value'),'');
  assert.equal(run('selectedCase.notes.length'),1);
  run("chatInput.value='Keep this message';rejectMessage=true;");
  await run("saveBackofficeRemark(chatEvent,'case')");
  assert.equal(run('chatInput.value'),'Keep this message');
  assert.equal(run('chatButton.disabled'),false);
});

test('staff language control translates labels while preserving stored option values',()=>{
  const {run}=client();
  for(const role of ['admin','backoffice','sales']) {
    run(`me={role:'${role}',name:'Test Staff',username:'staff'};intakeLanguage='mr'`);
    assert.match(run('shell("")'),/aria-label="Display language"/);
  }
  assert.equal(run("intakeTranslate('Application details',intakeTranslationMap())"),'अर्जाचा तपशील');
  assert.equal(run("intakeTranslate('Active Requests',intakeTranslationMap())"),'चालू अर्ज');
  assert.equal(run("intakeTranslate('Independent Customers',intakeTranslationMap())"),'स्वतंत्र ग्राहक');
  assert.equal(run("intakeTranslate('Send message',intakeTranslationMap())"),'संदेश पाठवा');
  run("intakeLanguage='en'");
  assert.equal(run("intakeTranslate('अर्जाचा तपशील',intakeTranslationMap())"),'Application details');
});

test('quote intake replaces checkout with review and shows exact quoted payment links',()=>{
  const {run}=client();
  run("me={role:'sales'};draft={step:3,customer:{name:'Test Client',mobile:'9876543210'},details:{},docs:{}};");
  const review=run("wizardBody({slug:'passport',name:'Passport'},{amounts:{serviceCharge:100,officialFee:0,tax:0,total:100}})");
  assert.match(review,/Submit to back office/);assert.doesNotMatch(review,/Create & pay|Save & pay later/);
  const pending=run("casePaymentCard({id:'test',status:'Awaiting Back Office Review',quote:{submittedAt:'2026-11-11'},document_state:'complete'})");
  assert.match(pending,/Back-office review/);assert.doesNotMatch(pending,/Open UPI checkout/);
  run("me={role:'backoffice'}");
  assert.match(run("quoteReviewPanel({id:'test',status:'Awaiting Back Office Review',quote:{submittedAt:'2026-11-11'},document_state:'complete'})"),/Send quote &amp; payment request|Send quote & payment request/);
});

test('admin integrations show Sheets reporting without Drive controls',()=>{
  const {run}=client();
  run("me={role:'admin'};cases=[];googleStatus={connected:true};sheetsStatus={configured:true};adminAnalytics={metrics:{},operations:{},trend:[],statusBreakdown:[],servicePerformance:[],staffPerformance:{sales:[],backoffice:[]},recentPayments:[]}");
  const markup=run('renderAdmin()');
  assert.match(markup,/Google Sheets/);
  assert.match(markup,/connectGoogleSheets/);
  assert.doesNotMatch(markup,/Google Drive|driveRootFolder|connectGoogleDrive/);
});

test('all services render Marathi document checklists and separate bilingual notes',()=>{
  const {context,run}=client();
  for (const service of serviceCatalog) {
    assert.ok(service.documents.every(doc=>doc.marathiLabel && /[\u0900-\u097f]/u.test(doc.marathiLabel)),service.name);
    context.guidanceService=service;
    context.guidanceVariant={documents:service.documents,instructions:service.instructions};
    const markup=run('serviceGuidance(guidanceService,guidanceVariant,{})');
    assert.match(markup,/<details class="intake-notices"/);
    assert.match(markup,/<strong>Important Notices<\/strong>/);
    assert.doesNotMatch(markup,/<details[^>]*\sopen(?:\s|>)/);
    assert.match(markup,/आवश्यक कागदपत्रे/);
    assert.match(markup,/income-checklist/);
    assert.match(markup,/महत्त्वाच्या सूचना \/ Important notes/);
    assert.doesNotMatch(markup,/Fees to confirm before payment/i);
    if(service.slug!=='income-certificate') assert.ok(service.instructions.includes(' / '),service.name);
  }
});

test('caste validity form is downloadable in guidance and upload views and is required to continue',()=>{
  const {context,run}=client();
  context.service=serviceCatalog.find(service=>service.slug==='caste-validity');
  context.form=context.service.documents.find(doc=>doc.templateUrl);
  assert.equal(readFileSync(`public${context.form.templateUrl}`).subarray(0,5).toString(),'%PDF-');
  run("draft={step:2,details:{},docs:{}};me={role:'sales'}");
  assert.match(run('serviceGuidance(service,service,{})').split('<details')[0],/href="\/downloads\/caste-validity-information-form.pdf" download/);
  const proDownload=run('serviceFormDownloads({...service,pro:true},{})');
  assert.match(proDownload,/<\/a><p data-language-preserve>.*Upload the filled form.*one PDF.*भरलेला फॉर्म.*एकाच PDF/);
  assert.doesNotMatch(run('serviceFormDownloads({...service,pro:false},{})'),/Upload the filled form/);
  for(const markup of [
    run('serviceGuidance(service,service,{})'),
    run('wizardDocumentUploads(service,service.documents)'),
    run("documentChecklist({id:'case-1',status:'Draft',variant:service,details:{}},[])")
  ]) {
    assert.match(markup,/href="\/downloads\/caste-validity-information-form.pdf" download/);
  }
  run("for(const doc of service.documents.filter(doc=>doc.required && doc!==form)) draft.docs[doc.label]={fileName:'proof.pdf'}");
  assert.match(run('wizardBody(service,service)'),/onclick="saveStep2\(\)" disabled/);
  run("draft.docs[form.label]={fileName:'completed-form.pdf'}");
  assert.doesNotMatch(run('wizardBody(service,service)'),/onclick="saveStep2\(\)" disabled/);
});

test('EWS preserves saved ancestor uploads, explains the area limit and allows omitting other documents',()=>{
  const {context,run}=client();
  context.location={origin:'https://example.test'};
  context.service=serviceCatalog.find(service=>service.slug==='ews-certificate');
  run("draft={step:2,details:{},docs:{}};me={role:'sales'}");
  const saved=run("documentChecklist({id:'case-1',ref:'SO-TEST',customer:{name:'Test Applicant',mobile:'9876543210'},status:'Draft',variant:service,details:{}},[{id:'doc-1',doc_type:'Relative School Leaving Certificate (pre-1967)',file_name:'ancestor-proof.pdf',version:1,download_url:'/proof.pdf'}])");
  assert.match(saved,/Grandfather \/ Great-grandfather School Leaving Certificate/);
  assert.match(saved,/ancestor-proof.pdf/);
  assert.doesNotMatch(saved,/aunt, or uncle/);
  assert.match(saved,/less than 1,000 square feet/);
  assert.match(saved,/ॲसेसमेंट उताऱ्यात दिलेले क्षेत्रफळ/);
  assert.match(saved,/Optional supporting document/);
  run("for(const doc of service.documents.filter(doc=>doc.required)) draft.docs[doc.label]={fileName:'proof.pdf'}");
  assert.equal(run("draft.docs['Other Document']"),undefined);
  assert.doesNotMatch(run('wizardBody(service,service)'),/onclick="saveStep2\(\)" disabled/);
});

test('ration ABC and police forms have download instructions and matching upload slots',()=>{
  const {context,run}=client();
  run("draft={step:2,details:{},docs:{}};me={role:'sales'}");
  for(const [slug,label,path,note] of [
    ['ration-card','Ration Shop A.B.C. Certificate','/downloads/ration-card-abc-dakhla.pdf',/signature and stamp from the ration retail store/],
    ['police-clearance','Office Letter / NOC','/downloads/police-clearance-form.pdf',/fill in the supplied police clearance form/]
  ]) {
    context.service=serviceCatalog.find(s=>s.slug===slug);
    const requirement=context.service.documents.find(doc=>doc.label===label);
    assert.equal(requirement.templateUrl,path);
    assert.match(requirement.note,note);
    assert.equal(readFileSync(`public${path}`).subarray(0,5).toString(),'%PDF-');
    assert.match(run('serviceGuidance(service,service,{})').split('<details')[0],new RegExp(path));
    assert.match(run('wizardDocumentUploads(service,service.documents)'),new RegExp(path));
    assert.match(run("documentChecklist({id:'test',status:'Draft',variant:service,details:{}},[])"),new RegExp(path));
    assert.equal(requirement.required,true);
  }
});

test('New case refreshes stale session forms and does not open old forms if refresh fails',async()=>{
  const {context,run}=client();
  context.latestServices=serviceCatalog.map(service=>({...service,id:service.slug,variants:[{...service,id:service.slug}]}));
  run("me={id:'sales-1'};services=[{id:'old-forms'}];let drawCount=0;drawWizard=()=>drawCount++;closeDrawer=()=>{};api=async path=>{if(path!=='/api/services') throw Error(path);return {services:latestServices,cloudUploads:true,testPricingMode:false};}");
  await run('startCase()');
  assert.equal(run('drawCount'),1);
  assert.equal(run("services.find(s=>s.slug==='police-clearance').variants[0].documents.find(d=>d.label==='Office Letter / NOC').templateUrl"),'/downloads/police-clearance-form.pdf');
  assert.equal(run('cloudUploads'),true);
  run("api=async()=>{throw Error('Offline')};draft.step=2");
  await run('startCase()');
  assert.equal(run('drawCount'),1,'Failed refresh never opens a stale intake form');
  assert.equal(run('draft.step'),2,'An existing draft is retained if refresh fails');
  assert.match(run('messages.at(-1)'),/latest service forms/);
});

test('overview has collapsed Recent Updates and a completed-case navigation card',()=>{
  const {context,run}=client();
  context.overviewRows=[
    {id:'old',ref:'OLDER-CASE',updated_at:'2026-10-20',status:'Assigned',payment_state:'paid'},
    {id:'new',ref:'NEWER-CASE',updated_at:'2026-10-24',status:'Awaiting Payment',payment_state:'unpaid'},
    {id:'done',ref:'COMPLETED-CASE',status:'Closed',payment_state:'paid',backoffice:{id:'office'}}
  ].map(row=>({...row,customer:{name:'Client',mobile:'9876543210'},service:{name:'Certificate'},variant:{name:'Application'},amounts:{total:20000}}));
  run("me={id:'admin',role:'admin'};cases=overviewRows;");
  const html=run('renderDashboard()');
  assert.match(html,/<strong>Recent Requests<\/strong>/);
  assert.doesNotMatch(html,/Needs attention/);
  assert.doesNotMatch(html,/<details id="recentUpdates"[^>]*\sopen(?:\s|>)/);
  assert.match(html,/aria-label="View completed requests"[\s\S]*?<strong>1<\/strong><span class="metric-label">Completed Requests<\/span>/);
  assert.ok(html.indexOf('NEWER-CASE')<html.indexOf('OLDER-CASE'),'Recent rows are ordered by update time');
  run("rememberRecentUpdates({isConnected:true,open:true})");
  assert.match(run('renderDashboard()'),/<details id="recentUpdates"[^>]*\sopen\s/);
  run("rememberRecentUpdates({isConnected:true,open:false})");
  assert.doesNotMatch(run('renderDashboard()'),/<details id="recentUpdates"[^>]*\sopen(?:\s|>)/);
});

test('payment report export is hidden and blocked only for sales',()=>{
  const {run}=client();
  run("paymentData={metrics:{},payments:[]};paymentSettings={receiverReady:true,prices:[]};me={role:'sales'};let downloads=0;downloadPaymentAsset=()=>downloads++;");
  assert.doesNotMatch(run('renderPayments()'),/Export report|payment-export-button/);
  run('exportPayments()');
  assert.equal(run('downloads'),0);
  for(const role of ['admin','backoffice']) {
    run(`me.role='${role}'`);
    assert.match(run('renderPayments()'),/Export report/);
  }
});

test('announcements are below Recent Updates, escaped, and admin controls are role limited',()=>{
  const {run}=client();
  run(`me={role:'sales'};cases=[];announcements=[{id:'ann1',title:'<script>alert(1)</script>',body:'First line\\n<script>bad()</script>',author:'Admin',created_at:'2026-10-24T09:00:00Z',image_url:'/api/announcements/ann1/image'}];`);
  const html=run('renderDashboard()');
  assert.ok(html.indexOf('id="recentUpdates"')<html.indexOf('id="announcementsTitle"'));
  assert.doesNotMatch(html,/<script>|announcement-composer|Remove announcement:/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/\/api\/announcements\/ann1\/image/);
  run("me.role='backoffice'");
  assert.doesNotMatch(run('renderAnnouncements()'),/announcement-composer|Remove announcement:/);
  run("me.role='admin'");
  assert.match(run('renderAnnouncements()'),/Post announcement/);
  assert.match(run('renderAnnouncements()'),/Remove announcement:/);
});

test('background announcement updates preserve an open admin composer',async()=>{
  const {context,run}=client();
  const feed={innerHTML:''};
  context.document.querySelector=selector=>selector==='.announcement-composer[open]'?{}:selector==='#announcementFeed'?feed:selector.includes('.announcement-composer[open]')?{}:null;
  run("me={id:'admin',role:'admin'};view='dashboard';cases=[];let redraws=0;render=()=>redraws++;updateCaseIndicators=()=>{};api=async path=>path==='/api/cases'?{cases:[]}:path==='/api/announcements'?{announcements:[{id:'new',title:'New update',body:'Team update'}]}:{notifications:[]};");
  await run('refreshCaseUpdates()');
  assert.equal(run('redraws'),0);
  assert.match(feed.innerHTML,/New update/);
});

test('domicile always requires address proof and never offers the removed affidavit path',()=>{
  const {context,run}=client();
  context.service=serviceCatalog.find(service=>service.slug==='domicile-certificate');
  context.variant={...context.service,amounts:{serviceCharge:20000,total:20000}};
  assert.ok(!context.service.fields.some(field=>field.label==='Do you have proof confirming the entered address?'));
  assert.equal(context.service.documents.find(doc=>doc.label==='Family Member Address Proof (15+ years old)').required,true);
  run("draft={step:3,details:{'Do you have proof confirming the entered address?':'No'},customer:{name:'Test Applicant'},docs:{}}");
  assert.doesNotMatch(run('serviceGuidance(service,variant,draft.details)'),/affidavit-notice/);
  assert.doesNotMatch(run('wizardBody(service,variant)'),/affidavit fee/);
});

test('Non-Creamy Layer cannot continue without the three-year income certificate',()=>{
  const {context,run}=client();
  context.service=serviceCatalog.find(service=>service.slug==='non-creamy-layer');
  run("draft={step:2,details:{'Applicant under 18?':'No'},docs:{}}");
  run("for(const doc of applicableDocuments(service.documents,draft.details).filter(doc=>doc.label!=='3 Years Income Certificate')) draft.docs[doc.label]={fileName:'proof.pdf'}");
  assert.match(run('wizardBody(service,service)'),/onclick="saveStep2\(\)" disabled/);
  run("draft.docs['3 Years Income Certificate']={fileName:'three-year-income.pdf'}");
  assert.doesNotMatch(run('wizardBody(service,service)'),/onclick="saveStep2\(\)" disabled/);
});

test('customer intake omits email and removes numbers from typed or pasted names', () => {
  const { context, run } = client();
  assert.doesNotMatch(run('wizardBody()'), /email/i);
  context.nameInput = { value: "Asha123 Patil\u0967\u0968" };
  run('removeNameNumbers(nameInput)');
  assert.equal(context.nameInput.value, 'Asha Patil');
  const fields = { '#name': { value: 'Asha Patil' }, '#mobile': { value: '9876543210' }, '#address': { value: 'Pune' } };
  for (const [selector, input] of Object.entries(fields)) Object.assign(input, {
    id: selector.slice(1), dataset: {}, closest: () => null,
    classList: { toggle() {} }, setAttribute() {}, removeAttribute() {},
    checkValidity: () => true, focus() {}
  });
  context.document.querySelector = selector => fields[selector];
  run('saveStep1()');
  assert.equal(run('draft.step'), 2);
  assert.equal(run("Object.hasOwn(draft.customer, 'email')"), false);
  fields['#name'].value = 'Asha123';
  run('draft.step = 1; saveStep1()');
  assert.equal(run('draft.step'), 1);
});

test('unpaid payment label preserves existing workflow values and warning styling',()=>{
  const {run}=client();
  assert.match(run("statusBadge('Awaiting Payment')"),/Unpaid Payment/);
  assert.match(run("statusBadge('Awaiting Payment')"),/badge warning/);
  run("me={role:'backoffice'};const paymentItem={id:'c1',status:'Draft',document_state:'complete',payment_state:'unpaid'};");
  assert.equal(run('progressControls(paymentItem)'),'');
  assert.doesNotMatch(run('progressControls(paymentItem)'),/>Awaiting Payment</);
  assert.match(run("horizontalBars([{status:'Awaiting Payment',count:1}],'count')"),/Unpaid Payment/);
});

test('portrait requirements display Live Photo with an immediate capture instruction',()=>{
  for(const service of serviceCatalog) for(const doc of service.documents.filter(doc=>/^(?:(Applicant|Father|Owner) )?(?:Live )?Photo$/.test(doc.label))) {
    assert.match(doc.displayLabel,/Live Photo/);
    assert.match(doc.note,/photo clicked at the moment/);
  }
});

test('completed tables expose only the received document in their last download column',()=>{
  const {context,run}=client();
  context.completedRow={id:'c1',ref:'SO-TEST',customer:{name:'Client',mobile:'9876543210'},service:{name:'Certificate'},variant:{name:'Application'},status:'Closed',payment_state:'paid',amounts:{total:20000},received_document:{download_url:'/api/documents/final-document/download'}};
  const table=run('caseTable([completedRow],true)');
  assert.match(table,/<th>Updated<\/th><th>Download file<\/th>/);
  assert.match(table,/href="\/api\/documents\/final-document\/download"/);
  assert.match(table,/event.stopPropagation\(\)/);
  assert.match(table,/<svg/);
  assert.doesNotMatch(run('caseTable([completedRow])'),/<th>Download file<\/th>/);
  context.completedRow.received_document=null;
  assert.match(run('caseTable([completedRow],true)'),/Not available/);
});

test('pending and active cases follow verified payment, including correction and verification states',()=>{
  const {run}=client();
  run("cases=[{id:'c1',status:'Correction Required',payment_state:'unpaid'},{id:'c2',status:'Closed',payment_state:'paid'},{id:'c3',status:'Assigned',payment_state:'paid'}];caseNotifications=[{id:'n1',caseId:'c1',status:'Assigned'}];");
  assert.equal(run("isPendingCase({status:'Awaiting Documents'})"),true);
  assert.equal(run("isPendingCase({status:'Correction Required'})"),true);
  assert.equal(run("isPendingCase({status:'Assigned',payment_state:'paid',document_state:'complete'})"),false);
  assert.equal(run("isPendingCase({status:'Ready for Assignment',payment:{status:'AWAITING_VERIFICATION'}})"),true);
  assert.equal(run("isActiveCase({status:'Correction Required',payment_state:'paid',document_state:'complete'})"),false);
  assert.equal(run("isActiveCase({status:'Awaiting Documents',payment_state:'paid',document_state:'missing'})"),false);
  assert.equal(run("isActiveCase({status:'Submitted to Official Portal',payment_state:'unpaid'})"),false);
  assert.equal(run("isActiveCase({status:'Ready for Assignment',payment:{status:'paid',gateway:'demo'}})"),false);
  assert.equal(run("isPendingCase({status:'Closed'})"),false);
  assert.equal(run("hasSectionUpdates('pending')"),true);
  assert.equal(run("hasSectionUpdates('cases')"),false);
  run("cases[0].status='Closed'");
  assert.equal(run("hasSectionUpdates('completed')"),true);
});

test('sales document and payment queues include corrections, quoted payments and completed unpaid balances',()=>{
  const {run}=client();
  run(`me={id:'sales',role:'sales'};cases=[
    {id:'correction',status:'Correction Required',document_state:'complete',payment_state:'paid'},
    {id:'both',status:'Awaiting Documents',document_state:'missing',payment_state:'unpaid'},
    {id:'quoted',status:'Awaiting Quoted Payment',document_state:'complete',payment_state:'unpaid',quote:{submittedAt:'2026-11-21',amount:10000}},
    {id:'balance',status:'Closed',document_state:'complete',cashPayment:{releaseAllowed:false,processingAllowed:true}},
    {id:'paid',status:'Assigned',document_state:'complete',payment_state:'paid'},
    {id:'cancelled',status:'Cancelled',payment_state:'unpaid'}
  ];caseNotifications=[{caseId:'both'},{caseId:'correction'}];`);
  run("view='pendingDocuments'");
  assert.equal(run('cases.filter(pendingCaseVisible).map(item=>item.id).join(",")'),'correction,both');
  assert.equal(run("hasSectionUpdates('pendingDocuments')"),true);
  assert.equal(run("hasSectionUpdates('pendingPayment')"),true);
  run("view='pendingPayment'");
  assert.equal(run('cases.filter(pendingCaseVisible).map(item=>item.id).join(",")'),'both,quoted,balance');
  assert.equal(run('cases.filter(isActiveCase).map(item=>item.id).join(",")'),'paid');
  run("me.role='admin';view='pending'");
  assert.equal(run('pendingCaseVisible(cases[2])'),true,'Admin can approve a priced quote while payment is outstanding');
  assert.equal(run('pendingCaseVisible(cases[1])'),true);
  assert.equal(run("pendingCaseVisible({status:'Ready for Assignment',document_state:'complete',cashPayment:{processingAllowed:true,releaseAllowed:false}})"),false);
  assert.equal(run('pendingCaseVisible(cases[0])'),true);
  const controls=run("uploadControls('Photo')");
  assert.equal((controls.match(/type="file"/g) || []).length,1);
  assert.match(controls,/>Upload document</);
  assert.doesNotMatch(controls,/Scan document|capture=/);
  assert.match(controls,/prepareDocumentSelection/);
  assert.match(controls,/multiple/);
  assert.doesNotMatch(run("uploadControls('Received%20Document','case')"),/\smultiple\s/);
  const multipleControls=run("uploadControls('Photo','case',true)");
  assert.match(multipleControls,/>Upload document</);
  assert.match(multipleControls,/multiple/);
  assert.equal((multipleControls.match(/type="file"/g) || []).length,1);
});

test('checklist document selections append every file across repeated selections',async()=>{
  const {run}=client();
  run(`cloudUploads=true;setDrawerBusy=message=>{drawerBusy=!!message;};
    const file=name=>({name,type:'application/pdf',size:20});
    const selection={files:[file('front.pdf'),file('back.pdf')],value:'selected'};
  `);
  await run("prepareDocumentSelection('Aadhaar%20Card','',true,selection)");
  assert.equal(run("draft.docs['Aadhaar Card'].pages.map(page=>page.fileName).join(',')"),'front.pdf,back.pdf');
  run("selection.files=[file('extra.pdf')]");
  await run("prepareDocumentSelection('Aadhaar%20Card','',true,selection)");
  assert.equal(run("draft.docs['Aadhaar Card'].pages.length"),3);
  await run("removeDraftPage('Aadhaar%20Card',1)");
  assert.equal(run("draft.docs['Aadhaar Card'].pages.map(page=>page.fileName).join(',')"),'front.pdf,extra.pdf');
});

test('application statuses use the requested labels and keep rejected cases visible',()=>{
  const {run}=client();
  for(const [status,label] of Object.entries({'Assigned':'Case Accepted','Ready to Submit':'Documents OK','Correction Required':'Documents Pending','Submitted to Official Portal':'Application Submitted','Rejected':'Application Rejected','Application Resubmitted':'Application Resubmitted','Closed':'Application Complete'})) {
    assert.equal(run(`statusLabel(${JSON.stringify(status)})`),label);
  }
  run("me={role:'sales'}");
  assert.equal(run("isActiveCase({status:'Rejected',payment_state:'paid',document_state:'complete'})"),true);
  run("me={id:'office',role:'backoffice'};const workflowItem={id:'case',backoffice:{id:'office'},status:'Assigned',payment_state:'paid',document_state:'complete'};");
  assert.match(run('progressControls(workflowItem)'),/Documents OK/);
  assert.doesNotMatch(run('progressControls(workflowItem)'),/<option[^>]*value="Correction Required"/);
  assert.match(run('progressControls(workflowItem)'),/Return to sales/);
  run("workflowItem.document_state='missing'");
  assert.doesNotMatch(run('progressControls(workflowItem)'),/id="nextStatus"|Update status/);
  assert.match(run('progressControls(workflowItem)'),/Return to sales/);
  run("workflowItem.document_state='complete'");
  assert.doesNotMatch(run('progressControls(workflowItem)'),/Customer Action Required/);
  run("workflowItem.status='Rejected'");
  assert.match(run('progressControls(workflowItem)'),/Application Resubmitted/);
});

test('correction uploads forward automatically only when every requested replacement is ready without opening payment',async()=>{
  for(const ready of [false,true]) {
    const {run}=client();
    run(`me={role:'sales'};cloudUploads=true;const uploadCalls=[];const savedResults=[];
      uploadDocument=async()=>{uploadCalls.push('upload');};
      api=async path=>{uploadCalls.push(path);return path.endsWith('submit-reupload')?{case:{status:'Document Review',reupload:{pending:false}}}:{case:{status:'Correction Required',reupload:{pending:true,canSubmit:${ready}}}};};
      renderSavedCase=result=>savedResults.push(result);
      pay=()=>{throw Error('Reuploads must never open checkout');};setDrawerBusy=message=>{drawerBusy=!!message;};
    `);
    await run("uploadCaseDocument('case','Photo',{files:[{name:'page.png',type:'image/png',size:2},{name:'page2.png',type:'image/png',size:2}]})");
    assert.equal(run("uploadCalls.join(',')"),`upload,upload,/api/cases/case${ready?',/api/cases/case/submit-reupload':''}`);
    assert.equal(run('savedResults[0].case.status'),ready?'Document Review':'Correction Required');
    assert.equal(run('drawerBusy'),false);
  }
});

test('opening one case acknowledges only its displayed notifications',async()=>{
  const {run}=client();
  run("caseNotifications=[{id:'n1',caseId:'c1'},{id:'n2',caseId:'c2'}];updateCaseIndicators=()=>{};let marked;api=async(path,options)=>{marked=options.body.ids;return {};};");
  await run("markCaseUpdatesRead('c1')");
  assert.equal(run('marked.join()'),'n1');
  assert.equal(run('caseNotifications.map(notice=>notice.id).join()'),'n2');
});

test('returning a case to sales requires instructions and uses correction status',async()=>{
  const {context,run}=client();
  const note={value:' ',focus(){this.focused=true;}};
  const status={value:'Ready to Submit'};
  context.document.querySelector=selector=>selector==='#note'?note:selector==='#nextStatus'?status:null;
  run("let returned;progress=async (id,status)=>{returned={id,status};};");
  await run("returnCaseToSales('c1')");
  assert.equal(run('returned'),undefined);
  assert.equal(note.focused,true);
  note.value='Please replace the blurry document';
  await run("returnCaseToSales('c1')");
  assert.equal(status.value,'Ready to Submit');
  assert.equal(run('returned.id'),'c1');
  assert.equal(run('returned.status'),'Correction Required');
});

test('background updates avoid unnecessary redraws and defer changed lists until forms close',async()=>{
  const {context,run}=client();
  let drawerOpen=false;
  context.document.querySelector=selector=>selector.startsWith('#drawer') && drawerOpen ? {} : null;
  run("me={id:'u1'};view='cases';cases=[];let redraws=0;updateCaseIndicators=()=>{};render=()=>{redraws++;caseListNeedsRender=false;};let incoming=[];api=async path=>path==='/api/cases'?{cases:incoming}:{notifications:[]};");
  await run('refreshCaseUpdates()');
  assert.equal(run('redraws'),0);
  drawerOpen=true;
  run("incoming=[{id:'c1',status:'Correction Required'}]");
  await run('refreshCaseUpdates()');
  assert.equal(run('redraws'),0);
  drawerOpen=false;
  await run('refreshCaseUpdates()');
  assert.equal(run('redraws'),1);
  await run('refreshCaseUpdates()');
  assert.equal(run('redraws'),1);
});

test('sales, backoffice and admin get saved document preview actions',()=>{
  const {context,run}=client();
  context.location={origin:'https://example.test'};
  run("me={role:'backoffice'};const previewDoc={id:'d1',doc_type:'Photo',mime_type:'image/png',download_url:'/api/documents/d1/download'};const previewCase={id:'c1',ref:'SO1',status:'Assigned',customer:{name:'Client'}};");
  assert.match(run('documentActions(previewCase,previewDoc)'),/previewDocument\('d1'\)/);
  run("me.role='admin';previewDoc.mime_type='application/pdf'");
  assert.match(run('documentActions(previewCase,previewDoc)'),/Preview/);
  run("me.role='sales'");
  assert.match(run('documentActions(previewCase,previewDoc)'),/previewDocument/);
  assert.match(run('documentActions(previewCase,previewDoc)'),/Download/);
});

test('unsubmitted combined checkouts remain selectable, with one case or several', async () => {
  const { run } = client();
  run(`me={role:'sales'};paymentData={payments:[
    {id:'p1',case_id:'c1',batch_id:'old',batch_status:'CANCELLED',status:'CANCELLED'},
    {id:'p2',case_id:'c2',batch_id:'old',batch_status:'CANCELLED',status:'CANCELLED'}
  ]};`);
  assert.equal(run('paymentData.payments.every(batchEligible)'), true);
  run("paymentData.payments[0].batch_status='PENDING';paymentData.payments[0].status='PENDING'");
  assert.equal(run('batchEligible(paymentData.payments[0])'), true);
  run("paymentData.payments[0].status='INITIATED'");
  assert.equal(run('batchEligible(paymentData.payments[0])'), true);
  run("paymentData.payments[0].case_payment_locked=true");
  assert.equal(run('batchEligible(paymentData.payments[0])'), false);
  run("paymentData.payments[0].case_payment_locked=false");
  run("paymentData.payments[0].batch_status='CANCELLED';paymentData.payments.push({id:'paid',case_id:'c1',status:'PAID'})");
  assert.equal(run('batchEligible(paymentData.payments[0])'), false);
  run("paymentData.payments.pop();selectedPaymentCases.add('c2');let paidCase;pay=async id=>{paidCase=id;}");
  await run('paySelectedCases()');
  assert.equal(run('paidCase'), 'c2');
});

test('opening Payments does not wait for the background case-list refresh', async () => {
  const { run } = client();
  run("me={role:'sales'};closeDrawer=()=>{};render=()=>{};refreshCaseUpdates=()=>new Promise(()=>{});let paymentsLoaded=false;refreshPayments=async()=>{paymentsLoaded=true;}");
  await run("setView('payments')");
  assert.equal(run('paymentsLoaded'), true);
});


test('admin verifies received payment with one button and no checklist or notes',async()=>{
  const {run}=client();
  run(`
    me={role:'admin'};
    const pending={id:'pay1',status:'AWAITING_VERIFICATION',amount:100,receiverReady:true,payee_name:'SUCCESS ONLINE SERVICES',customer_name:'Test Client',service_name:'PAN Card',gateway_order_id:'SO-P-test',upi_id:'merchant@upi',transaction_id:'123456789012',expires_at:new Date().toISOString(),attempts:[]};
    const html=checkoutHTML(pending);
    const calls=[];
    paymentAction=async(action,body)=>calls.push({action,body});
  `);
  assert.match(run('html'),/Verify received payment/);
  assert.doesNotMatch(run('html'),/type="checkbox"|Verification notes|verifyForm|Reject claim/);
  await run('verifyUPIPayment()');
  assert.equal(run('JSON.stringify(calls)'),JSON.stringify([{action:'verify',body:{}}]));
  run("me={role:'sales'}");
  assert.doesNotMatch(run('checkoutHTML(pending)'),/Verify received payment/);
});

test('UPI app buttons preserve server-prefilled recipient and amount without verifying payment',async()=>{
  const {context,run}=client();
  context.location={href:'https://example.test/'};
  context.navigator={userAgent:'iPhone'};
  context.setTimeout=()=>0;
  run(`
    const paymentCalls=[];
    checkout={id:'pay1',receiverAccountType:'merchant',amount:100,status:'PENDING',expires_at:new Date(Date.now()+60000).toISOString(),upiIntent:'upi://pay?pa=0791934A0195602.bqr%40kotak&pn=SUCCESS%20ONLINE%20SERVICES&am=1.00&cu=INR&tn=Raj%20Shah%20-%20PAN%20Card%20-%20SO1'};
    api=async(path,options)=>{paymentCalls.push({path,options});return {};};
  `);
  for(const platform of ['iPhone','Android']) {
    context.navigator.userAgent=platform;
    for(const method of ['Google Pay','PhonePe','Paytm','BHIM','Other UPI App']) {
      await run(`launchUPI(${JSON.stringify(method)})`);
      const uri=new URL(context.location.href);
      assert.equal(uri.protocol,method==='Google Pay' ? 'gpay:' : 'upi:');
      assert.equal(uri.searchParams.get('pa'),'0791934A0195602.bqr@kotak');assert.equal(uri.searchParams.get('am'),'1.00');assert.equal(uri.searchParams.get('cu'),'INR');assert.equal(uri.searchParams.get('tn'),'Raj Shah - PAN Card - SO1');
      assert.equal(run('checkout.status'),'PENDING');
    }
  }
  assert.equal(run('paymentCalls.length'),10);
  assert.ok(run("paymentCalls.every(c=>c.path==='/api/payments/pay1/initiate' && c.options.keepalive===true)"));
  context.location.href='https://example.test/';
  run("checkout.expires_at='2000-01-01';showPayment=async()=>{};");
  await run("launchUPI('Google Pay')");assert.equal(context.location.href,'https://example.test/');assert.equal(run('paymentCalls.length'),10);
});

test('intake cannot continue while a selected file is being read', async () => {
  const { context, run } = client();
  run(`draft.step = 2; fileAsBase64 = () => new Promise(resolve => { window.finishRead = resolve; });`);
  context.file = { name: 'photo.jpg', type: 'image/jpeg', size: 10 };
  const pending = run("pickDoc('Photo', file)");
  assert.equal(run('drawerBusy'), true);
  run('saveStep2()');
  assert.equal(run('draft.step'), 2);
  assert.equal(run('draft.docs.Photo'), undefined);
  run("window.finishRead('encoded')");
  await pending;
  assert.equal(run('drawerBusy'), false);
  assert.equal(run('draft.docs.Photo.content'), 'encoded');
});

function prepareBackgroundUploadTest(run, labels) {
  run(`
    me={id:'sales1',role:'sales'};draftMissing=()=>[];
    openUploadQueueDB=async()=>({});uploadJobStorage=async()=>{};
    renderBackgroundUploads=()=>{};waitForUploadRetry=async()=>{};
    refreshCaseUpdates=async()=>{};pay=async()=>{};
    draft.serviceId='svc';draft.variantId='variant';
    services=[{id:'svc',variants:[{id:'variant',documents:${JSON.stringify(labels.map(label=>({label,multiple:true})))}}]}];
  `);
}
async function finishBackgroundJobs(run) {
  for(let attempt=0;attempt<100 && run('runningUploadJobs.size');attempt++) await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(run('runningUploadJobs.size'),0);
}

test('case creation opens checkout while document uploads are still pending',async()=>{
  const {run}=client();prepareBackgroundUploadTest(run,['A','B']);
  run(`
    draft.docs={A:{content:'a',size:1,fileName:'a.pdf',mimeType:'application/pdf'},B:{content:'b',size:1,fileName:'b.pdf',mimeType:'application/pdf'}};
    let creates=0,checkouts=0,completed=0;const release=[];
    api=async path=>{if(path==='/api/cases'){creates++;return {case:{id:'case1',ref:'SO1'}};}return {case:{uploads:{complete:true}}};};
    uploadDocument=async()=>{await new Promise(resolve=>release.push(resolve));completed++;return {documentId:'d'+completed};};
    pay=async()=>{checkouts++;};
  `);
  await run('submitCase()');
  assert.equal(run('creates'),1);assert.equal(run('checkouts'),1);assert.equal(run('completed'),0);assert.equal(run('drawerBusy'),false);
  run('release.forEach(resolve=>resolve())');await finishBackgroundJobs(run);
  assert.equal(run('completed'),2);assert.equal(run('uploadJobs.size'),0);
});

test('background transfers retry failed files without duplicating the case or successful pages',async()=>{
  const {run}=client();prepareBackgroundUploadTest(run,['Report']);
  run(`
    draft.docs={Report:{pages:[{content:'page1'},{content:'page2'},{content:'page3'}]}};
    let creates=0;const pages=[];let fail=true;
    api=async path=>{if(path==='/api/cases'){creates++;return {case:{id:'case1',ref:'SO1'}};}return {case:{uploads:{complete:true}}};};
    uploadDocument=async(id,type,doc)=>{pages.push(doc.content);if(doc.content==='page2'&&fail)throw Error('Network interrupted');return {documentId:doc.content};};
  `);
  await run('submitCase()');await finishBackgroundJobs(run);
  assert.equal(run('uploadJobs.get("case1").state'),'error');
  assert.equal(run("pages.filter(page=>page==='page1').length"),1);
  run('fail=false');await run('runUploadJob("case1")');
  assert.equal(run('creates'),1);
  assert.equal(run("pages.filter(page=>page==='page1').length"),1);
  assert.equal(run("pages.filter(page=>page==='page3').length"),1);
  assert.equal(run('uploadJobs.size'),0);
});

test('background intake overlaps at most three transfers and opens another case immediately',async()=>{
  const {run}=client();prepareBackgroundUploadTest(run,['A','B','C','D','E','F']);
  run(`
    draft.docs=Object.fromEntries(['A','B','C','D','E','F'].map(key=>[key,{content:key}]));
    let active=0,peak=0,completed=0,nextCases=0,checkouts=0;
    api=async path=>path==='/api/cases'?{case:{id:'case1',ref:'SO1'}}:{case:{uploads:{complete:true}}};
    uploadDocument=async()=>{active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,15));active--;completed++;return {documentId:'d'+completed};};
    startCase=()=>{nextCases++;draft={customer:{},details:{},docs:{}};};pay=async()=>{checkouts++;};
  `);
  await run("submitCase('another')");
  assert.equal(run('nextCases'),1);assert.equal(run('completed'),0);
  await finishBackgroundJobs(run);
  assert.equal(run('peak'),3);assert.equal(run('completed'),6);assert.equal(run('checkouts'),0);
});

test('removing a staged file after a partial save removes its saved copy and clears retry state',async()=>{
  const {run}=client();
  run(`
    draft.docs={Photo:{content:'photo'}};
    draft.createdCase={id:'c1'};draft.uploaded={Photo:'photo'};draft.uploadedIds={Photo:'d1'};
    const removalCalls=[];
    api=async(path,options)=>{removalCalls.push({path,body:options.body});return {};};
  `);
  await run("removeDraftDocument('Photo')");
  assert.equal(run('draft.docs.Photo'),undefined);
  assert.equal(run('draft.uploaded.Photo'),undefined);
  assert.equal(run('draft.uploadedIds.Photo'),undefined);
  assert.equal(run('removalCalls[0].path'),'/api/cases/c1/remove-document');
  assert.equal(run('removalCalls[0].body.documentId'),'d1');
});

test('saved document removal controls cover intake and received files before case closure',()=>{
  const {context,run}=client();
  context.location={origin:'https://example.test'};
  run("me={role:'sales'};const doc={id:'d1',doc_type:'Ration Card',download_url:'/file'};const item={id:'c1',ref:'SO1',customer:{name:'Client'},status:'Awaiting Documents'};");
  assert.match(run('documentActions(item,doc)'),/removeSavedDocument/);
  run("doc.doc_type='Received Document';item.status='Document Received'");
  assert.doesNotMatch(run('documentActions(item,doc)'),/removeSavedDocument/);
  run("me.role='backoffice'");
  assert.match(run('documentActions(item,doc)'),/removeSavedDocument/);
  run("item.status='Closed'");
  assert.doesNotMatch(run('documentActions(item,doc)'),/removeSavedDocument/);
});

test('background intake finalizes only after the server confirms every file',async()=>{
  const {run}=client();prepareBackgroundUploadTest(run,['A','B','C']);
  run(`
    cloudUploads=true;draft.docs={A:{file:{},size:1},B:{file:{},size:1},C:{file:{},size:1}};
    const intakeCalls=[];let finished=0;
    api=async path=>{intakeCalls.push(path);if(path.endsWith('finish-uploads')){if(finished!==3)throw Error('Finalized too early');return {case:{uploads:{complete:true}}};}return {case:{id:'case1',ref:'SO1'}};};
    uploadDocument=async(id,type,doc,options)=>{if(!options.deferMirrors||!options.uploadKey)throw Error('Missing upload manifest key');await new Promise(resolve=>setTimeout(resolve,5));finished++;return {documentId:type};};
  `);
  await run('submitCase()');assert.equal(run('finished'),0);
  await finishBackgroundJobs(run);
  assert.equal(run('finished'),3);
  assert.equal(run("intakeCalls.filter(path=>path.endsWith('finish-uploads')).length"),1);
});

test('status update saves once, refreshes the open case in place and skips full reloads',async()=>{
  const {context,run}=client();
  const panel={scrollTop:160,innerHTML:''};
  context.document.querySelector=selector=>({'#nextStatus':{value:'Ready to Submit'},'#note':{value:'Checked documents'},'#drawer .case-panel':panel}[selector] || null);
  run(`
    cases=[{id:'c1',status:'Assigned'}];selectedCase={case:cases[0],documents:[{id:'d1'}],notes:[]};
    let saves=0,reloads=0,renders=0;
    setDrawerBusy=message=>{drawerBusy=!!message;};
    api=async()=>{saves++;await new Promise(resolve=>setTimeout(resolve,10));return {case:{id:'c1',status:'Ready to Submit'},note:{id:'n1',note:'Checked documents'}};};
    load=async()=>{reloads++;};openCase=async()=>{reloads++;};
    render=()=>{renders++;};caseDetail=item=>item.status;
  `);
  const pending=run("progress('c1')");
  await run("progress('c1')");
  assert.equal(run('drawerBusy'),true);
  await pending;
  assert.equal(run('saves'),1);assert.equal(run('reloads'),0);assert.equal(run('renders'),1);
  assert.equal(run('cases[0].status'),'Ready to Submit');assert.equal(run('selectedCase.notes.length'),1);
  assert.equal(run('selectedCase.documents[0].id'),'d1');assert.equal(panel.scrollTop,160);
  assert.equal(panel.innerHTML,'Ready to Submit');assert.equal(run('drawerBusy'),false);
});

test('submitting corrections saves once and refreshes documents and timeline in place',async()=>{
  const {context,run}=client();
  const panel={scrollTop:120,innerHTML:''};
  context.document.querySelector=selector=>selector==='#drawer .case-panel'?panel:null;
  run(`
    cases=[{id:'c1',status:'Correction Required'}];selectedCase={case:cases[0],documents:[{id:'old'}],notes:[]};
    let saves=0;setDrawerBusy=message=>{drawerBusy=!!message;};render=()=>{};caseDetail=item=>item.status;
    api=async path=>{saves++;if(path!=='/api/cases/c1/submit-reupload') throw Error('Wrong endpoint');await new Promise(resolve=>setTimeout(resolve,10));return {case:{id:'c1',status:'Document Review',reupload:{pending:false,submittedDocumentIds:['new']}},documents:[{id:'new'}],notes:[{id:'submitted'}]};};
  `);
  const pending=run("submitReupload('c1')");
  await run("submitReupload('c1')");await pending;
  assert.equal(run('saves'),1);
  assert.equal(run('selectedCase.documents[0].id'),'new');
  assert.equal(run('selectedCase.notes[0].id'),'submitted');
  assert.equal(panel.scrollTop,120);
  assert.equal(run('drawerBusy'),false);
});

test('failed correction submission keeps the documents and shows the error beside Submit',async()=>{
  const {context,run}=client();
  const message={textContent:''};
  context.document.querySelector=selector=>selector==='#reuploadSubmitResult'?message:null;
  run("selectedCase={documents:[{id:'replacement'}]};setDrawerBusy=message=>{drawerBusy=!!message;};api=async()=>{throw Error('Connection lost');};");
  await run("submitReupload('c1')");
  assert.equal(message.textContent,'Connection lost');
  assert.equal(run('selectedCase.documents[0].id'),'replacement');
  assert.equal(run('drawerBusy'),false);
});

test('failed status save keeps the form and saved state unchanged and unlocks retry',async()=>{
  const {context,run}=client();
  context.document.querySelector=selector=>({'#nextStatus':{value:'Ready to Submit'},'#note':{value:'My note'}}[selector] || null);
  run(`cases=[{id:'c1',status:'Assigned'}];setDrawerBusy=message=>{drawerBusy=!!message;};api=async()=>{throw Error('Connection lost');};`);
  await run("progress('c1')");
  assert.equal(run('cases[0].status'),'Assigned');assert.equal(run('drawerBusy'),false);
  assert.ok(run("messages.includes('Connection lost')"));
});

test('a display error after status save does not report that the save failed',async()=>{
  const {context,run}=client();
  context.document.querySelector=selector=>({'#nextStatus':{value:'Ready to Submit'},'#note':{value:''}}[selector] || null);
  run(`setDrawerBusy=message=>{drawerBusy=!!message;};api=async()=>({case:{id:'c1',status:'Ready to Submit'}});renderSavedCase=()=>{throw Error('Display failed');};`);
  await run("progress('c1')");
  assert.ok(run("messages.some(message=>message.startsWith('Status saved.'))"));
  assert.equal(run('drawerBusy'),false);
});

test('drawer controls are locked during work and their disabled state is restored', () => {
  const { context, run } = client();
  const control = disabled => ({ disabled, dataset: {}, hasAttribute() { return 'wasDisabled' in this.dataset; } });
  const controls = [control(false), control(true)];
  let removed = false;
  const drawer = { setAttribute() {}, querySelectorAll: () => controls, querySelector: () => ({ lastElementChild: {}, remove() {} }), remove() { removed = true; } };
  context.document.querySelector = selector => selector === '#drawer' ? drawer : null;
  run("setDrawerBusy('Uploading…'); closeDrawer()");
  assert.deepEqual(controls.map(c => c.disabled), [true, true]);
  assert.equal(removed, false);
  run('setDrawerBusy(); closeDrawer()');
  assert.deepEqual(controls.map(c => c.disabled), [false, true]);
  assert.equal(removed, true);
});

test('save location is picked before fetching the ZIP and cancellation skips download', async () => {
  const { context, run } = client();
  run(`selectedCase = {case:{ref:'SO1',customer:{name:'Test'},service:{name:'Service'}}};`);
  const steps = [];
  context.window.isSecureContext = true;
  context.window.showSaveFilePicker = async () => {
    steps.push('pick');
    return { createWritable: async () => ({ write: async () => steps.push('write'), close: async () => steps.push('close') }) };
  };
  context.fetch = async () => { steps.push('fetch'); return { ok: true, blob: async () => 'ZIP' }; };
  context.button = { disabled: false, textContent: 'Download all files' };
  await run("downloadCaseFiles('case1',button)");
  assert.deepEqual(steps, ['pick','fetch','write','close']);
  assert.equal(context.button.disabled, false);
  context.window.showSaveFilePicker = async () => { throw Object.assign(new Error('Cancelled'), {name:'AbortError'}); };
  steps.length = 0;
  await run("downloadCaseFiles('case1',button)");
  assert.deepEqual(steps, []);
  assert.equal(context.button.disabled, false);
});

test('cloud upload transfers file bytes directly and retries only finalization', async () => {
  const {context,run} = client();
  let transfers = 0;
  context.fetch = async () => {transfers++;return {ok:true};};
  run(`
    cloudUploads = true;
    let authorizations = 0, finalizations = 0;
    const upload = {fileName:'large.pdf',mimeType:'application/pdf',size:5000000,file:{bytes:'file'}};
    api = async (path,options) => {
      if (path.endsWith('/upload-url')) {authorizations++;return {uploadId:'upload1',uploadUrl:'https://storage.example/upload'};}
      if (Object.keys(options.body).join(',') !== 'uploadId') throw new Error('File bytes must not pass through the API');
      finalizations++;
      if (finalizations === 1) throw new Error('Network interrupted');
      return {ok:true};
    };
  `);
  await assert.rejects(run("uploadDocument('case1','Photo',upload)"),/Network interrupted/);
  await run("uploadDocument('case1','Photo',upload)");
  assert.equal(transfers,1);
  assert.equal(run('authorizations'),1);
  assert.equal(run('finalizations'),2);
});

test('stored uploads recover from duplicate storage responses and interrupted connections without losing file confirmations',async()=>{
  for(const failure of ['duplicate','connection']) {
    const {context,run}=client();let transfers=0;
    context.fetch=async()=>{transfers++;if(failure==='connection') throw Error('Connection reset');return {ok:false,status:400,json:async()=>({statusCode:'409',error:'Duplicate',message:'The resource already exists'})};};
    run(`const documentFile={fileName:'proof.pdf',mimeType:'application/pdf',size:100,file:{bytes:'file'}};let confirmations=0;api=async path=>{if(path.endsWith('/upload-url')) return {uploadId:'upload1',uploadUrl:'https://storage.example/upload'};confirmations++;return {ok:true,documentId:'saved'};};`);
    const result=await run("uploadDocument('case1','Caste Certificate',documentFile,{cloud:true,uploadKey:'selected-file'})");
    assert.equal(result.documentId,'saved');assert.equal(transfers,1);assert.equal(run('documentFile.cloudTransferred'),true);
    assert.equal(run('confirmations'),1);
  }
});

test('Mahalaxmi checkout offers cash directly while ordinary accounts stay online',()=>{
  const {run}=client();
  run("me={role:'sales',cashPaymentsAllowed:true};const cashOrder={amount:60000,cashPaymentAllowed:true};");
  assert.match(run('cashCheckoutOptions(cashOrder)'),/Pay online/);
  assert.match(run('cashCheckoutOptions(cashOrder)'),/Pay in cash/);
  assert.match(run('cashCheckoutOptions(cashOrder)'),/Cash amount paid/);
  run('me.cashPaymentsAllowed=false');assert.equal(run('cashCheckoutOptions(cashOrder)'),'');
});

test('admin Payments rows offer direct Review and Confirm, and cash confirmation avoids a full workspace reload',async()=>{
  const {run}=client();
  run(`me={role:'admin'};paymentData={payments:[{id:'cash1',gateway:'cash',cash_account:'case1',case_id:'case1',status:'AWAITING_VERIFICATION',amount:10000,customer_name:'Client',created_at:'2026-11-03T00:00:00Z'}],metrics:{}};`);
  const row=run('paymentTableRow(paymentData.payments[0])');
  assert.match(row,/showPayment\('cash1'\)/);assert.match(row,/>Review<\/button>/);assert.match(row,/confirmPaymentFromList\('cash1',this\)/);assert.match(row,/Confirm payment received/);
  run(`let reloads=0;let verifies=0;load=async()=>{reloads++;};refreshCaseUpdates=async()=>{};refreshPayments=async()=>{};render=()=>{};api=async()=>{verifies++;return {payment:{...paymentData.payments[0],status:'PAID'}}};`);
  await run("confirmPaymentFromList('cash1')");
  assert.equal(run('paymentData.payments[0].status'),'PAID');assert.equal(run('reloads'),0);assert.equal(run('verifies'),1);
  await run("confirmPaymentFromList('cash1')");assert.equal(run('verifies'),1,'A confirmed row cannot submit another verification');
  run("me.role='sales';paymentData.payments[0].status='AWAITING_VERIFICATION'");
  assert.doesNotMatch(run('paymentTableRow(paymentData.payments[0])'),/Confirm payment received/);
});

test('backoffice has an explicit case reupload form for open cases and sales cannot request reuploads',()=>{
  const {run}=client();
  run("const reuploadCase={id:'case',status:'Assigned',details:{},variant:{documents:[{label:'Aadhaar Card',required:true}]}};me={role:'backoffice'};");
  assert.equal(run('canRequestReupload(reuploadCase)'),true);
  assert.match(run('caseReuploadForm(reuploadCase)'),/Send reupload request/);
  run("me.role='sales'");assert.equal(run('caseReuploadForm(reuploadCase)'),'');
  run("me.role='backoffice';reuploadCase.status='Closed'");assert.equal(run('caseReuploadForm(reuploadCase)'),'');
});

test('Cash pending payments shows the remaining balance and payment options without receiver settings',async()=>{
  const {run}=client();
  run(`me={id:'sales',role:'sales',cashPaymentsAllowed:true};paymentData={payments:[],metrics:{}};cashPendingData={cases:[{case_id:'case1',ref:'SO-1',sales_user_id:'sales',customer_name:'Client',employee_name:'Mahalaxmi',service_name:'Income Certificate',case_status:'Closed',total:50000,confirmed_paid:30000,pending_amount:20000,amount_to_pay:20000,awaiting_verification:0}]};paymentTab='cashPending';`);
  const html=run('renderPayments()');
  assert.match(html,/Cash pending payments/);assert.match(html,/₹200\.00/);assert.match(html,/Pay in cash/);assert.match(html,/with UPI/);
  assert.match(html,/aria-label="View cash pending amount"/);assert.match(run('cashPendingMetricCard()'),/Cash pending amount<\/span><strong>₹200\.00/);
  assert.doesNotMatch(html,/Receiver &amp; service pricing|Receiver & service pricing/);
  run("me={role:'admin'}");
  assert.doesNotMatch(run('renderPayments()'),/Record cash payment/);
  run("paymentTab='activity';const calls=[];api=async path=>{calls.push(path);return {payments:[],metrics:{}}}");await run('loadPayments()');
  assert.equal(run("calls.includes('/api/payment-settings')"),false);
});

test('admin overview skips unrelated analytics requests and loads them on the requested tab', async () => {
  const {run}=client();
  run("me={role:'admin'}; const requested=[];api=async path=>{requested.push(path);return {};};view='dashboard';");
  await run('loadViewData()');
  assert.equal(run('requested.length'),0);
  run("view='employees'");await run('loadViewData()');
  assert.equal(run('requested.length'),1);
  assert.ok(run('requested[0]').startsWith('/api/admin/employees?'));
  run("view='admin'");await run('loadViewData()');
  assert.equal(run('requested.length'),4);
});

test('performance tabs are admin-only, escape employee names and show meaningful empty reviews',async()=>{
  const {run}=client();
  run("me={id:'admin',role:'admin',name:'Admin',username:'admin'}");
  assert.match(run("shell('')"),/Sales Performance/);
  assert.match(run("shell('')"),/Back Office Performance/);
  run("me.role='sales'");
  assert.doesNotMatch(run("shell('')"),/Sales Performance|Back Office Performance/);
  assert.match(run("renderPerformance('sales')"),/Admin access required/);
  run(`me.role='admin';api=async()=>({employees:[{id:'s',name:'<script>test</script>',username:'sales',active:1}],report:{employee:{id:'s',name:'<script>test</script>',username:'sales',active:1},period:{start:'2026-11-01T00:00:00Z',end:'2026-11-03T00:00:00Z'},metrics:{cases:0,collected:0,serviceRevenue:0,averageSale:null,customers:0,completed:0,active:0,overdue:0,followUps:0,oldestActiveDays:null,cohortCompleted:0,completionRate:null,rejected:0,cancelled:0,tax:0,officialFees:0,correctionCases:0,turnaround:null},services:[],statuses:[],trend:[],cases:[]}});`);
  await run("loadPerformance('sales')");
  const markup=run("renderPerformance('sales')");
  assert.doesNotMatch(markup,/<script>test/);
  assert.match(markup,/&lt;script&gt;test/);
  assert.match(markup,/Average sale value/);
  assert.match(markup,/No cases or collections/);
  assert.match(markup,/Custom dates/);
});

test('employee performance loaders keep role filters separate and ignore stale responses',async()=>{
  const {run}=client();
  run(`me={role:'admin'};const requests=[];const replies=[];api=url=>{requests.push(url);return new Promise(resolve=>replies.push(resolve));};performanceSettings('sales').employee='first';const first=loadPerformance('sales');performanceSettings('sales').employee='second';const second=loadPerformance('sales');`);
  run("replies[1]({employees:[],report:{employee:{id:'second'}}})");await run('second');
  run("replies[0]({employees:[],report:{employee:{id:'first'}}})");await run('first');
  assert.equal(run("performanceSettings('sales').employee"),'second');
  assert.equal(run("performanceSettings('backoffice').employee"),'');
  assert.match(run('requests[1]'),/employee=second/);
  run("api=async()=>{throw Error('Review unavailable')}");await run("loadPerformance('sales')");
  assert.match(run("renderPerformance('sales')"),/role="alert">Review unavailable/);
});

test('cash review belongs only to the enabled account and final cash documents show the balance lock',()=>{
  const {run}=client();
  run("me={id:'sales',role:'sales',cashPaymentsAllowed:false};draft.paymentMethod='cash';draft.cashAmount='100';");
  assert.equal(run('cashReviewOptions({total:60000})'),'');
  run('me.cashPaymentsAllowed=true');
  const review=run('cashReviewOptions({total:60000})');
  assert.match(review,/Pay online/);assert.match(review,/Pay in cash/);assert.match(review,/Paid to Other QR/);
  run(`const cashCase={id:'case1',ref:'SO1',status:'Closed',sales:{id:'sales'},cashPayment:{total:60000,recordedPaid:10000,confirmedPaid:10000,awaitingVerification:0,pendingAmount:50000,amountToPay:50000,releaseAllowed:false,processingAllowed:true},cashReceipts:[]};`);
  const panel=run('cashCasePanel(cashCase)');
  assert.match(panel,/Pay the pending amount to receive the document/);
  assert.match(panel,/Record cash payment/);assert.match(panel,/online with UPI/);
  assert.equal(run('isPaymentConfirmed(cashCase)'),true);
  run("me={id:'admin',role:'admin'}");
  assert.doesNotMatch(run('cashCasePanel(cashCase)'),/Record cash payment/);
  const receipt="{id:'p',gateway:'cash',amount:10000,status:'AWAITING_VERIFICATION',created_at:'2026-11-03T00:00:00Z',case_id:'case1'}";
  assert.match(run(`checkoutHTML(${receipt})`),/Confirm payment received/);
  run("me={id:'sales',role:'sales',cashPaymentsAllowed:true}");
  assert.doesNotMatch(run(`checkoutHTML(${receipt})`),/Confirm payment received/);
  run('cashCase.cashPayment.releaseAllowed=true;cashCase.cashPayment.amountToPay=0');
  assert.doesNotMatch(run('cashCasePanel(cashCase)'),/Record cash payment|Pay the pending amount to receive/);
});

test('sales deletion is the final table column, blocks paid rows and stops uploads only after successful deletion',async()=>{
  const {run}=client();
  run(`me={id:'sales',role:'sales'};cases=[{id:'unpaid',ref:'SO1',customer:{name:'Test Client',mobile:'9876543210'},service:{name:'Income'},variant:{name:'Application'},sales:{id:'sales'},payment_state:'unpaid',status:'Awaiting Payment',amounts:{total:100},deletionAllowed:true}];`);
  const markup=run('caseTable(cases)');
  assert.match(markup,/9876543210/);
  assert.match(markup,/<th>Updated<\/th><th>Delete Request<\/th>/);
  assert.match(markup,/onclick="deleteSalesCase\('unpaid',this\)"\s+aria-label/);
  run('cases[0].deletionAllowed=false');
  assert.match(run('caseTable(cases)'),/disabled title="Cases with recorded payments cannot be deleted"/);
  run("me.role='admin'");assert.match(run('caseTable(cases)'),/Delete Request/);
  run(`me.role='sales';cases[0].deletionAllowed=true;window.confirm=()=>false;const deletions=[];api=async(path,options)=>{deletions.push({path,method:options.method});return {ok:true}};`);
  await run("deleteSalesCase('unpaid')");assert.equal(run('deletions.length'),0);
  run(`window.confirm=()=>true;render=()=>{};renderBackgroundUploads=()=>{};uploadJobStorage=async()=>{};const oldJob={id:'unpaid'};uploadJobs.set('unpaid',oldJob);`);
  await run("deleteSalesCase('unpaid')");
  assert.equal(run('deletions[0].method'),'DELETE');assert.equal(run('cases.length'),0);
  assert.equal(run('oldJob.cancelled'),true);assert.equal(run("uploadJobs.has('unpaid')"),false);
  assert.equal(run("deletedCaseIds.has('unpaid')"),true);
});

test('a dashboard refresh failure after payment save preserves the saved checkout', async () => {
  const {run}=client();
  run(`
    checkout={id:'pay1',status:'AWAITING_VERIFICATION'};
    const paymentSteps=[];
    setDrawerBusy=message=>{drawerBusy=!!message;};
    api=async()=>({payment:{id:'pay1',status:'PAID'}});
    showPayment=async()=>{paymentSteps.push(checkout.status);if(drawerBusy) throw Error('Checkout still locked');};
    load=async()=>{throw Error('Failed to fetch');};
  `);
  await run("paymentAction('verify',{})");
  assert.equal(run('checkout.status'),'PAID');
  assert.equal(run('paymentSteps[0]'),'PAID');
  assert.equal(run('drawerBusy'),false);
  assert.ok(run("messages.some(m=>m.includes('Payment details saved'))"));
  assert.equal(run("messages.includes('Failed to fetch')"),false);
});

test('a failed payment save unlocks the existing form without reporting success', async () => {
  const {run}=client();
  run(`
    checkout={id:'pay1',status:'AWAITING_VERIFICATION'};
    setDrawerBusy=message=>{drawerBusy=!!message;};
    api=async()=>{throw Error('Failed to fetch');};
    showPayment=async()=>{throw Error('Should preserve the current form');};
  `);
  await run("paymentAction('verify',{})");
  assert.equal(run('checkout.status'),'AWAITING_VERIFICATION');
  assert.equal(run('drawerBusy'),false);
  assert.equal(run('messages[0]'),'Failed to fetch');
});

test('sign-out clears admin caches and returns to the overview', async () => {
  const {run}=client();
  run("me={role:'admin'};view='admin';adminAnalytics={private:'cached'};employeeData={private:'cached'};api=async()=>({});renderLogin=()=>{};");
  await run('logout()');
  assert.equal(run('me'),null);
  assert.equal(run('view'),'dashboard');
  assert.equal(run('adminAnalytics'),null);
  assert.equal(run('employeeData'),null);
});


test('cancelled and expired history stays selectable without charging a case twice',async()=>{
  const {run}=client();
  run(`me={role:'sales'};paymentData={payments:[
    {id:'new1',case_id:'c1',status:'PENDING',amount:20000},
    {id:'old1',case_id:'c1',status:'CANCELLED',amount:20000},
    {id:'old2',case_id:'c1',status:'EXPIRED',amount:20000},
    {id:'old3',case_id:'c2',status:'EXPIRED',amount:20000}
  ]};selectedPaymentCases.add('c1');selectedPaymentCases.add('c2');`);
  assert.equal(run('paymentData.payments.every(batchEligible)'),true);
  assert.equal(run('selectablePaymentCases().length'),2);
  assert.match(run('combinedPaymentSummary()'),/2 cases selected/);
  assert.match(run('paymentTableRow(paymentData.payments[1])'),/type="checkbox"/);
  assert.match(run('paymentTableRow(paymentData.payments[2])'),/type="checkbox"/);
  run(`let sent;api=async(path,options)=>{sent=options.body.caseIds;return {id:'batch'};};showPayment=async()=>{};`);
  await run('paySelectedCases()');
  assert.equal(run('JSON.stringify(sent)'),JSON.stringify(['c1','c2']));
  run(`paymentData.payments.push({id:'review',case_id:'c1',status:'AWAITING_VERIFICATION'});`);
  assert.equal(run('batchEligible(paymentData.payments[1])'),false);
  assert.equal(run('batchEligible(paymentData.payments[2])'),false);
});


test('payment dashboard shows one row per case across checkout retries and keeps unpaid cases payable',()=>{
  const {run}=client();
  run(`me={role:'sales'};paymentData={metrics:{},payments:[
    {id:'p1',case_id:'c1',case_ref:'CASE-1',status:'PENDING',amount:20000},
    {id:'p2',case_id:'c2',case_ref:'CASE-2',status:'CANCELLED',amount:20000},
    {id:'p3',case_id:'c3',case_ref:'CASE-3',status:'EXPIRED',amount:20000},
    {id:'old1',case_id:'c1',case_ref:'CASE-1',status:'CANCELLED',amount:20000},
    {id:'old2',case_id:'c2',case_ref:'CASE-2',status:'EXPIRED',amount:20000},
    {id:'old3',case_id:'c3',case_ref:'CASE-3',status:'CANCELLED',amount:20000}
  ]};`);
  assert.equal(run('paymentCaseRows().length'),3);
  assert.equal(run('selectablePaymentCases().length'),3);
  const html=run('renderPayments()');
  assert.equal((html.match(/class="payment-customer-cell"/g)||[]).length,3);
  assert.equal((html.match(/data-payment-case=/g)||[]).length,3);
  assert.match(html,/3 cases<\/span>/);
  run(`paymentData.payments.push({id:'review',case_id:'c2',status:'AWAITING_VERIFICATION'}, {id:'paid',case_id:'c3',status:'PAID'});`);
  assert.equal(run("paymentCaseRows().find(p=>p.case_id==='c2').id"),'review');
  assert.equal(run("paymentCaseRows().find(p=>p.case_id==='c3').id"),'paid');
  assert.equal(run('selectablePaymentCases().length'),1);
});


test('staff management exposes admin account controls and quote recovery explains pending uploads',()=>{
  const {run}=client();
  run("me={role:'admin'};employeeData={employees:[{id:'staff',name:'Staff Member',username:'staff',role:'sales',active:1,turnaround:null}]};");
  const staff=run('renderEmployees()');assert.match(staff,/Edit \/ reset password/);assert.match(staff,/deleteEmployee/);
  run("me={role:'sales'}");assert.doesNotMatch(run('renderEmployees()'),/editEmployee/);
  const recovery=run("intakeRecoveryPanel({id:'case',uploads:{completed:3,total:5,complete:false},pendingUploads:[{key:'key',docType:'Bank Passbook',fileName:'bank.pdf'}]})");
  assert.match(recovery,/3 of 5/);assert.match(recovery,/Bank Passbook/);assert.match(recovery,/resumeCaseUpload/);
  assert.equal(run("isQuoteService({service:{slug:'pan',name:'PAN Card'}})"),false);
  assert.equal(run("isQuoteService({service:{slug:'pf-assistance'}})"),true);
});


test('Main Branch uses Final Payment and Regular keeps the existing version key',()=>{
  const {run}=client();
  run(`me={id:'branch',role:'sales',cashPaymentsAllowed:true};draft={step:3,details:{},customer:{name:'Test',mobile:'9876543210'},docs:{},finalPayment:'575'};const service={name:'PAN',slug:'pan'},variant={amounts:{serviceCharge:60000,officialFee:0,tax:0,total:60000}};`);
  const review=run('wizardBody(service,variant)');
  assert.match(review,/reviewFinalPayment/);
  assert.match(review,/575.00/);
  assert.doesNotMatch(review,/reviewDiscount|reviewAdditionalPayment/);
  assert.match(run("versionPicker({id:'branch',intakeVersion:'beginner'})"),/value="beginner" selected>Regular/);
  run('me.cashPaymentsAllowed=false');
  assert.doesNotMatch(run('wizardBody(service,variant)'),/reviewFinalPayment|Paid to Other QR/);
  run(`me={id:'admin',role:'admin'};cases=[{id:'c',ref:'SO',customer:{name:'Test',mobile:'9876543210'},service:{name:'PAN'},variant:{name:'Application'},sales:{id:'admin',username:'admin01'},payment_state:'unpaid',status:'Draft',amounts:{total:100},deletionAllowed:true}];`);
  assert.match(run('caseTable(cases)'),/<th>Working Person<\/th><th>Submitted by<\/th>/);
  assert.match(run('caseTable(cases)'),/data-language-preserve>admin01/);
  assert.match(run('caseTable(cases)'),/onclick="deleteSalesCase\('c',this\)"\s+aria-label/);
});

test('admin payment approval exposes processing without presenting an unpaid case as paid',()=>{
  const {run}=client();
  run("const pendingApprovalCase={id:'case',status:'Awaiting Payment',payment_state:'PENDING',document_state:'complete'};");
  for(const role of ['sales','backoffice']) {
    run(`me={role:'${role}'}`);
    assert.equal(run('adminApprovalPanel(pendingApprovalCase)'),'');
  }
  run("me={role:'admin'}");
  assert.match(run('adminApprovalPanel(pendingApprovalCase)'),/approvePendingCase/);
  run("pendingApprovalCase.adminPaymentApproval={by:'admin'};pendingApprovalCase.status='Admin Approved Payment Pending'");
  assert.equal(run('isActiveCase(pendingApprovalCase)'),true);
  assert.equal(run('isPaymentConfirmed(pendingApprovalCase)'),false);
  assert.match(run('adminApprovalPanel(pendingApprovalCase)'),/Admin Approved Payment Pending/);
  assert.match(run('progressControls(pendingApprovalCase)'),/Document Review/);
  assert.equal(run("statusClass('Admin Approved Payment Pending')"),'warning');
  run("pendingApprovalCase.payment_state='paid'");
  assert.equal(run('adminApprovalPanel(pendingApprovalCase)'),'');
});

test('admin pending list includes unresolved payments and paid document work without duplicating approved cases',()=>{
  const {run}=client();
  run(`me={id:'admin',role:'admin'};view='pending';services=[];cases=[{id:'quoted-case',ref:'SO-QUOTE',customer:{name:'Quoted Customer',mobile:'9876543210'},service:{name:'Passport'},variant:{name:'Application'},sales:{id:'sales'},status:'Awaiting Quoted Payment',payment_state:'PENDING',document_state:'complete',quote:{submittedAt:'2026-11-20',amount:30000},amounts:{total:30000}}]`);
  assert.equal(run('navLabels.quotes'),'Work-based Pricing');
  assert.match(run('renderPendingCases()'),/SO-QUOTE/);
  assert.match(run('adminApprovalPanel(cases[0])'),/Admin Approved Payment Paid/);
  assert.match(run('adminApprovalPanel(cases[0])'),/Admin Approved Payment Pending/);
  for(const status of ['PENDING','CANCELLED','AWAITING_VERIFICATION','FAILED','REFUNDED']){
    run(`cases[0].payment={status:'${status}'};cases[0].adminPaymentApproval={by:'admin'};cases[0].document_state='missing'`);
    assert.doesNotMatch(run('renderPendingCases()'),/SO-QUOTE/);
  }
  run("cases[0].payment.status='PAID'");
  assert.match(run('renderPendingCases()'),/SO-QUOTE/);
  run("cases[0].document_state='complete'");
  assert.doesNotMatch(run('renderPendingCases()'),/SO-QUOTE/);
});


test('Gazette pricing dropdown offers exactly with and without affidavit charges',()=>{
  const {run}=client();
  run(`me={id:'admin',role:'admin'};pricingSalesId='sales';pricingData={salespeople:[{id:'sales',name:'Sales',username:'sales',active:true}],overrides:[],prices:['With affidavit charges','Without affidavit charges'].map((name,index)=>({variant_id:'gazette-'+index,service_name:'Gazette',variant_name:name,price:50000+index*10000}))};`);
  let html=run('renderPricing()');
  assert.equal((html.match(/class="analytics-panel pricing-card"/g)||[]).length,1);
  for(const name of ['With affidavit charges','Without affidavit charges']) assert.ok(html.includes('>'+name+'</option>'));
  assert.doesNotMatch(html,/>Application<\/option>/);
  run("pricingVariants.set('Gazette','gazette-1')");html=run('renderPricing()');
  assert.match(html,/saveSalespersonPrice\(event,'gazette-1'\)/);assert.match(html,/value="600.00"/);
});


test('sales and admin share clear dashboard names and semantic metric icons with real counts',()=>{
  const {run}=client();
  run(`cases=[
    {id:'one',customer:{id:'customer-one',name:'Customer',mobile:'9876543210'},service:{name:'PAN'},variant:{name:'Application'},amounts:{total:100},status:'Document Review',payment_state:'paid',document_state:'complete'},
    {id:'two',customer:{id:'customer-one',name:'Customer',mobile:'9876543210'},service:{name:'PAN'},variant:{name:'Application'},amounts:{total:100},status:'Awaiting Documents',payment_state:'unpaid',document_state:'missing'},
    {id:'three',customer:{id:'customer-two',name:'Another Customer',mobile:'9876543211'},service:{name:'PAN'},variant:{name:'Application'},amounts:{total:100},status:'Closed',payment_state:'paid',document_state:'complete'}
  ];`);
  for(const role of ['sales','admin']) {
    run(`me={id:'staff',role:'${role}',name:'Test Staff',username:'staff'};view='dashboard';`);
    const html=run('renderDashboard()');assert.match(html,/<h1>Live Dashboard<\/h1>/);
    for(const symbol of ['upload','eye','check','people','person']) assert.ok(html.includes('data-metric-icon="'+symbol+'"'),symbol);
    for(const label of ['Active Requests','Pending Uploads','Under Review','Total Customers','Pending Payments','Completed Requests']) assert.ok(html.includes('>'+label+'</span>'),label);
    assert.match(html,/<strong>2<\/strong><span class="metric-label">Total Customers<\/span>/);
    assert.match(html,/<strong>1<\/strong><span class="metric-label">Under Review<\/span>/);
    assert.match(run('shell("")'),/>Live Dashboard<\/span>/);assert.doesNotMatch(run('shell("")'),/>Overview</);
  }
  assert.equal(run("navLabels.employees"),'Staff');assert.equal(run("navLabels.pricing"),'Service Pricing');
});


test('sales cannot open Storage and cash balance options are restricted to the branch sales account',async()=>{
  const {run}=client();
  run("me={id:'other-sales',role:'sales',name:'Sales Staff',username:'sales02',cashPaymentsAllowed:false};paymentData={metrics:{},payments:[]};");
  assert.doesNotMatch(run('shell("")'),/data-view="storage"/);
  assert.match(run('shell("")'),/<span>New Case<\/span>/);
  assert.doesNotMatch(run('shell("")'),/<span>New Request<\/span>/);
  assert.equal(run('cashPendingMetricCard()'),'');assert.equal(run('paymentTabs()'),'');
  assert.doesNotMatch(run('renderPayments()'),/Cash pending amount|Cash pending payments/);
  await run("setView('storage')");assert.notEqual(run('view'),'storage');
  run("me.cashPaymentsAllowed=true");assert.match(run('cashPendingMetricCard()'),/Cash pending amount/);assert.match(run('paymentTabs()'),/Cash pending payments/);
  run("me={id:'admin',role:'admin',name:'Admin',username:'admin01'}");assert.match(run('shell("")'),/data-view="storage"/);assert.match(run('paymentTabs()'),/Cash pending payments/);
});

test('moving checklist documents retains their values and saved order overrides section grouping',()=>{
  const {run}=client();
  run("checklistEditor={documents:[{label:'First',note:'Keep this note',when:{field:'Choice',equals:'Yes'},section:'Group A'},{label:'Second',multiple:true,section:'Group B'},{label:'Third',section:'Group A'}]};refreshChecklistRows=()=>{};");
  run('moveChecklistDocument(1,-1)');assert.equal(run('checklistEditor.documents[0].label'),'Second');
  run('moveChecklistDocument(1,1)');assert.equal(run('checklistEditor.documents[2].label'),'First');
  assert.equal(run('checklistEditor.documents[2].note'),'Keep this note');assert.equal(run('checklistEditor.documents[2].when.equals'),'Yes');assert.equal(run('checklistEditor.dirty'),true);
  const order=run('JSON.stringify(checklistEditor.documents)');run('moveChecklistDocument(0,-1);moveChecklistDocument(2,1)');assert.equal(run('JSON.stringify(checklistEditor.documents)'),order);
  run('checklistEditor.documents.forEach((d,index)=>d.checklistOrder=index)');
  const markup=run('groupedDocumentCards(checklistEditor.documents,d=>`<p>${d.label}</p>`)');
  assert.ok(markup.indexOf('>Second<')<markup.indexOf('>Third<'));assert.ok(markup.indexOf('>Third<')<markup.indexOf('>First<'));
});

test('document checklist offers a combined PDF and preserves separate preview and removal actions',()=>{
  const {run}=client();
  const html=run(`globalThis.location={origin:'https://example.test'};me={role:'backoffice'};documentChecklist({id:'case',ref:'SO-TEST',customer:{name:'Test'},variant:{documents:[{label:'Aadhaar Card'}]},details:{},compiledIds:['a','b'],status:'Assigned'},['a','b'].map((id,i)=>({id,doc_type:'Aadhaar Card',file_name:id+'.jpg',version:i+1,mime_type:'image/jpeg',download_url:'/api/documents/'+id+'/download'})))`);
  assert.equal((html.match(/combined=1/g)||[]).length,1);
  assert.equal((html.match(/previewDocument\('/g)||[]).length,2);
  assert.equal((html.match(/removeSavedDocument\('/g)||[]).length,2);
  assert.doesNotMatch(html,/Reuploaded document|>Download<\/a>/);
});
test('back office queue groups both approval decisions with ready cases without text separators',()=>{
  const {run}=client();
  run(`me={role:'backoffice'};view='queue';caseTable=()=>'';cases=['Admin Approved Payment Paid','Admin Approved Payment Pending','Ready for Assignment'].map((status,i)=>({status,document_state:'complete',payment_state:i===1?'unpaid':'paid',adminPaymentApproval:i<2?{by:'admin'}:null}))`);
  const html=run('renderQueue()');
  assert.match(html,/<strong>3<\/strong>/);
  assert.doesNotMatch(html,/<\/article>,/);
});

test('Passport and Domicile show a single update button per service with independent rates',()=>{
  const {run}=client();
  run(`me={role:'admin'};pricingSalesId='sales';pricingData={salespeople:[{id:'sales',name:'Sales',active:true,intakeVersion:'pro'}],overrides:[{sales_user_id:'sales',variant_id:'passport0',price:12345}],prices:['passport','domicile-certificate'].flatMap(slug=>(slug==='passport'?IntakeRules.bands:['Without affidavit charges','With affidavit charges']).map((name,i)=>({variant_id:slug+i,service_slug:slug,service_name:slug,variant_name:name,price:10000})))};`);
  const html=run('renderPricing()');
  assert.equal(html.match(/Update prices/g).length,2);
  assert.equal(html.match(/data-rate-id=/g).length,5);
  assert.match(html,/value="123.45"/);
  for(const label of ['Under 18','18 to 60','Above 60','Without affidavit charges','With affidavit charges'])assert.ok(html.includes(label+' (Rs.)'));
});
