// Audited against public official forms/service catalogues on 30 November 2026.
// Automatic means a connector exists; individual applications may still require
// a manual security check or fail when the government portal is unavailable.
const aaple='https://aaplesarkar.mahaonline.gov.in/en';
const revenueSource='https://aaplesarkar.mahaonline.gov.in/Controllers/TrackApplicationStatus/Service_SelectedDept?Sel_Dept=Revenue&strLang=1';
const portalService=(id,label,department)=>({id,label,department});
const certificate=(slug,name,options)=>({slug,name,provider:'aaplesarkar',mode:'automatic',portalUrl:aaple,sourceUrl:revenueSource,portalServices:options,note:'Use an application ID issued through Aaple Sarkar. Applications submitted on a different portal need a manual check.'});
const manual=(slug,name,portalUrl,note,sourceUrl=portalUrl)=>({slug,name,provider:'manual',mode:'manual',portalUrl,sourceUrl,note});
export const governmentServiceCatalog=Object.freeze([
  certificate('income-certificate','Income Certificate',[portalService('1251','Income Certificate','Revenue')]),
  certificate('domicile-certificate','Age Nationality & Domicile Certificate',[portalService('1253','Age Nationality and Domicile','Revenue')]),
  certificate('caste-certificate','Caste Certificate',[portalService('1284','Caste Certificate','Revenue')]),
  certificate('non-creamy-layer','Non-Creamy Layer Certificate',[portalService('1286','Non Creamy Layer','Revenue')]),
  {slug:'gazette',name:'Gazette',provider:'gazette',mode:'automatic',portalUrl:'https://egazzete.mahaonline.gov.in/Forms/CitizenApplicationStatus.aspx',sourceUrl:'https://dgps.maharashtra.gov.in/1120/ई-राजपत्र',note:'Applicant ID and registration number required. The live Gazette tracker timed out during testing; verify the first real lookup.'},
  {...certificate('police-clearance','Police Clearance Certificate',[portalService('3229','Character verification for a job','Home'),portalService('3231','Police clearance for travel abroad','Home')]),sourceUrl:'https://aaplesarkar.mahaonline.gov.in/Controllers/TrackApplicationStatus/Service_SelectedDept?Sel_Dept=Home&strLang=1',manualPortalUrl:'https://pcs.mahaonline.gov.in/'},
  {...certificate('shop-act','Shop Act Registration',[portalService('3580','Shop and Establishment Registration','Labour'),portalService('3512','Shop and Establishment Renewal','Labour'),portalService('9121','Shop and Establishment Change','Labour')]),sourceUrl:'https://aaplesarkar.mahaonline.gov.in/Controllers/TrackApplicationStatus/Service_SelectedDept?Sel_Dept=Labour&strLang=1',manualPortalUrl:'https://lms.mahaonline.gov.in/'},
  manual('udyam-aadhaar','Udyam Aadhaar Certificate','https://www.udyamregistration.gov.in/Udyam_Verify.aspx','The verification form requires CAPTCHA; Udyami login also requires OTP. Verification of an existing registration is not a pending-application progress tracker.'),
  manual('caste-validity','Caste Validity Certificate','https://cvc.barti.in/','BARTI directs new applications to this portal from 13 October 2026. Its new tracking flow needs separate validation; the legacy tracker requires CAPTCHA. Automatic checking is not enabled.','https://www.bartievalidity.maharashtra.gov.in/'),
  certificate('ews-certificate','EWS Certificate',[portalService('5846','EWS certificate for Maharashtra government','Revenue'),portalService('5848','EWS certificate for Central Government','Revenue'),portalService('5847','EWS self-declaration','Revenue')]),
  manual('food-license','Food License','https://foscos.fssai.gov.in/view-application','FoSCoS application tracking requires the application reference number and CAPTCHA.'),
  {slug:'passport',name:'Passport',provider:'passport',mode:'automatic',portalUrl:'https://www.passportindia.gov.in/psp/trackApplicationService',sourceUrl:'https://www.passportindia.gov.in/AppOnlineProject/pdf/Steps_to_Check_Application_Status.pdf',note:'Use the passport file number and applicant date of birth, not the application reference number.'},
  manual('voting-card','Voting Card','https://voters.eci.gov.in/home/track','The citizen portal uses a sign-in/security flow. Open the official tracker and record the checked status.','https://voters.eci.gov.in/'),
  manual('pan','PAN Card','https://tin.tin.proteantech.in/pantan/StatusTrack.html','Protean tracking requires reCAPTCHA. For UTIITSL applications use the UTIITSL tracking portal.', 'https://tin.tin.proteantech.in/pantan/StatusTrack.html'),
  manual('pf-assistance','PF Working (Provident Fund)','https://passbook.epfindia.gov.in/MemberPassBook/login','EPFO claim status requires member login and CAPTCHA. Passwords and OTPs are not used by this checker.'),
  {...certificate('ration-card','Ration Card',[portalService('1381','New Ration Card','FPDS'),portalService('1382','Correction of name','FPDS'),portalService('1383','Inclusion of names','FPDS'),portalService('1384','Removal of name','FPDS'),portalService('1385','Change of address','FPDS'),portalService('1386','Duplicate: damaged card','FPDS'),portalService('1387','Duplicate: lost card','FPDS')]),sourceUrl:'https://aaplesarkar.mahaonline.gov.in/Controllers/TrackApplicationStatus/Service_SelectedDept?Sel_Dept=FPDS&strLang=1',manualPortalUrl:'https://rcms.mahafood.gov.in/frmPublicLogin.aspx'}
].map(service=>Object.freeze({...service,reviewedAt:'2026-11-30',liveApplicationVerified:false})));

export function governmentService(slug) {
  return governmentServiceCatalog.find(service=>service.slug===slug) || {slug,name:'Other service',provider:'manual',mode:'manual',portalUrl:null,note:'An official automatic tracking route has not been verified for this service.',reviewedAt:'2026-11-30'};
}
export function trackingPortal(tracking) {
  const service=governmentService(tracking?.serviceSlug || tracking?.provider);
  return tracking?.provider==='manual' ? service.manualPortalUrl || service.portalUrl : service.portalUrl;
}
