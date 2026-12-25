// Prefer the active checklist. A clearly identified PAN can also be supplemental.
const rules = [
  [/aadhaar|aadhar|आधार कार्ड|uidai|unique identification authority|\b(?:xxxx|\d{4})[ -](?:xxxx|\d{4})[ -]\d{4}\b/i,/aadhaar|aadhar|आधार/i],
  [/passport|पासपोर्ट|पारपत्र|p<ind/i,/passport|पासपोर्ट/i],
  [/ration card|शिधापत्रिका|रेशन कार्ड|public distribution system/i,/ration card|शिधापत्रिका/i],
  [/form\s*(?:no\.?\s*)?16\b|income tax return|\bitr(?:[- ]?\d)?\b|आयकर विवरण/i,/form 16|\bitr\b/i],
  [/salary slip|pay\s*slip|salary statement|वेतन पावती|पगार पत्रक/i,/salary|pay slip/i],
  [/talathi|तलाठी/i,/talathi/i],
  [/school leaving|transfer certificate|शाळा सोडल्याचा/i,/school leaving/i],
  [/bonafide|बोनाफाईड/i,/bonafide/i],
  [/caste validity|जात वैधता/i,/caste validity record/i],
  [/caste certificate|जातीचा दाखला|जातीचे प्रमाणपत्र/i,/caste certificate/i],
  [/income certificate|उत्पन्नाचा दाखला|उत्पन्नाचे प्रमाणपत्र/i,/income certificate/i],
  [/residence certificate|रहिवासी दाखला/i,/residence certificate/i],
  [/electricity bill|महावितरण|वीज बिल|mahadiscom|msedcl/i,/electricity bill/i],
  [/bank passbook|pass\s*book|\bifsc\b|बँक पासबुक/i,/bank passbook/i],
  [/rent agreement|leave and licen[cs]e|भाडेकरार/i,/rent agreement/i],
  [/marriage certificate|certificate of marriage|विवाह नोंदणी/i,/marriage registration/i],
  [/wedding invitation|शुभविवाह|लग्नपत्रिका/i,/wedding invitation/i],
  [/death certificate|मृत्यू प्रमाणपत्र/i,/death certificate/i],
  [/birth certificate|certificate of birth|जन्म दाखला|जन्म प्रमाणपत्र/i,/birth certificate|date of birth proof/i],
  [/medical certificate|वैद्यकीय प्रमाणपत्र/i,/medical certificate/i],
  [/elector.s photo identity|voter id|मतदार ओळख/i,/voting card/i],
  [/partnership deed|भागीदारी करार/i,/partnership deed/i],
  [/property tax|मालमत्ता कर/i,/property tax/i],
  [/no objection certificate|ना हरकत प्रमाणपत्र/i,/\bnoc\b/i],
  [/form\s*15\s*a\b/i,/form 15a/i],
  [/affidavit|प्रतिज्ञापत्र/i,/affidavit/i],
  [/pension statement|निवृत्तिवेतन/i,/pension statement/i],
  [/gas passbook|gas connection|गॅस पासबुक/i,/gas passbook/i],
  [/consent letter|संमतीपत्र/i,/consent letter/i]
];
export function eligible(doc) {
  return !/live photo|लाइव्ह फोटो/i.test([doc.label,doc.displayLabel,doc.note].join(' '));
}
export const panLabel=/\bpan(?:\s*card)?\b|पॅन|पैन/i;
function panTarget(docs){
  const targets=docs.filter(d=>eligible(d)&&panLabel.test(d.label));
  if(!targets.length)return 'PAN Card';
  return targets.length===1?targets[0].label:'';
}
export function suggest(text,docs) {
  const cleaned=text.normalize('NFKC').replace(/\s+/g,' ').trim();
  const panNumber=/\b(?:[a-z][\s-]*){5}(?:\d[\s-]*){4}[a-z]\b/i;
  const financialRecord=/income tax return|form\s*16|salary slip|pay slip|\bitr[- ]?\d?\b/i.test(cleaned);
  // OCR often joins words, inserts punctuation, or splits the two headings.
  const compact=cleaned.toLowerCase().replace(/[^a-z0-9]/g,'').replaceAll('0','o');
  const cardTitle=/permanen[t7]acc[o0]untnum(?:ber|her|bercard)|permanentaccountno/.test(compact)
    || /स्थायी\s*(?:खाता|लेखा)/.test(cleaned);
  const department=/[i1]ncometaxdep(?:artment|t)/.test(compact) || /आयकर\s*विभाग/.test(cleaned);
  const government=/gov(?:ernment|t)ofindia/.test(compact) || /भारत\s*सरकार/.test(cleaned);
  const supporting=/father.?s?\s*name|date\s*of\s*birth|pan\s*application|digitally\s*signed/i.test(cleaned);
  if(!financialRecord && (cardTitle || (department && (government || supporting)) || panNumber.test(cleaned))){
    return panTarget(docs);
  }
  const matches=rules.filter(([pattern])=>pattern.test(cleaned));
  if(/\bpan[\s-]*card\b|पॅन कार्ड|पैन कार्ड/i.test(cleaned)) return matches.length || financialRecord?'':panTarget(docs);
  if(matches.length!==1) return '';
  const choices=docs.filter(doc=>eligible(doc)&&matches[0][1].test(doc.label));
  return choices.length===1 ? choices[0].label : '';
}
