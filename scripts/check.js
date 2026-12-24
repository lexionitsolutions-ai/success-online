import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import './generate-apps-script.js';
import './generate-supabase-schema.js';
import './vendor-pdfjs.js';
import './vendor-marathi.js';
import './generate-login-qr.js';
const customerCheck = spawnSync(process.execPath, ['--check','public-customers.js'], {stdio:'inherit'});
if(customerCheck.status) process.exit(customerCheck.status);
const customerTests = spawnSync(process.execPath, ['--test','tests/public-customers.test.js','tests/login-qr.test.js'], {stdio:'inherit',env:{...process.env,SMS_UNIQUE_AMOUNT:'false'}});
if(customerTests.status) process.exit(customerTests.status);
const required = ['public/brand.css','public/assets/brand/success-online-logo.png','public/assets/brand/success-online-mark.png','case-deletion.js','case-discounts.js','service-checklists.js','cash-payments.js','staff-performance.js','intake-uploads.js','pf-credentials.js','server.js','announcements.js','service-catalog.js','reuploads.js','public/index.html','public/app.js','public/intake-rules.js','public/downloads/income-certificate-form.pdf','public/downloads/caste-validity-information-form.pdf','public/downloads/ration-card-abc-dakhla.pdf','public/downloads/police-clearance-form.pdf','public/downloads/talathi-report-form.pdf','public/styles.css','public/mobile.css','public/dashboard.css','public/workspace.css','.env.example','google-apps-script/Code.gs','README.md'];
const missing = required.filter(f => !existsSync(f));
if (missing.length) {
  console.error('Missing files:', missing.join(', '));
  process.exit(1);
}
writeFileSync('public/script.js', readFileSync('public/app.js'));
for (const file of ['government-tracking-services.js','government-tracking.js','sms-checkouts.js','sms-auto-confirm.js','sms-observer.js','acceptance-tests.js','staff-accounts.js','case-quotes.js','service-options.js','branch-account.js','scripts/migrate-case-pricing.js','case-deletion.js','case-discounts.js','service-checklists.js','cash-payments.js','staff-performance.js','server.js','announcements.js','database.js','storage.js','initial-accounts.js','api/index.js','public/script.js','public/marathi-input.js','archive.js','operations-schema.js','payments.js','payment-batches.js','reuploads.js']) {
  const check = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (check.status) process.exit(check.status);
}
const test = spawnSync(process.execPath, ['--test','tests/government-tracking.test.js', 'tests/sms-unique-checkout.test.js', 'tests/sms-auto-confirm.test.js', 'tests/sms-observer.test.js', 'tests/acceptance-tests.test.js', 'tests/service-lifecycle.test.js', 'tests/case-quotes.test.js', 'tests/service-catalog-sync.test.js','tests/service-options.test.js','tests/service-checklists.test.js', 'tests/background-uploads.test.js', 'tests/shop-services.test.js', 'tests/marathi-input.test.js', 'tests/announcements.test.js', 'tests/income-rules.test.js','tests/compiled-pdf.test.js', 'tests/business.test.js', 'tests/staff-performance.test.js', 'tests/operations-schema.test.js', 'tests/api.test.js', 'tests/ui.test.js', 'tests/postgres.test.js', 'tests/initial-accounts.test.js','tests/payments.test.js','tests/payments-api.test.js','tests/cash-payments.test.js','tests/case-deletion.test.js','tests/payment-batches.test.js','tests/reuploads.test.js'], { stdio: 'inherit', env:{...process.env,SMS_UNIQUE_AMOUNT:'false'} });
process.exit(test.status);
