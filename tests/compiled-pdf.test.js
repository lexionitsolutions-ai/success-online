import test from 'node:test';
import assert from 'node:assert/strict';
import {suggest,eligible} from '../public/document-patterns.js';
import {createUploadBatch} from '../intake-uploads.js';
const docs=(...labels)=>labels.map(label=>({label,required:true}));
test('a document needs one applicable target, without guessing whose ID it is',()=>{
  const cards=docs('Applicant Aadhaar Card','Father Aadhaar Card','PAN Card','Old Passport');
  assert.equal(suggest('UIDAI',cards),'');
  assert.equal(suggest('Aadhaar card',cards.slice(1)),'Father Aadhaar Card');
  assert.equal(suggest('Aadhaar card and PAN card',cards),'');
  assert.equal(suggest('Permanent Account Number',cards),'PAN Card');
  assert.equal(suggest('P<IND',cards),'Old Passport');
  assert.equal(suggest('Passport',docs('PAN Card')),'');
  assert(!eligible({label:'Photo',displayLabel:'Live Photo'}));
});
test('Marathi and English evidence is grouped for the existing case upload manifest',()=>{
  const required=docs('Ration Card','Salary/Pay Slip / ITR / Form 16','Talathi Report');
  const manifest=['शिधापत्रिका','Form 16','पगार पत्रक','तलाठी अहवाल'].map((text,i)=>({
    key:String(i),docType:suggest(text,required),fileName:i+'.jpg',mimeType:'image/jpeg',size:100
  }));
  const batch=createUploadBatch(manifest,required,{},()=>true);
  assert.deepEqual(batch.files.map(f=>f.docType),[required[0].label,required[1].label,required[1].label,required[2].label]);
  assert.throws(()=>createUploadBatch(manifest.slice(0,3),required,{},()=>true));
});

test('PAN scans support spaced identifiers and bilingual headings without guessing the owner',()=>{
  const targets=docs('Owner PAN Card','Salary/Pay Slip / ITR / Form 16','Aadhaar Card');
  for(const text of ['ABCPD 1234 E','Income Tax Department GOVT. OF INDIA','स्थायी लेखा संख्या','Permanent Account No.','PAN-CARD']){
    assert.equal(suggest(text,targets),'Owner PAN Card');
  }
  assert.equal(suggest('Form 16 Permanent Account Number ABCPD1234E',targets),targets[1].label);
  assert.equal(suggest('ABCPD1234E',docs('Owner PAN Card','Firm PAN Card')),'');
});

test('clear PAN evidence survives OCR noise and a checklist without a PAN slot',()=>{
  const checklist=docs('Aadhaar Card','Any One Date of Birth Proof');
  assert.equal(suggest('GOVT. OF INDIA   1NC0ME TAX DEPARTMENT',checklist),'PAN Card');
  assert.equal(suggest('PermanentAccountNumberCard',checklist),'PAN Card');
  assert.equal(suggest('Income tax return PAN ABCPD1234E',checklist),'');
});
