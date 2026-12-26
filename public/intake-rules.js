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
  const withoutTalathiReport=details=>details['Ration card area']==='City' && details[available]==='No' && details[willing]==='No';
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
  return { matches, surcharge, withSurcharge, withoutTalathiReport, available, willing, addressProof, applyComputed, missingAnswerGroups, isMarathiName };
})();
