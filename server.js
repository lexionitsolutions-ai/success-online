import {sendReceipt} from './receipts.js';
import {planRoutes} from './app-plan.js';
import {combinedDocument,downloadGroups} from './document-downloads.js';
import {CHECKLIST_KEY,caseChecklist,checklistOverrides,withChecklist,createChecklistAdmin} from './service-checklists.js';
import {ensureIndependentPricing,isPublicCustomer,customerSession,publicCustomerRoute,customerContact,createCustomerDownloads,customerPricingOwner} from './public-customers.js';
import {DISCOUNT_KEY,ADDITIONAL_PAYMENT_KEY,validateAdditionalPayment,validateDiscount,discountedAmounts} from './case-discounts.js';
import {ACCEPTANCE_KEY,validAcceptanceToken,isAcceptanceCase} from './acceptance-tests.js';
import {createStaffAccounts} from './staff-accounts.js';
import {QUOTE_KEY,caseQuote,quoteVisible,quoteAmounts,quotedServices} from './case-quotes.js';
import {syncServiceOptions,ensureGazettePricingOptions} from './service-options.js';
import './public/intake-rules.js';
const { matches: matchesIntake } = globalThis.IntakeRules;
import http from 'node:http';
import { createHmac, randomBytes, scryptSync, timingSafeEqual, randomUUID } from 'node:crypto';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, dirname } from 'node:path';
import { createZip, safeFileName } from './archive.js';
import { loadEnvFile } from 'node:process';
import { createDatabase } from './database.js';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { AsyncLocalStorage } from 'node:async_hooks';
import { waitUntil } from '@vercel/functions';
import { storage, storageEnabled, signedDownload, signedPreview, readStorage, writeStorage, downloadFileLimit } from './storage.js';
import { serviceCatalog } from './service-catalog.js';
import { currentServiceForms, applyCurrentServiceForm } from './service-catalog-sync.js';
import { PF_PASSWORD_KEY, encryptPFPassword, decryptPFPassword, publicCaseDetails } from './pf-credentials.js';
import { INTAKE_UPLOADS, createUploadBatch, uploadBatchState, uploadManifestEntry } from './intake-uploads.js';
import { sheetHeaders, operationsRows } from './operations-schema.js';
import { createPayments, paymentSchema, paymentConfig, priceAmounts, incomeNoReportPrice } from './payments.js';
import {ingestSmsObservation,enrollSmsDevice} from './sms-observer.js';
import { correctionStatuses, reuploadState } from './reuploads.js';
import {announcementSchema, createAnnouncements} from './announcements.js';
import {staffPerformance} from './staff-performance.js';
import {cashAccount,cashSummary,CASH_SALES_ID} from './cash-payments.js';
import {deleteUnpaidCase,paymentBlocksDeletion} from './case-deletion.js';
import {GOVERNMENT_TRACKING_KEY,publicTracking,createGovernmentTracking} from './government-tracking.js';
import {governmentService} from './government-tracking-services.js';

if (existsSync('.env')) loadEnvFile('.env');

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-session-secret-change-me';
if (process.env.NODE_ENV === 'production' && (!process.env.SESSION_SECRET || SESSION_SECRET.length < 32)) throw new Error('Production requires SESSION_SECRET with at least 32 characters');
const APP_ORIGIN = process.env.APP_ORIGIN || `http://localhost:${PORT}`;
const DEMO_ROOT = process.env.STORAGE_PATH || (process.env.VERCEL ? join(tmpdir(), 'success-online') : './demo-integrations');
const RECEIVED_DOCUMENT_TYPE = 'Received Document';
if (!process.env.VERCEL) mkdirSync(DEMO_ROOT, { recursive: true });
export const db = createDatabase();
const { run } = db;
let activeServiceForms = new Map();
const one = async (...args) => applyCurrentServiceForm(await db.one(...args), activeServiceForms);
const all = async (...args) => (await db.all(...args)).map(row => applyCurrentServiceForm(row, activeServiceForms));
const deferredSheets = new AsyncLocalStorage();
const deferredCaseMirrors = new AsyncLocalStorage();
const sheetsContext = new AsyncLocalStorage();
const staffAccounts=createStaffAccounts({db,hashPassword});
const paymentSystem = createPayments({db, recomputeCase, scheduleCaseSync, send, body});
const customerDownloads=createCustomerDownloads({db,secret:SESSION_SECRET,caseRow,send,body,serveDocument:serveCustomerDocument});
const announcementSystem = createAnnouncements({db, send, body});
import {intakeForm,restoreEditedServices} from './service-editor.js';
let servicePrices = new Map();

const ADMIN_APPROVAL_KEY='_intakeAdminPaymentApproval';
const ADMIN_PENDING_STATUS='Admin Approved Payment Pending';
const ADMIN_PAID_STATUS='Admin Approved Payment Paid';
const ADMIN_PAID_KEY='_intakeAdminPaid';
const adminApproved=c=>!!json(c,'details_json',{})[ADMIN_APPROVAL_KEY]?.by;
const approvalSQL=(alias='cases')=>`${alias}.details_json LIKE '%"_intakeAdminPaymentApproval":%'`;
const statuses = [ADMIN_PENDING_STATUS,ADMIN_PAID_STATUS,'Draft','Awaiting Documents','Awaiting Payment','Ready for Assignment','Assigned','Document Review','Correction Required','Ready to Submit','Submitted to Official Portal','Under Government Review','Customer Action Required','Document Received','Approved','Rejected','Application Resubmitted','Delivered','Closed','Cancelled'];
const transitions = {
  [ADMIN_PENDING_STATUS]:['Assigned','Document Review','Cancelled'],
  [ADMIN_PAID_STATUS]:['Assigned','Document Review','Cancelled'],
  'Draft': ['Awaiting Documents','Awaiting Payment','Ready for Assignment','Cancelled'],
  'Awaiting Documents': ['Awaiting Payment','Ready for Assignment','Correction Required','Cancelled'],
  'Awaiting Payment': ['Ready for Assignment','Cancelled'],
  'Ready for Assignment': ['Assigned','Cancelled'],
  'Assigned': ['Document Review','Ready to Submit','Correction Required','Customer Action Required','Cancelled'],
  'Document Review': ['Ready to Submit','Correction Required','Customer Action Required','Cancelled'],
  'Correction Required': ['Awaiting Documents','Document Review','Ready to Submit','Cancelled'],
  'Ready to Submit': ['Submitted to Official Portal','Application Resubmitted','Correction Required','Customer Action Required','Cancelled'],
  'Submitted to Official Portal': ['Under Government Review','Customer Action Required','Document Received','Rejected','Correction Required','Cancelled'],
  'Under Government Review': ['Customer Action Required','Document Received','Rejected','Correction Required','Cancelled'],
  'Customer Action Required': ['Document Review','Ready to Submit','Under Government Review','Correction Required','Cancelled'],
  'Document Received': ['Correction Required','Rejected','Cancelled'],
  'Approved': ['Document Received','Delivered','Closed'],
  'Delivered': ['Closed','Customer Action Required'],
  'Rejected': ['Application Resubmitted','Correction Required'],
  'Application Resubmitted': ['Document Received','Rejected','Correction Required','Cancelled'],
  'Closed': [],
  'Cancelled': []
};

// Legacy Drive ID columns remain inert for compatibility with existing databases.
async function migrate() {
  await db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS app_records(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS customer_accounts(mobile TEXT PRIMARY KEY,user_id TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT UNIQUE, name TEXT, role TEXT, password_hash TEXT, active INTEGER, created_at TEXT);
    CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, name TEXT, mobile TEXT, email TEXT, address TEXT, created_by TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS services (id TEXT PRIMARY KEY, name TEXT, slug TEXT UNIQUE, active INTEGER, description TEXT, official_url TEXT, processing_period TEXT, admin_review_required INTEGER);
    CREATE TABLE IF NOT EXISTS variants (id TEXT PRIMARY KEY, service_id TEXT, name TEXT, service_charge INTEGER, official_fee INTEGER, tax_rate REAL, fields_json TEXT, documents_json TEXT, instructions TEXT, checklist_version INTEGER, active INTEGER);
    CREATE TABLE IF NOT EXISTS cases (id TEXT PRIMARY KEY, ref TEXT UNIQUE, customer_id TEXT, service_id TEXT, variant_id TEXT, sales_user_id TEXT, backoffice_user_id TEXT, status TEXT, priority TEXT, due_date TEXT, consent_version TEXT, consent_at TEXT, details_json TEXT, drive_customer_folder_id TEXT, drive_case_folder_id TEXT, document_state TEXT, payment_state TEXT, official_reference TEXT, follow_up_date TEXT, created_at TEXT, updated_at TEXT, submitted_at TEXT, completed_at TEXT);
    CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, case_id TEXT, doc_type TEXT, file_name TEXT, mime_type TEXT, size INTEGER, storage_path TEXT, drive_file_id TEXT, state TEXT, version INTEGER, created_at TEXT);
    CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, case_id TEXT, gateway TEXT, gateway_order_id TEXT, transaction_id TEXT, amount INTEGER, service_charge INTEGER, official_fee INTEGER, tax INTEGER, status TEXT, verified_at TEXT, created_at TEXT, UNIQUE(gateway_order_id));
    CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, case_id TEXT, actor_id TEXT, old_status TEXT, new_status TEXT, note TEXT, visibility TEXT, next_action TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, body TEXT, read_at TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS audit_logs (id TEXT PRIMARY KEY, actor_id TEXT, action TEXT, entity_type TEXT, entity_id TEXT, reason TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS sync_jobs (id TEXT PRIMARY KEY, type TEXT, entity_id TEXT, status TEXT, attempts INTEGER, last_error TEXT, created_at TEXT, updated_at TEXT, UNIQUE(type, entity_id));
    CREATE TABLE IF NOT EXISTS integration_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS upload_intents (id TEXT PRIMARY KEY, case_id TEXT, user_id TEXT, doc_type TEXT, file_name TEXT, mime_type TEXT, size INTEGER, storage_path TEXT, expires_at TEXT, completed_at TEXT);
  `.replace(db.cloud ? /PRAGMA journal_mode = WAL;/ : /$^/, ''));
  await db.exec(paymentSchema);
  await db.exec(announcementSchema);
}

function now() { return new Date().toISOString(); }
function id(prefix) { return `${prefix}_${randomUUID()}`; }
function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(password, salt, 32).toString('hex')}`;
}
function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(Buffer.from(hash, 'hex'), scryptSync(password, salt, 32));
}
const checklistAdmin=createChecklistAdmin({db:{one,all,run,cloud:db.cloud},send,body});
function json(row, key, fallback) { try { return JSON.parse(row?.[key] || ''); } catch { return fallback; } }
function publicUser(u) { return u && { id: u.id, username: isPublicCustomer(u)?'Customer':u.username, name: isPublicCustomer(u)?'Customer':u.name, role: isPublicCustomer(u)?'sales':u.role,publicCustomer:isPublicCustomer(u),cashPaymentsAllowed:cashAccount(u),discountsAllowed:cashAccount(u) }; }

async function seed() {
  if ((await one('SELECT id FROM users LIMIT 1'))) return;
  if (db.cloud || process.env.NODE_ENV === 'production') {
    const username = process.env.INITIAL_ADMIN_USERNAME;
    const password = process.env.INITIAL_ADMIN_PASSWORD;
    if (!username || !password || password.length < 8) throw new Error('Set INITIAL_ADMIN_USERNAME and INITIAL_ADMIN_PASSWORD (at least 8 characters) before database setup.');
    await run('INSERT INTO users VALUES ($id,$username,$name,$role,$password_hash,1,$created_at)', { $id: id('usr'), $username: username.toLowerCase(), $name: process.env.INITIAL_ADMIN_NAME || 'Administrator', $role:'admin', $password_hash:hashPassword(password), $created_at:now() });
    return;
  }
  const users = [
    ...Array.from({ length: 5 }, (_, i) => [`sales0${i + 1}`, `Sales ${i + 1}`, 'sales']),
    ...Array.from({ length: 2 }, (_, i) => [`backoffice0${i + 1}`, `Back Office ${i + 1}`, 'backoffice']),
    ...Array.from({ length: 2 }, (_, i) => [`admin0${i + 1}`, `Admin ${i + 1}`, 'admin'])
  ];
  for (const [username, name, role] of users) (await run('INSERT INTO users VALUES ($id,$username,$name,$role,$password_hash,1,$created_at)', { $id: id('usr'), $username: username, $name: name, $role: role, $password_hash: hashPassword('Demo@12345'), $created_at: now() }));
}

async function seedServiceCatalog() {
  // Preserve existing Shop Act case, upload and payment links when splitting the combined service.
  await run("UPDATE services SET slug='shop-act',name='Shop Act' WHERE slug='shop-act-udyam' AND NOT EXISTS (SELECT 1 FROM services WHERE slug='shop-act')");
  const activeSlugs = serviceCatalog.map(service => service.slug);
  await run(`UPDATE services SET active=0 WHERE slug NOT LIKE 'custom-%' AND slug NOT IN (${activeSlugs.map((_, i) => `$s${i}`).join(',')})`, Object.fromEntries(activeSlugs.map((slug, i) => [`$s${i}`, slug])));
  for (const service of serviceCatalog) {
    let serviceRow = (await one('SELECT * FROM services WHERE slug=$slug', { $slug: service.slug }));
    const serviceValues = {
      $name: service.name,
      $description: service.description,
      $url: service.officialUrl || '',
      $period: service.processingPeriod || 'Confirm at intake',
      $slug: service.slug
    };
    if (serviceRow) {
      (await run('UPDATE services SET name=$name,active=1,description=$description,official_url=$url,processing_period=$period,admin_review_required=1 WHERE id=$id', { $name: service.name, $description: service.description, $url: service.officialUrl || '', $period: service.processingPeriod || 'Confirm at intake', $id: serviceRow.id }));
    } else {
      const serviceId = id('svc');
      (await run('INSERT INTO services VALUES ($id,$name,$slug,1,$description,$url,$period,1)', { $id: serviceId, ...serviceValues }));
      serviceRow = { id: serviceId };
    }

    (await run('UPDATE variants SET active=0 WHERE service_id=$service_id', { $service_id: serviceRow.id }));
    const variantName = service.variant || 'Application';
    let variant = (await one('SELECT * FROM variants WHERE service_id=$service_id AND name=$name', { $service_id: serviceRow.id, $name: variantName }));
    const variantValues = {
      $service_charge: service.serviceCharge || 0,
      $official_fee: service.officialFee || 0,
      $tax_rate: service.taxRate || 0,
      $fields_json: JSON.stringify(service.fields || []),
      $documents_json: JSON.stringify(service.documents),
      $instructions: service.instructions || 'Required documents follow the client-provided checklist. Confirm current requirements and fees before submission.'
    };
    if (variant) {
    (await run('UPDATE variants SET service_charge=$service_charge,official_fee=$official_fee,tax_rate=$tax_rate,fields_json=$fields_json,documents_json=$documents_json,instructions=$instructions,active=1 WHERE id=$id', { ...variantValues, $id: variant.id }));
    } else {
      (await run('INSERT INTO variants VALUES ($id,$service_id,$name,$service_charge,$official_fee,$tax_rate,$fields_json,$documents_json,$instructions,1,1)', { $id: id('var'), $service_id: serviceRow.id, $name: variantName, ...variantValues }));
    }
  }
}

function prefix(obj) {
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [`$${k}`, v]));
}
async function nextCaseRef() {
  const y = new Date().getFullYear();
  if (db.cloud) {
    const row = await one(`INSERT INTO integration_settings(name,value) VALUES ($name,'1')
      ON CONFLICT(name) DO UPDATE SET value=(integration_settings.value::bigint+1)::text RETURNING value`, { $name:`CASE_REFERENCE_LAST_${y}` });
    return `SO-${y}-${String(row.value).padStart(6,'0')}`;
  }
  const row = (await one("SELECT MAX(CAST(substr(ref,9) AS INTEGER)) n FROM cases WHERE ref LIKE $p", { $p: `SO-${y}-%` }));
  const name = `CASE_REFERENCE_LAST_${y}`;
  const previous = Number((await one('SELECT value FROM integration_settings WHERE name=$name', { $name:name }))?.value || 0);
  const next = Math.max(previous, row?.n || 0) + 1;
  (await run('INSERT INTO integration_settings (name,value) VALUES ($name,$value) ON CONFLICT(name) DO UPDATE SET value=$value', { $name:name, $value:String(next) }));
  return `SO-${y}-${String(next).padStart(6, '0')}`;
}

function portalFor(req){
  if(req.url.startsWith('/api/customer/'))return 'customer';
  const portal=req.headers['x-portal'];
  if(portal==='customer'||portal==='staff')return portal;
  // Document links and browser downloads don't carry custom headers.
  try{if(/^\/customer\/?$/.test(new URL(req.headers.referer).pathname))return 'customer';}catch{}
  return null;
}
function sessionCookie(req,name){
  return (req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='))?.split('=')[1];
}
async function sessionFrom(req,portal=portalFor(req)) {
  const shared=sessionCookie(req,'so_session'),customer=sessionCookie(req,'so_customer');
  const useCustomer=portal==='customer'?!!customer:!portal&&!shared;
  const token=useCustomer?customer:shared;
  if (!token) return null;
  const parts=Buffer.from(token,'base64url').toString().split('|');
  if(![3,4].includes(parts.length)) return null;
  const [userId,expires]=parts,signature=parts.at(-1);
  if(!userId || !expires || !signature || !Number.isFinite(Number(expires)) || Number(expires)<Date.now()) return null;
  const row=await one("SELECT u.*,COALESCE(s.value,'0') session_version FROM users u LEFT JOIN integration_settings s ON s.name='STAFF_SESSION_' || u.id WHERE u.id=$id AND u.active=1",{$id:userId});
  if(!row || (parts.length===4 ? parts[2]!==row.session_version : row.session_version!=='0')) return null;
  const expected=createHmac('sha256',SESSION_SECRET).update(parts.slice(0,-1).join('|')).digest('hex');
  if(signature.length!==expected.length || !timingSafeEqual(Buffer.from(signature),Buffer.from(expected))) return null;
  if((useCustomer||portal==='customer')&&!isPublicCustomer(row))return null;
  if(portal==='staff'&&isPublicCustomer(row))return null;
  return customerSession(row) || null;
}
function send(res, status, data, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}
function redirect(res, location) {
  res.writeHead(302, { location });
  res.end();
}
async function updateEnv(name, value) {
  (await run('INSERT INTO integration_settings (name,value) VALUES ($name,$value) ON CONFLICT(name) DO UPDATE SET value=$value', { $name: name, $value: value }));
  process.env[name] = value;
}
function oauthConfig() {
  return {
    clientId: process.env.GOOGLE_OAUTH_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET || '',
    refreshToken: process.env.GOOGLE_OAUTH_REFRESH_TOKEN || '',
    redirectUri: `${APP_ORIGIN}/api/google/oauth/callback`
  };
}
function signedOAuthState(user) {
  const payload = Buffer.from(JSON.stringify({ userId: user.id, expires: Date.now() + 10 * 60_000 })).toString('base64url');
  const signature = createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function verifyOAuthState(state, user) {
  const [payload, signature] = String(state || '').split('.');
  if (!payload || !signature) return false;
  const expected = createHmac('sha256', SESSION_SECRET).update(payload).digest();
  const supplied = Buffer.from(signature, 'base64url');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.userId === user.id && data.expires > Date.now();
  } catch { return false; }
}
async function tokenRequest(params) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
    signal: sheetsContext.getStore()?.signal || AbortSignal.timeout(10000)
  });
  const result = await response.json();
  if (!response.ok) {
    if (params.grant_type === 'refresh_token' && result.error === 'invalid_grant') {
      (await updateEnv('GOOGLE_RECONNECT_REQUIRED', '1'));
      throw Object.assign(new Error('Google connection expired. An admin must reconnect Google Sheets from Business analytics, then retry reporting sync.'), { status: 409, code: 'GOOGLE_RECONNECT_REQUIRED' });
    }
    throw new Error(result.error_description || result.error || 'Google token request failed');
  }
  return result;
}
async function googleAccessToken() {
  const batch = sheetsContext.getStore();
  if (batch?.token) return batch.token;
  const config = oauthConfig();
  if (!config.clientId || !config.clientSecret || !config.refreshToken) throw new Error('Google Sheets OAuth is not connected');
  const token = await tokenRequest({ client_id: config.clientId, client_secret: config.clientSecret, refresh_token: config.refreshToken, grant_type: 'refresh_token' });
  if (process.env.GOOGLE_RECONNECT_REQUIRED === '1') (await updateEnv('GOOGLE_RECONNECT_REQUIRED', '0'));
  if (batch) batch.token = token.access_token;
  return token.access_token;
}
async function sheetsRequest(path, options = {}) {
  const token = await googleAccessToken();
  const response = await fetch(`https://sheets.googleapis.com${path}`, {
    ...options,
    signal: sheetsContext.getStore()?.signal || AbortSignal.timeout(10000),
    headers: { authorization: `Bearer ${token}`, ...(options.headers || {}) }
  });
  const text = await response.text();
  const result = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(result.error?.message || `Google Sheets request failed (${response.status})`);
  return result;
}
function spreadsheetId() { return process.env.GOOGLE_OPERATIONS_SPREADSHEET_ID || ''; }
function sheetSafe(value) { return String(value ?? '').replace(/^[=+\-@]/, "'$&"); }
function sheetRange(tab, range) { return encodeURIComponent(`'${tab}'!${range}`); }
async function ensureSheetsWorkbook({missingOnly=false} = {}) {
  const id = spreadsheetId();
  if (!id) throw new Error('GOOGLE_OPERATIONS_SPREADSHEET_ID is missing');
  const metadata = await sheetsRequest(`/v4/spreadsheets/${encodeURIComponent(id)}?fields=spreadsheetId,properties(title),sheets(properties(title))`);
  const existing = new Set((metadata.sheets || []).map(s => s.properties.title));
  const missing = Object.keys(sheetHeaders).filter(name => !existing.has(name));
  if (missing.length) {
    await sheetsRequest(`/v4/spreadsheets/${encodeURIComponent(id)}:batchUpdate`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requests: missing.map(title => ({ addSheet: { properties: { title } } })) })
    });
  }
  const headersToWrite = Object.entries(sheetHeaders).filter(([tab])=>!missingOnly || missing.includes(tab));
  if (headersToWrite.length) await sheetsRequest(`/v4/spreadsheets/${encodeURIComponent(id)}/values:batchUpdate`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ valueInputOption: 'RAW', data: headersToWrite.map(([tab, headers]) => ({ range: `'${tab}'!A1`, values: [headers] })) })
  });
  return { id: metadata.spreadsheetId, title: metadata.properties.title, tabs: Object.keys(sheetHeaders) };
}
async function upsertSheetRow(tab, key, values, keyColumn = 'A:A') {
  const id = spreadsheetId();
  const column = await sheetKeyColumn(tab,keyColumn);
  const keys = column.values?.[0] || [];
  const index = keys.findIndex(value => value === key);
  const row = index >= 1 ? index + 1 : keys.length + 1;
  await sheetsRequest(`/v4/spreadsheets/${encodeURIComponent(id)}/values/${sheetRange(tab, `A${row}`)}?valueInputOption=RAW`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ values: [values] })
  });
}
async function sheetKeyColumn(tab, keyColumn='A:A') {
  const path=`/v4/spreadsheets/${encodeURIComponent(spreadsheetId())}/values/${sheetRange(tab,keyColumn)}?majorDimension=COLUMNS`;
  try {return await sheetsRequest(path);}
  catch(error) {
    if (!/Unable to parse range/i.test(error.message)) throw error;
    await ensureSheetsWorkbook({missingOnly:true});
    return sheetsRequest(path);
  }
}
async function upsertSheetRows(tab, entries, keyColumn='A:A') {
  if (!entries.length) return;
  const column=await sheetKeyColumn(tab,keyColumn),keys=column.values?.[0] || [];
  const data=entries.map(([key,values])=>{
    let index=keys.findIndex(value=>value===key);
    if(index<1){index=Math.max(1,keys.length);keys[index]=key;}
    return {range:`'${tab}'!A${index+1}`,values:[values]};
  });
  await sheetsRequest(`/v4/spreadsheets/${encodeURIComponent(spreadsheetId())}/values:batchUpdate`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({valueInputOption:'RAW',data})});
}
async function syncCaseToGoogle(caseId) {
  if(isAcceptanceCase(await one('SELECT id,details_json FROM cases WHERE id=$id',{$id:caseId}),SESSION_SECRET)) return;
  const c=await caseRow(await one('SELECT * FROM cases WHERE id=$id',{$id:caseId}));
  const payments=await paymentSystem.list(caseId,{role:'admin'});
  const refunds=await all("SELECT payment_id,created_at FROM payment_attempts WHERE action='refund' AND payment_id IN (SELECT id FROM payments WHERE case_id=$id)",{$id:caseId});
  const rows=operationsRows(c,payments,refunds);
  await upsertSheetRow('All Workings',c.ref,rows.working);
  await upsertSheetRows('Cash Flow',rows.cash,'H:H');
}
let sheetsSyncChain = Promise.resolve();
async function queueSheetsSync(caseId) {
  if(isAcceptanceCase(await one('SELECT id,details_json FROM cases WHERE id=$id',{$id:caseId}),SESSION_SECRET)) return;
  (await run(`INSERT INTO sync_jobs VALUES ($id,'sheets',$entity,'pending',0,NULL,$n,$n) ON CONFLICT(type, entity_id) DO UPDATE SET status='pending', updated_at=$n`, { $id: id('sync'), $entity: caseId, $n: now() }));
  const deferred = deferredSheets.getStore();
  if (deferred) { deferred.add(caseId); return; }
  await performSheetsSync(caseId);
}
async function scheduleCaseSync(caseId) {
  if(isAcceptanceCase(await one('SELECT id,details_json FROM cases WHERE id=$id',{$id:caseId}),SESSION_SECRET)) return;
  if(process.env.SHEETS_MODE==='live') await queueSheetsSync(caseId);
  const pending=deferredCaseMirrors.getStore();
  if(pending) pending.add(caseId);
  else await syncCase(caseId);
}
async function performSheetsSync(caseId) {
  if(process.env.GOOGLE_RECONNECT_REQUIRED==='1' && storageEnabled()) {
    await run("UPDATE sync_jobs SET status='failed',attempts=attempts+1,last_error='GOOGLE_RECONNECT_REQUIRED',updated_at=$n WHERE type='sheets' AND entity_id=$entity",{$entity:caseId,$n:now()});
    return;
  }
  const sync = async () => {
    // Serialize workbook upserts across instances, outside payment transactions.
    if (db.cloud) await one('SELECT pg_advisory_xact_lock(73194201)');
    const job = await one("SELECT updated_at,status FROM sync_jobs WHERE type='sheets' AND entity_id=$entity",{$entity:caseId});
    if (!job || job.status === 'ok') return;
    try {
      await sheetsContext.run({signal:AbortSignal.timeout(25000)},()=>syncCaseToGoogle(caseId));
      (await run("UPDATE sync_jobs SET status='ok',attempts=attempts+1,last_error=NULL,updated_at=$n WHERE type='sheets' AND entity_id=$entity AND updated_at=$version", { $entity: caseId, $n: now(), $version:job.updated_at }));
    } catch (error) {
      (await run("UPDATE sync_jobs SET status='failed',attempts=attempts+1,last_error=$error,updated_at=$n WHERE type='sheets' AND entity_id=$entity AND updated_at=$version", { $entity: caseId, $error: error.message, $n: now(), $version:job.updated_at }));
      console.error(`Sheets sync failed for ${caseId}: ${error.message}`);
    }
  };
  sheetsSyncChain = sheetsSyncChain.catch(() => {}).then(() => db.cloud ? db.transaction(sync) : sync());
  await sheetsSyncChain;
}
async function body(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 14_000_000) throw Object.assign(new Error('Request exceeds upload limit'), { status: 413 });
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    const error = new Error('Invalid JSON body');
    error.status = 400;
    throw error;
  }
}
async function requireUser(req, res, roles) {
  const user = (await sessionFrom(req));
  if (!user) { send(res, 401, { error: 'Login required' }); return null; }
  if (roles && !roles.includes(user.role)) { send(res, 403, { error: 'Not allowed' }); return null; }
  return user;
}
function maskPhone(mobile) { return mobile ? mobile.replace(/\d(?=\d{4})/g, 'x') : ''; }
async function caseRow(c) {
  return (await caseRows([c]))[0];
}
async function caseRows(rows) {
  if (!rows.length) return [];
  const related = async (table, column, values, fields='*', condition='') => {
    const ids = [...new Set(values.filter(Boolean))];
    if (!ids.length) return [];
    const params = Object.fromEntries(ids.map((value,index)=>['$v'+index,value]));
    return all(`SELECT ${fields} FROM ${table} WHERE ${column} IN (${ids.map((_,index)=>'$v'+index).join(',')})${condition}`,params);
  };
  const [variants,customers,serviceRows,users,documents,payments,customPrices,cashAccounts,paymentHistory] = await Promise.all([
    related('variants','id',rows.map(c=>c.variant_id)),
    related('customers','id',rows.map(c=>c.customer_id),'id,name,mobile,email'),
    related('services','id',rows.map(c=>c.service_id),'id,name,slug'),
    related('users','id',rows.flatMap(c=>[c.sales_user_id,c.backoffice_user_id]),'id,username,name,role'),
    related('documents','case_id',rows.map(c=>c.id),'id,case_id,doc_type,file_name,mime_type,created_at'," AND state='uploaded' ORDER BY created_at DESC"),
    related('payments','case_id',rows.map(c=>c.id),'*'," AND gateway!='demo' ORDER BY created_at DESC"),
    related('salesperson_prices','sales_user_id',rows.map(c=>customerPricingOwner({id:c.sales_user_id}))),
    related('cash_accounts','case_id',rows.map(c=>c.id)),
    related('payments','case_id',rows.map(c=>c.id),'case_id,status,verified_at')
  ]);
  const customPriceMap = new Map(customPrices.map(p=>[p.sales_user_id + ':' + p.variant_id,p.price]));
  const byId = items => new Map(items.map(item=>[item.id,item]));
  const variantMap=byId(variants),customerMap=byId(customers),serviceMap=byId(serviceRows),userMap=byId(users);
  const have=new Map();
  for(const document of documents) {if(!have.has(document.case_id)) have.set(document.case_id,new Set());have.get(document.case_id).add(document.doc_type);}
  return rows.map(c=>{
    const variant=variantMap.get(c.variant_id),rawDetails=json(c,'details_json',{}),details=publicCaseDetails(rawDetails);
    const uploads=uploadBatchState(rawDetails,documents.filter(doc=>doc.case_id===c.id));
    const payment=payments.find(p=>p.case_id===c.id && ['PAID','verified','offline_approved'].includes(p.status)) || payments.find(p=>p.case_id===c.id);
    const requirements=caseChecklist(c,variant);
    const received=documents.find(doc=>doc.case_id===c.id && doc.doc_type===RECEIVED_DOCUMENT_TYPE);
    const deferred=deferredLabels(rawDetails,documents.filter(d=>d.case_id===c.id));
    const missing=(uploads && !uploads.complete) || requirements.some(d=>d.required && !deferred.includes(d.label) && matchesIntake(d.when, details, true) && !have.get(c.id)?.has(d.label) && !documents.some(x=>x.case_id===c.id && x.id===d.sourceId));
    const cashPlan=cashAccounts.find(a=>a.case_id===c.id);
    const cashPayment=cashSummary(cashPlan,payments.filter(p=>p.case_id===c.id));
    const pendingUploads=(rawDetails[INTAKE_UPLOADS]?.finalized===false ? rawDetails[INTAKE_UPLOADS].files.filter(file=>!file.documentId || !documents.some(doc=>doc.id===file.documentId)) : []).map(({key,docType,fileName})=>({key,docType,fileName}));
    return {...c,customerIntake:!!rawDetails._intakeCustomer,proIntake:rawDetails._intakeVersion==='pro',scanStatus:rawDetails[INTAKE_UPLOADS]?.scanStatus,compiledIds:rawDetails[INTAKE_UPLOADS]?.files.filter(f=>f.docType==='Other Documents').map(f=>f.documentId),publicCustomerContact:rawDetails._intakePublicCustomer || null,governmentTrackingCapability:governmentService(serviceMap.get(c.service_id)?.slug),governmentTracking:publicTracking(rawDetails[GOVERNMENT_TRACKING_KEY]),additionalPayment:rawDetails[ADDITIONAL_PAYMENT_KEY]?.amount || 0,adminPaymentApproval:rawDetails[ADMIN_APPROVAL_KEY] || (rawDetails[ADMIN_PAID_KEY]?.paymentId===payment?.id && payment?.status==='PAID' ? rawDetails[ADMIN_PAID_KEY] : null),discount:JSON.parse(c.details_json || '{}')[DISCOUNT_KEY]?.amount || 0,syntheticTest:isAcceptanceCase(c,SESSION_SECRET),pendingUploads,quote:quotedServices.includes(serviceMap.get(c.service_id)?.slug) ? caseQuote(c) : null,deletionAllowed:c.status!=='Deleted' && !paymentBlocksDeletion(c,paymentHistory.filter(p=>p.case_id===c.id)),uploads,cashPayment,cashReceipts:cashPayment?payments.filter(p=>p.case_id===c.id && (['cash','other_qr','balance_upi'].includes(p.gateway) || p.gateway==='direct_upi' && ['PAID','verified','offline_approved','REFUNDED'].includes(p.status))).map(p=>({id:p.id,amount:p.amount,method:p.gateway==='cash'?'Cash':p.gateway==='other_qr'?'Paid to Other QR':'UPI',status:p.status,created_at:p.created_at,verified_at:p.verified_at,utr:p.transaction_id})):[],details_json:JSON.stringify(details),payment_state:cashPayment ? cashPayment.releaseAllowed?'paid':cashPayment.processingAllowed?'partially_paid':'unpaid' : payment ? ['PAID','verified','offline_approved'].includes(payment.status) ? 'paid' : payment.status : 'unpaid',document_state:missing?'missing':'complete',customer:customerMap.get(c.customer_id),service:serviceMap.get(c.service_id),variant:{...variant,fields:json(variant,'fields_json',[]),documents:requirements},details,payment,received_document:['Closed','Delivered'].includes(c.status) && received && (!rawDetails._intakeCustomer || ['PAID','verified','offline_approved'].includes(payment?.status)) && (!cashPayment || cashPayment.releaseAllowed) ? publicDocument(received) : null,amounts:cashPlan?{serviceCharge:cashPlan.service_charge,officialFee:cashPlan.official_fee,tax:cashPlan.tax,total:cashPlan.total}:payment ? {serviceCharge:payment.service_charge,officialFee:payment.official_fee,tax:payment.tax,total:payment.amount} : discountedAmounts(caseQuote(c) ? quoteAmounts(caseQuote(c)) : amounts(variant,serviceMap.get(c.service_id)?.slug,customPriceMap.get(customerPricingOwner({id:c.sales_user_id}) + ':' + c.variant_id)),JSON.parse(c.details_json || '{}')),sales:publicUser(userMap.get(c.sales_user_id)),backoffice:publicUser(userMap.get(c.backoffice_user_id))};
  });
}
function amounts(v, serviceSlug, override) { const p=servicePrices.get(v.id);return priceAmounts(v,p?.price,p?.original,override,serviceSlug); }
async function caseDetailData(c, user) {
  const [item, documents, notes] = await Promise.all([
    caseRow(c),
    all('SELECT * FROM documents WHERE case_id=$id ORDER BY created_at', { $id:c.id }),
    all('SELECT n.*,u.name actor FROM notes n JOIN users u ON u.id=n.actor_id WHERE case_id=$id ORDER BY created_at', { $id:c.id })
  ]);
  item.governmentTracking=publicTracking(json(c,'details_json',{})[GOVERNMENT_TRACKING_KEY],user.role==='admin' || user.role==='backoffice' && c.backoffice_user_id===user.id);
  item.reupload = reuploadState(item, documents, notes);
  return { case:item, documents:documents.filter(d=>!(user.role==='sales' && d.doc_type===RECEIVED_DOCUMENT_TYPE && (item.cashPayment && !item.cashPayment.releaseAllowed || isPublicCustomer(user) && (item.payment_state!=='paid'||!['Closed','Delivered'].includes(c.status))))).map(publicDocument), notes:user.role==='sales' ? notes.filter(note=>note.visibility==='sales') : notes };
}
function analyticsPeriod(key) {
  const valid = new Set(['week','month','quarter','year','all']);
  const period = valid.has(key) ? key : 'month';
  const indiaOffset = 330 * 60000;
  const date = new Date(Date.now() + indiaOffset);
  if (period === 'week') date.setUTCDate(date.getUTCDate() - 6);
  if (period === 'month') date.setUTCDate(1);
  if (period === 'quarter') date.setUTCMonth(Math.floor(date.getUTCMonth() / 3) * 3, 1);
  if (period === 'year') date.setUTCMonth(0, 1);
  if (period === 'all') date.setUTCFullYear(2000, 0, 1);
  date.setUTCHours(0, 0, 0, 0);
  return { key: period, start: new Date(date.getTime() - indiaOffset).toISOString(), end: now(), group: ['week','month'].includes(period) ? 'day' : 'month' };
}
async function recomputeCase(id, {sync=true} = {}) {
  const c = (await one('SELECT * FROM cases WHERE id=$id' + (db.cloud ? ' FOR UPDATE' : ''), { $id: id }));
  if(!c || c.status==='Deleted') return;
  const [variant,docs,payments,cashPlan]=await Promise.all([
    one('SELECT id,documents_json FROM variants WHERE id=$id',{$id:c.variant_id}),
    all('SELECT * FROM documents WHERE case_id=$id AND state!=$state',{$id:id,$state:'replaced'}),
    all("SELECT * FROM payments WHERE case_id=$id AND gateway!='demo' ORDER BY created_at DESC",{$id:id}),
    one('SELECT * FROM cash_accounts WHERE case_id=$id',{$id:id})
  ]);
  const docsReq=caseChecklist(c,variant);
  const have = new Set(docs.map(d => d.doc_type));
  const details = json(c, 'details_json', {});
  const requiredDocs = docsReq.filter(d => d.required && matchesIntake(d.when, details, true));
  const uploads = uploadBatchState(details, docs);
  const deferred=deferredLabels(details,docs);
  const documentState = requiredDocs.every(d => have.has(d.label) || docs.some(x=>x.id===d.sourceId) || deferred.includes(d.label)) && (!uploads || uploads.complete) ? 'complete' : 'missing';
  const paid=payments.find(p=>['PAID','verified','offline_approved'].includes(p.status));
  const latest=payments.find(p=>p.gateway==='direct_upi');
  const cashState=cashSummary(cashPlan,payments);
  const paymentState = cashState ? cashState.releaseAllowed?'paid':cashState.processingAllowed?'partially_paid':'unpaid' : paid ? 'paid' : latest?.status || 'unpaid';
  let status = c.status;
  const quote=caseQuote(c);
  if(!adminApproved(c) && quote && !quote.amount && !['Cancelled','Deleted','Rejected','Correction Required'].includes(status)) status=quote.submittedAt ? 'Awaiting Back Office Review' : 'Awaiting Documents';
  if (!(quote && !quote.amount && !adminApproved(c)) && !['Assigned','Document Review','Correction Required','Ready to Submit','Submitted to Official Portal','Under Government Review','Customer Action Required','Document Received','Approved','Rejected','Application Resubmitted','Delivered','Closed','Cancelled'].includes(status)) {
    const ready=paid && json(c,'details_json',{})[ADMIN_PAID_KEY]?.paymentId===paid.id ? ADMIN_PAID_STATUS : 'Ready for Assignment';
    status = adminApproved(c) && paymentState!=='paid' ? ADMIN_PENDING_STATUS : documentState === 'complete' && (paymentState === 'paid' || cashState?.processingAllowed) ? ready : documentState === 'missing' ? 'Awaiting Documents' : quote?.amount ? 'Awaiting Quoted Payment' : 'Awaiting Payment';
  }
  (await run('UPDATE cases SET document_state=$d,payment_state=$p,status=$s,updated_at=$u WHERE id=$id', { $d: documentState, $p: paymentState, $s: status, $u: now(), $id: id }));
  if(['Closed','Delivered'].includes(c.status)&&paymentState==='paid'&&c.payment_state!=='paid'){
    await run("INSERT INTO notifications VALUES ($id,$user,'Ready to download',$body,NULL,$at) ON CONFLICT(id) DO NOTHING",{$id:'release_'+id,$user:c.sales_user_id,$body:JSON.stringify({caseId:id,ref:c.ref,status:'Closed'}),$at:now()});
  }
  if (sync) await syncCase(id);
}
function canSee(user, c) { return c.status!=='Deleted' && (user.role === 'admin' || user.role === 'backoffice' || c.sales_user_id === user.id); }
// Check payment records rather than the cached case state, including after refunds.
const paidCaseSQL = (alias = 'cases',includeAcceptance=false) => `(EXISTS (SELECT 1 FROM payments paid WHERE paid.case_id=${alias}.id AND paid.status IN ('PAID','verified','offline_approved') AND ${includeAcceptance ? "paid.gateway!='demo'" : "paid.gateway NOT IN ('demo','acceptance_test')"}) OR (${alias}.sales_user_id='${CASH_SALES_ID}' AND EXISTS (SELECT 1 FROM cash_accounts ca JOIN users cu ON cu.id=${alias}.sales_user_id WHERE ca.case_id=${alias}.id AND cu.role='sales') AND EXISTS (SELECT 1 FROM payments cp WHERE cp.case_id=${alias}.id AND cp.gateway='cash' AND cp.status='AWAITING_VERIFICATION' AND cp.amount>0)))`;
async function staffCanReadCase(user, c) {
  return user.role === 'admin' || adminApproved(c) || quoteVisible(c) || user.role === 'sales' || !!(await one(`SELECT id FROM cases WHERE id=$id AND ${paidCaseSQL('cases',true)}`, {$id:c.id}));
}
async function notifyCaseUpdate(c, actor, title, status = c.status) {
  const recipients = await all("SELECT id FROM users WHERE active=1 AND id!=$actor AND (id=$sales OR ($visible=1 AND (role='admin' OR id=$backoffice OR (role='backoffice' AND $unassigned=1 AND $ready=1))))",{$visible:(adminApproved(c) || quoteVisible(c) || ['paid','partially_paid'].includes(c.payment_state) && c.document_state === 'complete') ? 1 : 0,$actor:actor.id,$sales:c.sales_user_id,$backoffice:c.backoffice_user_id || '',$unassigned:c.backoffice_user_id ? 0 : 1,$ready:[ADMIN_PENDING_STATUS,'Ready for Assignment','Awaiting Back Office Review'].includes(status) ? 1 : 0});
  for (const recipient of recipients) await run('INSERT INTO notifications VALUES ($id,$user,$title,$body,NULL,$at)',{$id:id('notice'),$user:recipient.id,$title:title,$body:JSON.stringify({caseId:c.id,ref:c.ref,status,actor:actor.name}),$at:now()});
}
function publicDocument(document) {
  const { storage_path, drive_file_id, ...visible } = document;
  return { ...visible, download_url: `/api/documents/${encodeURIComponent(document.id)}/download` };
}
async function syncCase(caseId) {
  if(isAcceptanceCase(await one('SELECT id,details_json FROM cases WHERE id=$id',{$id:caseId}),SESSION_SECRET)) return;
  if (process.env.VERCEL) {
    if (process.env.SHEETS_MODE === 'live') await queueSheetsSync(caseId);
    return;
  }
  const c = (await caseRow((await one('SELECT * FROM cases WHERE id=$id', { $id: caseId }))));
  const safe = v => String(v ?? '').replace(/^[=+\-@]/, "'$&");
  const row = { missingDocuments: (await missingDocuments(c)), caseId: c.ref, customer: safe(c.customer.name), phone: maskPhone(c.customer.mobile), service: c.service.name, status: c.status, payment: c.payment_state, documents: c.document_state, sales: c.sales.name, backoffice: c.backoffice?.name || '', updated: c.updated_at };
  const file = join(DEMO_ROOT, 'Success Online Operations.json');
  const data = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { allCases: {}, cashflow: [], syncLog: [] };
  data.allCases[c.ref] = row;
  data.payments ||= {};
  for(const p of await paymentSystem.list(caseId,{role:'admin'})) data.payments[p.id]=p;
  data.cashflow = Object.values(data.payments).filter(p=>p.status==='PAID');
  data.documents ||= {};
  data.documents[c.ref] = (await all('SELECT id,doc_type,file_name,mime_type,size,state,version,created_at FROM documents WHERE case_id=$id', { $id: caseId }));
  data.syncLog.push({ at: now(), type: 'case', key: c.ref, status: 'ok' });
  writeFileSync(file, JSON.stringify(data, null, 2));
  if (process.env.SHEETS_MODE === 'live') (await queueSheetsSync(caseId));
  else (await run(`INSERT INTO sync_jobs VALUES ($id,'sheets',$entity,'ok',1,NULL,$n,$n) ON CONFLICT(type, entity_id) DO UPDATE SET status='ok', attempts=attempts+1, updated_at=$n`, { $id: id('sync'), $entity: caseId, $n: now() }));
}

async function readDocument(document) {
  if (document.storage_path?.startsWith('supabase://')) return readStorage(document.storage_path.slice(11));
  const path = resolve(document.storage_path || '');
  if (!path.startsWith(resolve(DEMO_ROOT) + '/') && !path.startsWith(resolve(DEMO_ROOT) + '\\')) throw Object.assign(new Error('Invalid document path'), { status: 403 });
  if (!existsSync(path)) throw Object.assign(new Error('Document file is missing'), { status: 404 });
  return readFileSync(path);
}
function deferredLabels(details,documents) {
  const batch=details[INTAKE_UPLOADS];
  if(!batch?.deferred || !batch.files.some(f=>f.docType==='Other Documents' && documents.some(d=>d.id===f.documentId)))return [];
  return batch.deferred;
}
async function missingDocuments(c) {
  const requirements = caseChecklist(c,await one('SELECT id,documents_json FROM variants WHERE id=$id', { $id: c.variant_id }));
  const details = json(c, 'details_json', {});
  const active=await all("SELECT id,doc_type FROM documents WHERE case_id=$id AND state='uploaded'",{$id:c.id});
  const have=new Set(active.map(d=>d.doc_type));
  const deferred=deferredLabels(details,active);
  return requirements.filter(d => d.required && !deferred.includes(d.label) && matchesIntake(d.when, details, true) && !have.has(d.label) && !active.some(x=>x.id===d.sourceId)).map(d => d.label);
}
async function recordIntakeUpload(c, metadata, documentId) {
  if (!metadata.uploadKey) return;
  const details = json(c,'details_json',{});
  const file = uploadManifestEntry(details,metadata.uploadKey,metadata);
  file.documentId = documentId;
  c.details_json = JSON.stringify(details);
  await run('UPDATE cases SET details_json=$details WHERE id=$id',{$details:c.details_json,$id:c.id});
}
async function documentGate(c, res) {
  const batch = uploadBatchState(json(c,'details_json',{}), await all("SELECT id,state FROM documents WHERE case_id=$id AND state='uploaded'",{$id:c.id}));
  if (batch && !batch.complete) {send(res,409,{error:'All selected documents must finish uploading before this case can proceed.'});return false;}
  const pending = await one('SELECT id FROM upload_intents WHERE case_id=$id AND completed_at IS NULL AND expires_at>$at LIMIT 1', { $id:c.id, $at:now() });
  if (pending) { send(res,409,{error:'Wait for all pending document uploads to finish before proceeding.'}); return false; }
  const missing = (await missingDocuments(c));
  if (!missing.length) return true;
  send(res, 409, { error: `Upload required documents before proceeding: ${missing.join(', ')}`, missingDocuments: missing });
  return false;
}
async function processingGate(c,res) {
  if(adminApproved(c)) return true;
  if((await paymentSystem.cash.summary(c.id))?.processingAllowed) return true;
  const paid=await one("SELECT id FROM payments WHERE case_id=$id AND status IN ('PAID','verified','offline_approved') AND gateway!='demo' AND (gateway!='acceptance_test' OR $test=1)",{$id:c.id,$test:isAcceptanceCase(c,SESSION_SECRET)?1:0});
  if(paid) return true;
  send(res,409,{error:'Payment must be received and verified before back-office processing'});return false;
}
async function serveCustomerDocument(res,document) {
  if(document.storage_path?.startsWith('supabase://')) return redirect(res,await signedDownload(document.storage_path.slice(11),document.file_name));
  const content=await readDocument(document);
  res.writeHead(200,{'content-type':document.mime_type || 'application/octet-stream','content-length':content.length,'content-disposition':`attachment; filename="document${extname(document.file_name)}"; filename*=UTF-8''${encodeURIComponent(document.file_name)}`});
  res.end(content);
}
const plan=planRoutes({db,body,send,sessionFrom,hashPassword,verifyPassword,secret:SESSION_SECRET,origin:APP_ORIGIN,upsertSheetRow,upsertSheetRows});
async function routeApi(req, res, url) {
  const accountRoute=url.pathname.match(/^\/api\/customer\/(challenge|register|login|reset|profile)$/);
  if(accountRoute && req.method==='POST')return plan.auth(req,res,accountRoute[1]);
  if(url.pathname.startsWith('/api/public/documents') && await customerDownloads.handle(req,res,url,await sessionFrom(req))) return;
  if(url.pathname==='/api/sms-observer/pair') {
    if(req.method!=='POST')return send(res,405,{error:'Method not allowed'});
    return send(res,200,await enrollSmsDevice(req,db));
  }
  if(url.pathname==='/api/sms-observer/events') {
    if(req.method!=='POST') return send(res,405,{error:'Method not allowed'});
    const result=await ingestSmsObservation(req,db,paymentConfig());
    if(result.observationId) {
      const observation=await one('SELECT rrn FROM sms_payment_observations WHERE id=$id',{$id:result.observationId});
      if(observation)await paymentSystem.autoConfirmSms(observation.rrn);
    }
    return send(res,200,result);
  }
  if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true });
  if (req.method === 'POST' && url.pathname === '/api/public/session') {
    const current = await sessionFrom(req,'customer');
    if (current) return send(res,200,{user:publicUser(current)});
    // Database-backed limits work across serverless instances. Do not trust a client-supplied IP locally.
    const ip = process.env.VERCEL ? req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress : req.socket?.remoteAddress;
    const key = 'PUBLIC_SESSION_LIMIT_'+createHmac('sha256',SESSION_SECRET).update(String(ip)+'|'+Math.floor(Date.now()/3600000)).digest('hex');
    if(db.cloud) await one('SELECT pg_advisory_xact_lock(hashtext($key))',{$key:key});
    const count = await one('SELECT value FROM integration_settings WHERE name=$name',{$name:key});
    if (Number(count?.value || 0)>=10) return send(res,429,{error:'Too many new customer sessions. Please try again later.'});
    await run("INSERT INTO integration_settings(name,value) VALUES ($name,'1') ON CONFLICT(name) DO UPDATE SET value=$value",{$name:key,$value:String(Number(count?.value || 0)+1)});
    const guest={id:id('guest'),username:'customer_'+randomUUID(),name:'Customer',role:'customer'};
    await run('INSERT INTO users VALUES ($id,$username,$name,$role,$hash,1,$at)',{...prefix(guest),$hash:hashPassword(randomBytes(32).toString('hex')),$at:now()});
    const payload=`${guest.id}|${Date.now()+30*24*60*60*1000}|0`;
    const token=Buffer.from(`${payload}|${createHmac('sha256',SESSION_SECRET).update(payload).digest('hex')}`).toString('base64url');
    return send(res,201,{user:publicUser(guest)},{'set-cookie':`so_customer=${token}; HttpOnly; SameSite=Lax; Max-Age=2592000; Path=/${APP_ORIGIN.startsWith('https:')?'; Secure':''}`});
  }
  if (req.method === 'POST' && url.pathname === '/api/login') return body(req).then(async b => {
    const u = (await one("SELECT u.*,COALESCE(s.value,'0') session_version FROM users u LEFT JOIN integration_settings s ON s.name='STAFF_SESSION_' || u.id WHERE u.username=$u AND u.active=1", { $u: b.username }));
    if (!u || isPublicCustomer(u) || !verifyPassword(b.password || '', u.password_hash)) return send(res, 401, { error: 'Invalid credentials' });
    const payload = `${u.id}|${Date.now() + 8 * 60 * 60 * 1000}|${u.session_version}`;
    const token = Buffer.from(`${payload}|${createHmac('sha256', SESSION_SECRET).update(payload).digest('hex')}`).toString('base64url');
    send(res, 200, { user: publicUser(u) }, { 'set-cookie': `so_session=${token}; HttpOnly; SameSite=Lax; Max-Age=28800; Path=/${APP_ORIGIN.startsWith('https:') ? '; Secure' : ''}` });
  });
  if(req.method==='POST'&&url.pathname==='/api/logout'){
    const customer=portalFor(req)==='customer'||(!portalFor(req)&&!sessionCookie(req,'so_session'));
    const clear=[(customer?'so_customer':'so_session')+'=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax'];
    // Retire a pre-split customer cookie without touching a staff login.
    if(customer&&sessionCookie(req,'so_session')&&!await sessionFrom(req,'staff'))
      clear.push('so_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax');
    return send(res,200,{ok:true},{'set-cookie':clear});
  }
  const user = (await requireUser(req, res));
  if (!user) return;
  if (isPublicCustomer(user) && !publicCustomerRoute(req.method,url.pathname)) return send(res,403,{error:'This action is available only to staff.'});
  if(url.pathname==='/api/visits')return plan.register(req,res,user);
  if (await checklistAdmin.handle(req,res,url,user)) return;
  if (await announcementSystem.handle(req,res,url,user)) return;
  if (req.method === 'GET' && url.pathname === '/api/notifications') {
    const rows = await all('SELECT * FROM notifications WHERE user_id=$user AND read_at IS NULL ORDER BY created_at DESC LIMIT 500',{$user:user.id});
    return send(res,200,{notifications:rows.map(row=>{let data={};try {data=JSON.parse(row.body);} catch {}return {id:row.id,title:row.title,...data,createdAt:row.created_at};})});
  }
  if (req.method === 'POST' && url.pathname === '/api/notifications/read') {
    const b = await body(req);
    if (!Array.isArray(b.ids) || b.ids.length>500 || b.ids.some(id=>typeof id!=='string')) return send(res,400,{error:'Choose valid notifications'});
    const ids = [...new Set(b.ids)];
    if (ids.length) await run(`UPDATE notifications SET read_at=$at WHERE user_id=$user AND read_at IS NULL AND id IN (${ids.map((_,index)=>`$notice${index}`).join(',')})`,{$at:now(),$user:user.id,...Object.fromEntries(ids.map((noticeId,index)=>[`$notice${index}`,noticeId]))});
    return send(res,200,{ok:true});
  }
  if(req.method==='GET' && url.pathname==='/api/workspace/documents') {
    const page=Math.max(1,Math.min(100000,Number(url.searchParams.get('page')) || 1));
    if(!Number.isInteger(page)) return send(res,400,{error:'Choose a valid page.'});
    const q=String(url.searchParams.get('q') || '').trim().slice(0,140),kind=url.searchParams.get('kind') || '';
    if(!['','pdf','image','other'].includes(kind)) return send(res,400,{error:'Choose a valid file type.'});
    const review="(c.status NOT IN ('Deleted','Cancelled') AND c.details_json LIKE '%\"_intakeQuote\"%' AND c.details_json LIKE '%\"submittedAt\":%')";
    const roleScope=user.role==='admin' ? '1=1' : user.role==='sales' ? 'c.sales_user_id=$user' : `(${paidCaseSQL('c',true)} OR ${approvalSQL('c')} OR ${review})${user.role==='backoffice' ? ' AND (c.backoffice_user_id=$user OR c.backoffice_user_id IS NULL)' : ''}`;
    const released="(d.doc_type!='Received Document' OR ($sales=0 OR (c.status IN ('Closed','Delivered') AND NOT EXISTS (SELECT 1 FROM cash_accounts ca WHERE ca.case_id=c.id AND ca.total>(SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p.case_id=c.id AND p.gateway!='demo' AND p.status IN ('PAID','verified','offline_approved'))))))";
    const scope=`c.status!='Deleted' AND (${roleScope}) AND ${released}`;
    const type=kind==='pdf' ? " AND d.mime_type='application/pdf'" : kind==='image' ? " AND d.mime_type LIKE 'image/%'" : kind==='other' ? " AND d.mime_type!='application/pdf' AND d.mime_type NOT LIKE 'image/%'" : '';
    const search=q ? ' AND (LOWER(d.file_name) LIKE $q OR LOWER(d.doc_type) LIKE $q OR LOWER(c.ref) LIKE $q OR LOWER(cu.name) LIKE $q OR LOWER(s.name) LIKE $q)' : '';
    const args={$sales:user.role==='sales'?1:0,...(user.role!=='admin'?{$user:user.id}:{}),...(q?{$q:'%'+q.toLowerCase()+'%'}:{})};
    const joins='FROM documents d JOIN cases c ON c.id=d.case_id JOIN customers cu ON cu.id=c.customer_id JOIN services s ON s.id=c.service_id';
    const active=`${scope} AND d.state!='replaced'${type}${search}`;
    const [summary,types,count,rows]=await Promise.all([
      one(`SELECT COUNT(*) files,COALESCE(SUM(d.size),0) bytes,COUNT(DISTINCT d.case_id) cases FROM documents d JOIN cases c ON c.id=d.case_id WHERE ${scope}`,Object.fromEntries(Object.entries(args).filter(([key])=>key!=='$q'))),
      all(`SELECT CASE WHEN d.mime_type='application/pdf' THEN 'PDF' WHEN d.mime_type LIKE 'image/%' THEN 'Images' ELSE 'Other' END kind,COUNT(*) files,COALESCE(SUM(d.size),0) bytes FROM documents d JOIN cases c ON c.id=d.case_id WHERE ${scope} GROUP BY CASE WHEN d.mime_type='application/pdf' THEN 'PDF' WHEN d.mime_type LIKE 'image/%' THEN 'Images' ELSE 'Other' END`,Object.fromEntries(Object.entries(args).filter(([key])=>key!=='$q'))),
      one(`SELECT COUNT(*) total ${joins} WHERE ${active}`,args),
      all(`SELECT d.id,d.case_id,d.doc_type,d.file_name,d.mime_type,d.size,d.version,d.created_at,c.ref,cu.name customer_name,s.name service_name ${joins} WHERE ${active} ORDER BY d.created_at DESC,d.id DESC LIMIT 30 OFFSET $offset`,{...args,$offset:(page-1)*30})
    ]);
    return send(res,200,{summary,types,total:Number(count.total),page,documents:rows.map(d=>({...d,download_url:`/api/documents/${encodeURIComponent(d.id)}/download`}))});
  }
  const documentMatch = url.pathname.match(/^\/api\/documents\/([^/]+)\/(download|preview|view)$/);
  if (req.method === 'GET' && documentMatch) {
    const preview = documentMatch[2] !== 'download';
    const document = (await one('SELECT * FROM documents WHERE id=$id AND state!=$state', { $id: documentMatch[1], $state: 'replaced' }));
    if (!document) return send(res, 404, { error: 'Document not found' });
    const c = (await one('SELECT * FROM cases WHERE id=$id', { $id: document.case_id }));
    if (!c || c.status==='Deleted' || !canSee(user, c)) return send(res, c && c.status!=='Deleted' ? 403 : 404, { error: c && c.status!=='Deleted' ? 'Not allowed' : 'Not found' });
    if (!(await staffCanReadCase(user,c))) return send(res,403,{error:'Payment must be confirmed before this case is visible to back office or admin.'});
    if(user.role==='sales' && document.doc_type===RECEIVED_DOCUMENT_TYPE) {
      const cashState=await paymentSystem.cash.summary(c.id);
      if(cashState && !cashState.releaseAllowed || isPublicCustomer(user) && (await caseRow(c)).payment_state!=='paid') return send(res,403,{error:'Pay the pending amount and wait for admin confirmation to receive the document.'});
    }
    if (document.doc_type === RECEIVED_DOCUMENT_TYPE && user.role === 'sales' && !['Closed','Delivered'].includes(c.status)) {
      return send(res, 403, { error: 'The received document has not been submitted yet' });
    }
    if (!preview && url.searchParams.get('combined')==='1' && !['Other Documents',RECEIVED_DOCUMENT_TYPE].includes(document.doc_type)) {
      const pages=await all("SELECT * FROM documents WHERE case_id=$case AND doc_type=$type AND state='uploaded' ORDER BY created_at,version,id",{$case:c.id,$type:document.doc_type});
      if(pages.length>1){
        if(pages.reduce((n,d)=>n+Number(d.size),0)>(storageEnabled()?downloadFileLimit():200_000_000))return send(res,413,{error:'Combined document too large. Download pages individually from Preview.'});
        let file;
        try {file=await combinedDocument(pages,readDocument);}
        catch {return send(res,422,{error:'Unable to combine these pages. Download individual originals from Preview.'});}
        if(storageEnabled()){
          const path='downloads/'+randomUUID()+'/'+file.file_name;
          await writeStorage(path,file.data,'application/pdf');
          return redirect(res,await signedDownload(path,file.file_name));
        }
        res.writeHead(200,{'content-type':'application/pdf','content-length':file.data.length,'content-disposition':`attachment; filename="document.pdf"; filename*=UTF-8''${encodeURIComponent(file.file_name)}`});
        return res.end(file.data);
      }
    }
    if (preview && !['image/jpeg','image/png','application/pdf'].includes(document.mime_type)) return send(res,415,{error:'Preview supports JPG, PNG, and PDF documents'});
    const previewResult = url => documentMatch[2] === 'preview' ? send(res,200,{url,mimeType:document.mime_type,fileName:document.file_name}) : redirect(res,url);
    if (document.storage_path?.startsWith('supabase://')) return preview ? previewResult(await signedPreview(document.storage_path.slice(11))) : redirect(res, await signedDownload(document.storage_path.slice(11), document.file_name));
    if (documentMatch[2] === 'preview' && !process.env.VERCEL) return previewResult(`/api/documents/${encodeURIComponent(document.id)}/view`);
    const content = await readDocument(document);
    if (process.env.VERCEL && storageEnabled()) {
      const path = `downloads/${randomUUID()}/${safeFileName(document.file_name)}`;
      await writeStorage(path,content,document.mime_type);
      return preview ? previewResult(await signedPreview(path)) : redirect(res,await signedDownload(path,document.file_name));
    }
    res.writeHead(200, {
      'content-type': document.mime_type || 'application/octet-stream',
      'content-length': content.length,
      'content-disposition': `${preview ? 'inline' : 'attachment'}; filename="document${extname(document.file_name)}"; filename*=UTF-8''${encodeURIComponent(document.file_name)}`
    });
    return res.end(content);
  }
  if (req.method === 'GET' && url.pathname === '/api/me') return send(res, 200, { user: {...publicUser(user),...(isPublicCustomer(user)?{profile:await plan.profile(user.id)}:{})} });
  if (req.method === 'GET' && url.pathname === '/api/google/status') {
    if (user.role !== 'admin') return send(res, 403, { error: 'Admin access required' });
    const config = oauthConfig();
    return send(res, 200, {
      configured: Boolean(config.clientId && config.clientSecret),
      connected: Boolean(config.refreshToken) && process.env.GOOGLE_RECONNECT_REQUIRED !== '1',
      reconnectRequired: process.env.GOOGLE_RECONNECT_REQUIRED === '1',
      callbackUrl: config.redirectUri,
      oauthClientSettingsUrl: config.clientId ? 'https://console.cloud.google.com/apis/credentials/oauthclient/' + encodeURIComponent(config.clientId) : null
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/google/sheets/status') {
    if (user.role !== 'admin') return send(res, 403, { error: 'Admin access required' });
    return send(res, 200, { configured: Boolean(spreadsheetId()), live: process.env.SHEETS_MODE === 'live', spreadsheetId: spreadsheetId() || null });
  }
  if (req.method === 'POST' && url.pathname === '/api/google/sheets/activate') {
    if (user.role !== 'admin') return send(res, 403, { error: 'Admin access required' });
    return (async () => {
      const workbook = await ensureSheetsWorkbook();
      (await updateEnv('SHEETS_MODE', 'live'));
      const caseIds = (await all('SELECT id FROM cases ORDER BY created_at')).map(row => row.id);
      for (const caseId of caseIds) await queueSheetsSync(caseId);
      send(res, 200, { live: true, workbook, syncedCases: caseIds.length });
    })();
  }
  if (req.method === 'GET' && url.pathname === '/api/google/oauth/start') {
    if (user.role !== 'admin') return send(res, 403, { error: 'Admin access required' });
    const config = oauthConfig();
    if (!config.clientId || !config.clientSecret) return send(res, 400, { error: 'Google Sheets OAuth client configuration is incomplete' });
    const params = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      access_type: 'offline',
      prompt: 'consent',
      state: signedOAuthState(user)
    });
    return send(res, 200, { authorizationUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params}` });
  }
  if (req.method === 'GET' && url.pathname === '/api/google/oauth/callback') {
    if (user.role !== 'admin') return send(res, 403, { error: 'Admin access required' });
    if (url.searchParams.get('error')) return redirect(res, `/?google=error&message=${encodeURIComponent(url.searchParams.get('error'))}`);
    if (!verifyOAuthState(url.searchParams.get('state'), user)) return send(res, 400, { error: 'Invalid or expired Google OAuth state' });
    const code = url.searchParams.get('code');
    if (!code) return send(res, 400, { error: 'Google did not return an authorization code' });
    return (async () => {
      const config = oauthConfig();
      const tokens = await tokenRequest({ client_id: config.clientId, client_secret: config.clientSecret, code, grant_type: 'authorization_code', redirect_uri: config.redirectUri });
      if (!tokens.refresh_token) throw new Error('Google did not return a refresh token. Revoke the app permission and connect again.');
      (await updateEnv('GOOGLE_OAUTH_REFRESH_TOKEN', tokens.refresh_token));
      (await updateEnv('GOOGLE_RECONNECT_REQUIRED', '0'));
      (await run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)', { $id: id('aud'), $actor: user.id, $action: 'google_sheets.connect', $type: 'integration', $entity: spreadsheetId(), $reason: 'Sheets authorization connected', $at: now() }));
      redirect(res, '/?google=connected');
    })();
  }
  if (req.method === 'GET' && url.pathname === '/api/services') {
    const [noReportPrice,version,serviceRows,variants,customPrices]=await Promise.all([incomeNoReportPrice(one,customerPricingOwner(user)),one('SELECT value FROM integration_settings WHERE name=$name',{$name:'INTAKE_VERSION_'+customerPricingOwner(user)}),all('SELECT * FROM services WHERE active=1'),all('SELECT * FROM variants WHERE active=1'),all('SELECT variant_id,price FROM salesperson_prices WHERE sales_user_id=$id',{$id:customerPricingOwner(user)})]);
    const customPriceMap=new Map(customPrices.map(p=>[p.variant_id,p.price]));
    const overrides=await checklistOverrides({all});
    const editors=new Map((await all("SELECT id,payload FROM app_records WHERE id LIKE 'service-editor:%'")).map(r=>[r.id.slice('service-editor:'.length),r.payload]));
    const pro=version?.value!=='beginner' && !isPublicCustomer(user);
    const catalog=(pro?serviceRows.sort((a,b)=>IntakeRules.rank(a.slug)-IntakeRules.rank(b.slug)):serviceRows).map(service=>{
      const slug=service.slug;
      const editor=editors.get(service.id);
      const fixed=editor&&JSON.parse(editor).fixed;
      return {...service,name:editor?service.name:serviceCatalog.find(current=>current.slug===slug)?.name || service.name,
        variants:variants.filter(v=>v.service_id===service.id && IntakeRules.availableVariant(slug,v.name,pro)).sort((a,b)=>pro?IntakeRules.optionRank(slug,a.name)-IntakeRules.optionRank(slug,b.name):0).map(v=>{
          const form=intakeForm(slug,{...withChecklist(v,overrides),editor},pro);
          const needsQuote=!fixed?.[v.id] && !cashAccount(user) && quotedServices.includes(slug) && !(pro && slug==='passport');
          const price=pro && IntakeRules.split(slug) && !customPriceMap.has(v.id) && !servicePrices.get(v.id)?.price
            ? {...quoteAmounts(null),unconfigured:true} : amounts(v,slug,customPriceMap.get(v.id));
          return {...v,...form,needsQuote,pro,checklistRevision:overrides.get(v.id)?.revision || 0,
            amounts:needsQuote?quoteAmounts(null):{...price,...(slug==='income-certificate'?{noReportPrice}:{})}};
        })};
    });
    return send(res,200,{intakeVersion:version?.value==='beginner'?'beginner':'pro',demoPayments:false,directUPI:true,testPricingMode:paymentConfig().testPricingMode,cloudUploads:storageEnabled(),services:catalog});
  }
  if(req.method==='POST' && url.pathname==='/api/payments-sync') {
    if(user.role!=='admin') return send(res,403,{error:'Admin access required'});
    if(process.env.SHEETS_MODE!=='live') return send(res,409,{error:'Google Sheets is not configured in live mode'});
    for(const job of await all("SELECT entity_id FROM sync_jobs WHERE type='sheets' AND status IN ('failed','pending')")) await queueSheetsSync(job.entity_id);
    return send(res,200,{ok:true});
  }
  if (await paymentSystem.handle(req,res,url,user)) return;
  if (req.method === 'GET' && url.pathname === '/api/customers') {
    const q = `%${url.searchParams.get('q') || ''}%`;
    return send(res, 200, { customers: (await all('SELECT id,name,mobile,email FROM customers WHERE (mobile LIKE $q OR name LIKE $q) AND ($sales=0 OR created_by=$user) LIMIT 20', { $q: q, $sales: user.role === 'sales' ? 1 : 0, $user: user.id })) });
  }
  if (req.method === 'GET' && url.pathname === '/api/cases') {
    const reviewSQL="status IN ('Awaiting Back Office Review','Awaiting Quoted Payment','Correction Required','Awaiting Documents','Awaiting Payment') AND details_json LIKE '%\"_intakeQuote\"%'";
    const where = user.role === 'sales' ? "WHERE sales_user_id=$uid AND status!='Deleted'" : user.role === 'backoffice' ? `WHERE status!='Draft' AND (${paidCaseSQL('cases',true)} OR ${approvalSQL()} OR (${reviewSQL})) AND (backoffice_user_id=$uid OR backoffice_user_id IS NULL)` : "WHERE status!='Deleted'";
    const params = user.role==='admin' ? {} : { $uid: user.id };
    const listed = await caseRows(await all(`SELECT * FROM cases ${where} ORDER BY updated_at DESC`, params));
    return send(res, 200, { cases: ['sales','admin'].includes(user.role) ? listed : listed.filter(item => user.role==='admin' && item.sales?.id===user.id || item.quote?.submittedAt || (item.payment_state === 'paid' || item.cashPayment?.processingAllowed || item.adminPaymentApproval) && item.document_state === 'complete' && (!item.uploads || item.uploads.complete)) });
  }
  if (req.method === 'POST' && url.pathname === '/api/cases') return body(req).then(async b => {
    if (user.role !== 'sales' && user.role !== 'admin') return send(res, 403, { error: 'Only sales or admin can create cases' });
    if(b.cashPayment && !cashAccount(user)) return send(res,403,{error:'Cash is available only for Success Online Main Branch.'});
    if (b.clientRequestId !== undefined && !/^[a-f0-9-]{36}$/i.test(b.clientRequestId)) return send(res,400,{error:'Invalid case request identifier.'});
    const caseId = b.clientRequestId ? `case_${b.clientRequestId}` : id('case');
    if(b.acceptanceTestToken!==undefined && (!b.clientRequestId || !validAcceptanceToken(caseId,b.acceptanceTestToken,SESSION_SECRET))) return send(res,403,{error:'Invalid synthetic-test authorization'});
    if (b.clientRequestId) {
      if (db.cloud) await one('SELECT pg_advisory_xact_lock(hashtext($key))',{$key:caseId});
      const existing = await one('SELECT * FROM cases WHERE id=$id',{$id:caseId});
      if (existing?.status==='Deleted') return send(res,410,{error:'This case was deleted. Start a new case to submit a new application.'});
      if (existing) return existing.sales_user_id === user.id && existing.variant_id === b.variantId ? send(res,200,{case:await caseRow(existing)}) : send(res,409,{error:'Case request already exists.'});
    }
    const variant = withChecklist(await one('SELECT * FROM variants WHERE id=$id', { $id: b.variantId }) || {},await checklistOverrides({all}));
    const enquiry=variant.id==='var_other' && isPublicCustomer(user);
    if(enquiry && (!String(b.enquiry||'').trim() || typeof b.enquiry!=='string' || b.enquiry.length>1000 || b.uploadManifest))return send(res,400,{error:'Describe your work in up to 1000 characters.'});
    if (!variant.id || (!variant.active && !enquiry)) return send(res, 400, { error: 'Choose an active service request type' });
    if (b.consent !== true) return send(res, 400, { error: 'Customer consent is required' });
    if (!b.customerId && (!String(b.customer?.name || '').trim() || !/^[6-9]\d{9}$/.test(b.customer?.mobile || ''))) return send(res, 400, { error: 'Customer name and a valid 10-digit Indian mobile number are required' });
    if (!b.customerId && /\p{N}/u.test(b.customer?.name || '')) return send(res, 400, { error: 'Customer name cannot contain numbers' });
    if (b.customerId && !(await one('SELECT id FROM customers WHERE id=$id AND ($admin=1 OR created_by=$user)', { $id: b.customerId, $admin: user.role === 'admin' ? 1 : 0, $user: user.id }))) return send(res, 404, { error: 'Customer not found' });
    const service=await one("SELECT s.slug,s.active,a.payload AS editor FROM services s LEFT JOIN app_records a ON a.id='service-editor:' || s.id WHERE s.id=$id",{$id:variant.service_id});
    if(!service?.active&&!enquiry)return send(res,409,{error:'This service is no longer available. Choose another service.'});
    variant.editor=service.editor;
    const owner=customerPricingOwner(user);
    const mode=await one('SELECT value FROM integration_settings WHERE name=$name',{$name:'INTAKE_VERSION_'+owner});
    const pro=mode?.value!=='beginner' && !isPublicCustomer(user);
    const slug=service.slug;
    if(!IntakeRules.availableVariant(slug,variant.name,pro))return send(res,409,{error:'Service options changed. Reopen the form.'});
    const branchPrice=cashAccount(user)&&b.finalPayment!==undefined;
    if(!cashAccount(user)&&(b.finalPayment!==undefined||b.collectionMethod!==undefined))
      return send(res,403,{error:'Only Main Branch sales can enter Final Payment.'});
    const requiresQuote=!JSON.parse(service.editor||'{}').fixed?.[variant.id] && !branchPrice && quotedServices.includes(slug) && !(pro && slug==='passport');
    if(requiresQuote && b.cashPayment) return send(res,409,{error:'Back office must set the price before payment.'});
    const {fields,documents,derived}=intakeForm(slug,variant,pro);
    if(!branchPrice && pro && slug==='income-certificate' && b.details?.[IntakeRules.available]==='No' && !await incomeNoReportPrice(one,owner))
      return send(res,409,{error:'Price without Talathi Report is not configured. Contact the administrator.'});
    if(pro && IntakeRules.split(slug)){
      const expected=slug==='passport'?b.details?.[IntakeRules.age]:b.details?.[IntakeRules.birth]==='No'?'With affidavit charges':'Without affidavit charges';
      if(fields.some(f=>f.label===(slug==='passport'?IntakeRules.age:IntakeRules.birth))&&expected!==variant.name)return send(res,400,{error:'Choose the matching service option.'});
      const rate=await one('SELECT price FROM salesperson_prices WHERE sales_user_id=$sales AND variant_id=$variant',{$sales:owner,$variant:variant.id});
      if(!branchPrice && !rate?.price && !servicePrices.get(variant.id)?.price)return send(res,409,{error:'Price not configured. Contact the administrator.'});
    }
    b.details ||= {};
    if(pro)b.details=Object.fromEntries(fields.map(f=>[f.label,b.details[f.label]]));
    if (globalThis.IntakeRules.missingAnswerGroups(fields, b.details).length) return send(res, 400, {error:'Answer at least one ration card question to continue.'});
    globalThis.IntakeRules.applyComputed(fields, b.details);
    for (const field of fields) {
      if (field.defaultWhen && b.details[field.defaultWhen.field] === field.defaultWhen.equals) b.details[field.label] = field.defaultWhen.value;
    }
    for (const field of fields) {
      if (!matchesIntake(field.when, b.details)) continue;
      const value = String(b.details?.[field.label] ?? '').trim();
      if(slug.startsWith('custom-') && value.length>(field.maxLength||500))return send(res,400,{error:`Check ${field.label}`});
      if(slug.startsWith('custom-') && field.type==='date' && value && (!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value))return send(res,400,{error:`Invalid ${field.label}`});
      if (!field.allowNumbers && /\bname\b|\bsurname\b/i.test(field.label) && /\p{N}/u.test(value)) return send(res, 400, { error: `${field.label} cannot contain numbers` });
      if (field.marathiInput && value && !IntakeRules.isMarathiName(value)) return send(res, 400, { error: `Enter ${field.label} in Marathi` });
      if (field.required && !value) return send(res, 400, { error: `Enter ${field.label}` });
      if (field.type === 'select' && (value || !field.optional) && !field.options.includes(value)) return send(res, 400, { error: `Choose ${field.label}` });
      if (value && field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return send(res, 400, { error: `Invalid ${field.label}` });
      if (value && field.pattern && !new RegExp(`^(?:${field.pattern})$`, 'u').test(value)) return send(res, 400, { error: `Invalid ${field.label}` });
      if (value && field.type === 'number' && (!Number.isFinite(Number(value)) || Number(value) < 0)) return send(res, 400, { error: `Invalid ${field.label}` });
      if (value && field.type === 'number' && ((field.min !== undefined && Number(value) < field.min) || (field.step === '1' && !Number.isInteger(Number(value))))) return send(res, 400, { error: `Invalid ${field.label}` });
    }
    const batch = createUploadBatch(b.uploadManifest, documents,b.details,matchesIntake);
    const allowedFields = new Set(fields.filter(field => matchesIntake(field.when, b.details) || (field.defaultWhen && b.details?.[field.defaultWhen.field] === field.defaultWhen.equals)).map(field => field.label).filter(label => !/password/i.test(label)));
    const details = Object.fromEntries(Object.entries(b.details || {}).filter(([key, value]) => allowedFields.has(key) && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')).map(([key, value]) => [key, String(value).slice(0, 500)]));
    if(isPublicCustomer(user)){
      const owner=await plan.profile(user.id);
      if(b.customerId || owner && owner.mobile!==b.customer.mobile)return send(res,400,{error:'Use your verified profile number.'});
      if(b.customer.whatsappConsent===true)details._intakePublicCustomer=customerContact({...b.customer,whatsapp:''});
      details._intakeCustomer=true;
    }
    Object.assign(details,derived);
    if(pro)details._intakeVersion='pro';
    if(pro && slug==='income-certificate')details._intakeProIncome=true;
    details[CHECKLIST_KEY]={documents,revision:variant.checklist_revision};
    if (batch) details[INTAKE_UPLOADS] = batch;
    if(b.acceptanceTestToken) details[ACCEPTANCE_KEY]=b.acceptanceTestToken;
    if(requiresQuote) details[QUOTE_KEY]={state:'draft'};
    if(enquiry){
      details['Work requested']=b.enquiry.trim();
      details[QUOTE_KEY]={state:'review',submittedAt:now(),custom:true};
    }
    if(b.paidNow!==undefined && (!pro || !cashAccount(user) || !['cash','other_qr'].includes(b.collectionMethod) || !Number.isSafeInteger(b.paidNow) || b.paidNow<1 || b.paidNow>b.finalPayment))
      return send(res,400,{error:'Enter a positive collection up to Final Payment.'});
    if(b.finalPayment!==undefined || b.collectionMethod!==undefined) {
      if(requiresQuote || b.cashPayment || b.discount!==undefined || b.additionalPayment!==undefined ||
        !['cash','other_qr','online','pending'].includes(b.collectionMethod) || !Number.isSafeInteger(b.finalPayment) || b.finalPayment<1 || b.finalPayment>100000000)
        return send(res,400,{error:'Choose a payment method and enter a valid Final Payment.'});
      if(b.collectionMethod==='pending'){
        if(!pro)return send(res,403,{error:'Deferral requires Main Branch Pro.'});
        details[ADMIN_APPROVAL_KEY]={by:user.id,at:now(),reason:'Full payment pending',deferred:true};
      }
      details._intakeFinalPayment={amount:b.finalPayment,by:user.id,at:now()};
    }
    if(b.additionalPayment !== undefined) {
      if(requiresQuote) return send(res,400,{error:'Add an additional payment after back office has set the price.'});
      details[ADDITIONAL_PAYMENT_KEY]={amount:validateAdditionalPayment(user,b.additionalPayment),by:user.id,at:now()};
    }
    if(b.discount !== undefined) {
      if(requiresQuote) return send(res,400,{error:'Apply a discount after back office has set the price.'});
      const custom=await one('SELECT price FROM salesperson_prices WHERE sales_user_id=$sales AND variant_id=$variant',{$sales:user.id,$variant:variant.id});
      details[DISCOUNT_KEY]={amount:validateDiscount(user,b.discount,amounts(variant,service.slug,custom?.price)),by:user.id,at:now()};
    }
    if(service?.slug==='gazette' && fields.some(f=>f.label===IntakeRules.evidence) && variant.name !== (details[IntakeRules.evidence]==='No' ? 'With affidavit charges' : 'Without affidavit charges')) return send(res,400,{error:'Choose the Gazette price matching the new name evidence answer.'});
    const passwordField = fields.find(field => field.sensitive && field.type === 'password');
    if (passwordField && b.details[passwordField.label]) details[PF_PASSWORD_KEY] = encryptPFPassword(String(b.details[passwordField.label]), SESSION_SECRET, caseId);
    // Supabase is the primary store; Google availability must not block intake.
    let customerId = b.customerId;
    if (!customerId) {
      customerId = id('cus');
      (await run('INSERT INTO customers VALUES ($id,$name,$mobile,$email,$address,$created_by,$created_at)', { $id: customerId, $name: b.customer.name, $mobile: b.customer.mobile, $email: b.customer.email || '', $address: b.customer.address || '', $created_by: user.id, $created_at: now() }));
    }
    (await run(`INSERT INTO cases VALUES ($id,$ref,$customer_id,$service_id,$variant_id,$sales_user_id,NULL,'Draft','Normal',NULL,'SO-CONSENT-2026-01',$consent_at,$details,NULL,NULL,'missing','unpaid',NULL,NULL,$created_at,$updated_at,NULL,NULL)`,
      { $id: caseId, $ref: (await nextCaseRef()), $customer_id: customerId, $service_id: variant.service_id, $variant_id: variant.id, $sales_user_id: user.id, $consent_at: b.consent ? now() : null, $details: JSON.stringify(details), $created_at: now(), $updated_at: now() }));
    const savedCase=await one('SELECT * FROM cases WHERE id=$id',{$id:caseId});
    const initialOrder=requiresQuote ? null : await paymentSystem.createOrder(savedCase,user);
    if(b.collectionMethod==='pending'){
      await run('INSERT INTO cash_accounts VALUES ($case,$total,$service,$fee,$tax,$at)',{$case:caseId,$total:initialOrder.amount,$service:initialOrder.service_charge,$fee:initialOrder.official_fee,$tax:initialOrder.tax,$at:now()});
      await run("UPDATE payments SET status='CANCELLED' WHERE id=$id",{$id:initialOrder.id});
      await run("INSERT INTO audit_logs VALUES ($id,$actor,'payment.defer','case',$case,$reason,$at)",{$id:id('aud'),$actor:user.id,$case:caseId,$reason:String(b.finalPayment),$at:now()});
    }
    if(isPublicCustomer(user)||b.collectionMethod==='pending'){
      const status=enquiry?'Awaiting Back Office Review':'Draft';
      await run("INSERT INTO notes VALUES ($id,$case,$actor,'Draft',$status,$note,'sales',$action,$at)",{$id:id('note'),$case:caseId,$actor:user.id,$status:status,$note:enquiry?b.enquiry.trim():b.collectionMethod==='pending'?'Full payment pending':'Application submitted',$action:enquiry?JSON.stringify({type:'case_message'}):'',$at:now()});
      if(enquiry)await notifyCaseUpdate(savedCase,user,'New service enquiry',status);
    }
    if(['cash','other_qr'].includes(b.collectionMethod)) await paymentSystem.cash.enroll(savedCase,initialOrder,user,b.paidNow ?? b.finalPayment,undefined,b.collectionMethod);
    if(b.cashPayment) await paymentSystem.cash.enroll(savedCase,initialOrder,user,b.cashPayment.amount);
    await recomputeCase(caseId,{sync:!db.cloud});
    if(db.cloud)await scheduleCaseSync(caseId);
    (await run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)', { $id: id('aud'), $actor: user.id, $action: 'case.create', $type: 'case', $entity: caseId, $reason: '', $at: now() }));
    send(res, 201, { case: (await caseRow((await one('SELECT * FROM cases WHERE id=$id', { $id: caseId })))) });
  });
  const caseMatch = url.pathname.match(/^\/api\/cases\/([^/]+)(?:\/([^/]+))?$/);
  if (caseMatch) {
    const c = (await one('SELECT * FROM cases WHERE id=$id OR ref=$id' + (db.cloud && ['POST','DELETE'].includes(req.method) && caseMatch[2]!=='upload-url' ? ' FOR UPDATE' : ''), { $id: caseMatch[1] }));
    if(c?.status==='Deleted') return send(res,404,{error:'Case not found'});
    if (!c || c.status==='Deleted' || !canSee(user, c)) return send(res, c && c.status!=='Deleted' ? 403 : 404, { error: c && c.status!=='Deleted' ? 'Not allowed' : 'Not found' });
    if(user.role==='backoffice' && c.backoffice_user_id && c.backoffice_user_id!==user.id && json(c,'details_json',{})._intakeCustomer)return send(res,403,{error:'Assigned to another employee.'});
    if(req.method==='POST' && caseMatch[2]==='payment-exception' && user.role!=='admin') return send(res,403,{error:'Admin access required'});
    if(req.method==='POST' && caseMatch[2]==='additional-payment') {
      const b=await body(req);
      if(!cashAccount(user) || c.sales_user_id!==user.id) return send(res,403,{error:'Only Success Online Main Branch sales can add an additional payment to their own cases.'});
      if(['Deleted','Cancelled'].includes(c.status)) return send(res,409,{error:'Additional payment cannot be changed for a cancelled or deleted case.'});
      const value=validateAdditionalPayment(user,b.additionalPayment),details=JSON.parse(c.details_json || '{}');
      const previous=details[ADDITIONAL_PAYMENT_KEY]?.amount || 0;
      if(value===previous) return send(res,200,{case:await caseRow(c)});
      const row=await caseRow(c);
      if(row.quote && !row.quote.amount) return send(res,409,{error:'Wait for the back-office quote before adding an additional payment.'});
      const history=await all("SELECT * FROM payments WHERE case_id=$id AND gateway!='demo'",{$id:c.id});
      if(history.some(p=>['AWAITING_VERIFICATION','REFUNDED'].includes(p.status))) return send(res,409,{error:'Resolve payments awaiting verification or refunds before changing the additional payment.'});
      const grouped=await one("SELECT i.batch_id FROM payment_batch_items i JOIN payments p ON p.id=i.payment_id WHERE p.case_id=$id AND p.status IN ('PENDING','INITIATED','AWAITING_VERIFICATION')",{$id:c.id});
      if(grouped) return send(res,409,{error:'Cancel the open combined checkout before changing the additional payment.'});
      const recorded=history.some(p=>['PAID','verified','offline_approved'].includes(p.status));
      if(recorded && value<previous) return send(res,409,{error:'Additional payment cannot be reduced after a payment is confirmed.'});
      const delta=value-previous,total=row.amounts.total+delta,service=row.amounts.serviceCharge+delta;
      if(!Number.isSafeInteger(total) || total<1 || total>100000000 || service<0) return send(res,400,{error:'The total payable must be positive and no greater than 1,000,000 rupees.'});
      const account=await paymentSystem.cash.account(c.id),stamp=now();
      if(account) await run('UPDATE cash_accounts SET total=$total,service_charge=$service WHERE case_id=$id',{$id:c.id,$total:total,$service:service});
      else if(recorded) await run('INSERT INTO cash_accounts VALUES ($case,$total,$service,$fee,$tax,$at)',{$case:c.id,$total:total,$service:service,$fee:row.amounts.officialFee,$tax:row.amounts.tax,$at:stamp});
      details[ADDITIONAL_PAYMENT_KEY]={amount:value,by:user.id,at:stamp};
      await run('UPDATE cases SET details_json=$details,updated_at=$at WHERE id=$id',{$id:c.id,$details:JSON.stringify(details),$at:stamp});
      await run("UPDATE payments SET status='CANCELLED' WHERE case_id=$id AND status IN ('PENDING','INITIATED','EXPIRED')",{$id:c.id});
      await run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:id('aud'),$actor:user.id,$action:'case.additional_payment',$type:'case',$entity:c.id,$reason:`Additional payment changed from ${previous} to ${value} paise; total ${total} paise`,$at:stamp});
      const updated=await one('SELECT * FROM cases WHERE id=$id',{$id:c.id});
      if(!account && !recorded) await paymentSystem.createOrder(updated,user);
      await recomputeCase(c.id);
      return send(res,200,{case:await caseRow(await one('SELECT * FROM cases WHERE id=$id',{$id:c.id}))});
    }
    if(req.method==='POST' && caseMatch[2]==='discount') {
      const b=await body(req);
      if(!cashAccount(user) || c.sales_user_id!==user.id) return send(res,403,{error:'Only Success Online Main Branch sales can discount their own cases.'});
      const history=await all('SELECT status,verified_at FROM payments WHERE case_id=$id',{$id:c.id});
      if(paymentBlocksDeletion(c,history) || await paymentSystem.cash.account(c.id) || ['Deleted','Cancelled','Closed','Delivered'].includes(c.status)) return send(res,409,{error:'A discount cannot be changed after payment is recorded or submitted.'});
      const grouped=await one('SELECT i.batch_id FROM payment_batch_items i JOIN payments p ON p.id=i.payment_id WHERE p.case_id=$id',{$id:c.id});
      if(grouped) return send(res,409,{error:'A combined checkout already exists for this case. Apply discounts before selecting combined payment.'});
      const row=await caseRow(c),details=JSON.parse(c.details_json || '{}');
      if(row.quote && !row.quote.amount) return send(res,409,{error:'Wait for the back-office quote before applying a discount.'});
      const previous=details[DISCOUNT_KEY]?.amount || 0;
      const value=validateDiscount(user,b.discount,{serviceCharge:row.amounts.serviceCharge+previous,total:row.amounts.total+previous});
      details[DISCOUNT_KEY]={amount:value,by:user.id,at:now()};
      await run('UPDATE cases SET details_json=$details,updated_at=$at WHERE id=$id',{$id:c.id,$details:JSON.stringify(details),$at:now()});
      await run("UPDATE payments SET status='CANCELLED' WHERE case_id=$id AND status IN ('PENDING','INITIATED','EXPIRED')",{$id:c.id});
      await run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:id('aud'),$actor:user.id,$action:'case.discount',$type:'case',$entity:c.id,$reason:`Discount changed from ${previous} to ${value} paise`,$at:now()});
      const updated=await one('SELECT * FROM cases WHERE id=$id',{$id:c.id});
      await paymentSystem.createOrder(updated,user);
      await recomputeCase(c.id);
      return send(res,200,{case:await caseRow(await one('SELECT * FROM cases WHERE id=$id',{$id:c.id}))});
    }
    if(req.method==='DELETE' && !caseMatch[2]) return send(res,200,await deleteUnpaidCase({db,c,user,recomputeCase}));
    if (req.method === 'GET' && !(await staffCanReadCase(user,c))) return send(res,403,{error:'Payment must be confirmed before this case is visible to back office or admin.'});
    if(req.method==='GET' && caseMatch[2]==='messages') {
      const notes=await all('SELECT n.*,u.name actor FROM notes n JOIN users u ON u.id=n.actor_id WHERE case_id=$id ORDER BY created_at',{$id:c.id});
      return send(res,200,{notes:user.role==='sales'?notes.filter(note=>note.visibility==='sales'):notes,quote:caseQuote(c),status:c.status});
    }
    if(req.method==='POST' && caseMatch[2]==='enquiry'){
      const data=json(c,'details_json',{}),q=data[QUOTE_KEY],b=await body(req),at=now();
      if(!q?.custom||['Closed','Delivered','Cancelled','Rejected'].includes(c.status))return send(res,409,{error:'Enquiry is unavailable.'});
      const customer=isPublicCustomer(user);
      let status=c.status,note='',checkout=false;
      if(customer){
        if(q.state!=='quoted'||b.version!==q.version||q.expires<=at||!['accept','decline'].includes(b.action))return send(res,409,{error:'Quote changed or expired. Reopen the enquiry.'});
        checkout=b.action==='accept';q.state=checkout?'accepted':'declined';
        if(!checkout)status='Cancelled';
        note=checkout?'Quote accepted':'Quote declined';
      }else{
        if(!['admin','backoffice'].includes(user.role))return send(res,403,{error:'Staff only.'});
        if(q.state==='accepted'&&b.action==='quote'&&(!Number.isSafeInteger(b.amount)||b.amount<=0||b.amount>100000000||!String(b.note||'').trim()||String(b.note).length>1000))return send(res,400,{error:'Check price and description.'});
        if(q.state==='accepted'){
          if(b.action!=='quote'||await one("SELECT id FROM payments WHERE case_id=$id AND status NOT IN ('PENDING','EXPIRED','CANCELLED','FAILED')",{$id:c.id}))return send(res,409,{error:'Payment is active or confirmed.'});
          await run("UPDATE payments SET status='CANCELLED' WHERE case_id=$id AND status='PENDING'",{$id:c.id});
        }
        note=String(b.note||'').trim();
        if(!note||note.length>1000)return send(res,400,{error:'Enter a short explanation.'});
        if(b.action==='map'&&!q.amount){
          const doc=await one("SELECT id FROM documents WHERE case_id=$case AND id=$id AND state='uploaded' AND doc_type!='Received Document'",{$case:c.id,$id:b.sourceId||''});
          const targets=data[CHECKLIST_KEY].documents.filter(d=>Array.isArray(b.labels)&&b.labels.includes(d.label));
          if(!doc||!targets.length)return send(res,400,{error:'Select a file and matching requirements.'});
          for(const target of targets)target.sourceId=doc.id;
          note='Reviewed combined document for '+targets.map(d=>d.label).join(', ');
        }else if(b.action==='requirements'&&!q.amount){
          const labels=[...new Set(note.split(/\r?\n/).map(x=>x.trim()).filter(Boolean))];
          if(labels.length>30||labels.some(x=>x.length>120||/[<>'"\\]/.test(x)||['Received Document','Other Documents','__proto__','constructor'].includes(x)))return send(res,400,{error:'Check document names.'});
          data[CHECKLIST_KEY].documents=labels.map(label=>({label,required:true,multiple:true}));
          note='Requested documents: '+labels.join(', ');
        }else if(b.action==='unavailable'){status='Rejected';q.state='unavailable';}
        else if(b.action==='quote'){
          if(!Number.isSafeInteger(b.amount)||b.amount<=0||b.amount>100000000)return send(res,400,{error:'Enter a valid price.'});
          if(!(await documentGate(c,res)))return;
          Object.assign(q,{state:'quoted',amount:b.amount,reason:note,reviewedAt:at,reviewedBy:user.id,version:randomUUID(),expires:new Date(Date.now()+7*86400000).toISOString()});
          status='Awaiting Quoted Payment';note='Quote INR '+(b.amount/100).toFixed(2)+' — '+note;
        }else return send(res,409,{error:'Invalid enquiry action.'});
      }
      const updated={...c,status,details_json:JSON.stringify(data)};
      await run('UPDATE cases SET details_json=$data,status=$status,updated_at=$at WHERE id=$id',{$id:c.id,$data:updated.details_json,$status:status,$at:at});
      await run("INSERT INTO notes VALUES ($id,$case,$actor,$old,$status,$note,'sales',$action,$at)",{$id:id('note'),$case:c.id,$actor:user.id,$old:c.status,$status:status,$note:note,$action:JSON.stringify({type:customer?'case_message':'backoffice_remark'}),$at:at});
      if(checkout)await paymentSystem.createOrder(updated,user);
      await recomputeCase(c.id);
      await notifyCaseUpdate(updated,user,'Enquiry updated',status);
      return send(res,200,{ok:true});
    }
    if(req.method==='POST' && ['submit-review','set-quote'].includes(caseMatch[2])) {
      const service=await one('SELECT slug FROM services WHERE id=$id',{$id:c.service_id});
      const quote=quotedServices.includes(service?.slug) ? caseQuote(c) : null;
      if(!quote || quote.custom || ['Cancelled','Closed','Delivered','Deleted'].includes(c.status)) return send(res,409,{error:'This case is not available for pricing review.'});
      if(caseMatch[2]==='submit-review' && !['sales','admin'].includes(user.role)) return send(res,403,{error:'Only sales or admin can submit documents.'});
      if(caseMatch[2]==='set-quote' && !['backoffice','admin'].includes(user.role)) return send(res,403,{error:'Only back office or admin can set the case price.'});
      if(!(await documentGate(c,res))) return;
      const details=json(c,'details_json',{}), stamp=now();
      let status, note;
      if(caseMatch[2]==='submit-review') {
        if(quote.submittedAt) return send(res,200,await caseDetailData(c,user));
        details[QUOTE_KEY]={state:'review',submittedAt:stamp};
        status='Awaiting Back Office Review';note='Documents submitted to back office for review and pricing.';
      } else {
        if(!quote.submittedAt || c.status!=='Awaiting Back Office Review' || quote.amount) return send(res,409,{error:'Submit complete documents for review before setting a price. A sent quote cannot be changed.'});
        const b=await body(req), amount=b.amount, reason=String(b.reason || '').trim();
        if(!Number.isSafeInteger(amount) || amount<1 || amount>100000000 || !reason || reason.length>1000) return send(res,400,{error:'Enter a positive total up to ₹10,00,000 and a pricing explanation (up to 1000 characters).'});
        details[QUOTE_KEY]={...quote,state:'quoted',amount,reason,reviewedBy:user.id,reviewedAt:stamp};
        status='Awaiting Quoted Payment';note=`Back office quoted ₹${(amount/100).toFixed(2)}. ${reason}`;
      }
      await run('UPDATE cases SET details_json=$details,status=$status,updated_at=$at WHERE id=$id',{$id:c.id,$details:JSON.stringify(details),$status:status,$at:stamp});
      const updated={...c,details_json:JSON.stringify(details),status,updated_at:stamp};
      if(caseMatch[2]==='set-quote') await paymentSystem.createOrder(updated,user);
      await run('INSERT INTO notes VALUES ($id,$case,$actor,$old,$new,$note,$vis,$next,$at)',{$id:id('note'),$case:c.id,$actor:user.id,$old:c.status,$new:status,$note:note,$vis:'sales',$next:'',$at:stamp});
      await notifyCaseUpdate(updated,user,note,status);
      await syncCase(c.id);
      return send(res,200,await caseDetailData(updated,user));
    }
    if(req.method==='POST' && caseMatch[2]==='remark') {
      if(!['sales','backoffice','admin'].includes(user.role)) return send(res,403,{error:'Only case staff can send messages'});
      if(!quoteVisible(c) && !json(c,'details_json',{})._intakeCustomer || user.role==='backoffice' && !await staffCanReadCase(user,c)) return send(res,409,{error:'Submit this case for review before adding remarks'});
      const b=await body(req),note=String(b.remark || '').trim();
      if(!note || note.length>2000) return send(res,400,{error:'Enter a remark up to 2000 characters'});
      const stamp=now();
      const messageKey=typeof b.messageId==='string' && /^[a-f0-9-]{36}$/.test(b.messageId)?'msg_'+c.id+'_'+user.id+'_'+b.messageId:id('note');
      const previous=await one('SELECT * FROM notes WHERE id=$id',{$id:messageKey});
      if(previous)return send(res,200,{note:{...previous,actor:user.name}});
      const savedNote={id:messageKey,case_id:c.id,actor_id:user.id,actor:user.name,old_status:c.status,new_status:c.status,note,visibility:'sales',next_action:JSON.stringify({type:user.role==='sales'?'case_message':'backoffice_remark'}),created_at:stamp};
      await run('INSERT INTO notes VALUES ($id,$case,$actor,$old,$new,$note,$vis,$next,$at)',{$id:savedNote.id,$case:c.id,$actor:user.id,$old:c.status,$new:c.status,$note:note,$vis:'sales',$next:savedNote.next_action,$at:stamp});
      await run('UPDATE cases SET updated_at=$at WHERE id=$id',{$id:c.id,$at:stamp});
      await notifyCaseUpdate(c,user,'New case message');
      if(b.chatOnly===true) return send(res,200,{note:savedNote});
      return send(res,200,await caseDetailData(c,user));
    }
    if(req.method==='POST' && caseMatch[2]==='resume-upload') {
      if(!['sales','admin'].includes(user.role)) return send(res,403,{error:'Only sales or admin can resume intake uploads'});
      const details=json(c,'details_json',{}),batch=details[INTAKE_UPLOADS],b=await body(req);
      if(!batch || batch.finalized || caseQuote(c)?.submittedAt || ['Closed','Delivered','Cancelled'].includes(c.status)) return send(res,409,{error:'This case is not awaiting its original uploads'});
      const file=batch.files.find(file=>file.key===b.key);
      if(!file || file.documentId) return send(res,409,{error:'This upload slot is already saved or no longer available. Refresh the case.'});
      if(typeof b.fileName!=='string' || !b.fileName.trim() || b.fileName.length>255 || !['image/jpeg','image/png','application/pdf'].includes(b.mimeType) || !Number.isInteger(b.size) || b.size<1 || b.size>10000000) return send(res,400,{error:'Choose JPG, PNG or PDF up to 10 MB'});
      Object.assign(file,{key:randomUUID(),fileName:b.fileName,mimeType:b.mimeType,size:b.size});
      await run('UPDATE cases SET details_json=$details,updated_at=$at WHERE id=$id',{$id:c.id,$details:JSON.stringify(details),$at:now()});
      await run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:id('aud'),$actor:user.id,$action:'case.resume_upload',$type:'case',$entity:c.id,$reason:file.docType,$at:now()});
      return send(res,200,{file});
    }
    if (req.method === 'POST' && caseMatch[2] === 'pf-password') {
      const assigned=user.role==='backoffice' && c.backoffice_user_id===user.id;
      if(!assigned && !(user.role==='admin' && json(c,'details_json',{})._intakeVersion!=='pro'))return send(res,403,{error:'PF credential access denied.'});
      res.setHeader('Cache-Control','no-store');
      const encrypted = json(c,'details_json',{})[PF_PASSWORD_KEY];
      if (!encrypted) return send(res,404,{error:'No PF password is saved for this case.'});
      await run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:id('aud'),$actor:user.id,$action:'case.pf_password.view',$type:'case',$entity:c.id,$reason:'',$at:now()});
      return send(res,200,{password:decryptPFPassword(encrypted,SESSION_SECRET,c.id)});
    }
    if (req.method === 'POST' && user.role === 'backoffice' && !(quoteVisible(c) && ['set-quote','request-reupload','remark'].includes(caseMatch[2])) && !(await processingGate(c,res))) return;
    if (req.method === 'GET' && caseMatch[2] === 'download-all') {
      if (!['backoffice','admin'].includes(user.role)) return send(res, 403, { error: 'Only back office or admin can download a case bundle' });
      const documents = (await all("SELECT * FROM documents WHERE case_id=$id AND state='uploaded' ORDER BY doc_type,created_at,version,id", { $id: c.id }));
      if (!documents.length) return send(res, 409, { error: 'No files have been uploaded for this case' });
      const bundleLimit = storageEnabled() ? downloadFileLimit() : 200_000_000;
      if (documents.reduce((total, d) => total + d.size, 0) > bundleLimit) return send(res, 413, { error: `Case bundle exceeds ${bundleLimit / 1000000} MB; download files individually` });
      const item = (await caseRow(c));
      const folder = safeFileName(url.searchParams.get('folder') || `${c.ref} - ${item.customer.name} - ${item.service.name}`);
      const entries = [], usedNames = new Set();
      const addEntry=(document,data)=>{
        const original = safeFileName(document.file_name), extension = extname(original), stem = original.slice(0, original.length - extension.length);
        let name = original, suffix = 2;
        while (usedNames.has(name.toLowerCase())) name = `${stem} (${suffix++})${extension}`;
        usedNames.add(name.toLowerCase());
        entries.push({ name: `${folder}/${name}`, data });
      };
      for(const group of downloadGroups(documents)){
        if(group.length>1){
          let merged;
          try {merged=await combinedDocument(group,readDocument);}
          catch { /* Keep all original files if a PDF is locked or unreadable. */ }
          if(merged){addEntry(merged,merged.data);continue;}
        }
        for(const doc of group)addEntry(doc,await readDocument(doc));
      }
      const content = createZip(entries);
      if (storageEnabled()) {
        const path = `downloads/${randomUUID()}/${folder}.zip`;
        await writeStorage(path,content,'application/zip');
        return redirect(res,await signedDownload(path,folder + '.zip'));
      }
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': content.length, 'content-disposition': `attachment; filename="case-files.zip"; filename*=UTF-8''${encodeURIComponent(folder + '.zip')}` });
      return res.end(content);
    }
    if (req.method === 'GET' && !caseMatch[2]) return send(res, 200, await caseDetailData(c,user));
    if(req.method==='GET'&&caseMatch[2]==='balance-statement'){
      const row=await caseRow(c);
      if(!row.cashPayment||row.cashPayment.recordedPaid||!row.adminPaymentApproval?.deferred)return send(res,409,{error:'No unpaid statement available.'});
      return sendReceipt(res,{id:c.ref,statement:true,case_ref:c.ref,customer_name:row.customer.name,customer_mobile:row.customer.mobile,service_name:row.service.name,balance:row.cashPayment,created_at:c.created_at});
    }
    if(req.method==='POST' && caseMatch[2]==='cash-payment') return body(req).then(async b=>{
      if(b.enroll && !/^[a-f0-9-]{36}$/i.test(b.requestId || '')) return send(res,400,{error:'A cash payment request identifier is required.'});
      await paymentSystem.cash.authorize(c,user);
      const receipt=b.enroll ? await paymentSystem.cash.enroll(c,await paymentSystem.createOrder(c,user,{individual:true}),user,b.amount,b.requestId,b.gateway,b.expectedBalance) : await paymentSystem.cash.record(c,user,b);
      await recomputeCase(c.id);
      return send(res,201,{receipt,case:await caseRow(await one('SELECT * FROM cases WHERE id=$id',{$id:c.id}))});
    });
    if (req.method === 'POST' && caseMatch[2] === 'request-reupload') return body(req).then(async b => {
      if (!['backoffice','admin'].includes(user.role)) return send(res,403,{error:'Only back office or admin can request a reupload'});
      if (['Closed','Delivered','Cancelled'].includes(c.status)) return send(res,409,{error:'This case is closed for corrections'});
      const variant=await one('SELECT id,documents_json FROM variants WHERE id=$id',{$id:c.variant_id});
      const allowed=caseChecklist(c,variant).map(doc=>doc.label);
      if (!Array.isArray(b.documentTypes) || !b.documentTypes.length || b.documentTypes.some(type=>!allowed.includes(type))) return send(res,400,{error:'Select valid checklist documents to reupload'});
      const reason=String(b.reason || '').trim();
      if (!reason || reason.length>1000) return send(res,400,{error:'Enter reupload instructions, up to 1000 characters'});
      const documents=await all("SELECT id FROM documents WHERE case_id=$id AND state='uploaded'",{$id:c.id});
      const stamp=now();
      await run("UPDATE cases SET status='Correction Required',updated_at=$at WHERE id=$id",{$id:c.id,$at:stamp});
      await run('INSERT INTO notes VALUES ($id,$case,$actor,$old,$new,$note,$vis,$next,$at)',{$id:id('note'),$case:c.id,$actor:user.id,$old:c.status,$new:'Correction Required',$note:`Reupload requested: ${b.documentTypes.join(', ')}. ${reason}`,$vis:'sales',$next:JSON.stringify({type:'reupload_request',documentTypes:[...new Set(b.documentTypes)],baselineDocumentIds:documents.map(doc=>doc.id)}),$at:stamp});
      await notifyCaseUpdate(c,user,'Document reupload requested','Correction Required');
      await syncCase(c.id);
      return send(res,200,await caseDetailData({...c,status:'Correction Required',updated_at:stamp},user));
    });
    if (req.method === 'POST' && caseMatch[2] === 'submit-reupload') {
      if (!['sales','admin'].includes(user.role)) return send(res,403,{error:'Only sales or admin can submit corrected documents'});
      const detail=await caseDetailData(c,user), state=detail.case.reupload;
      if (!state.pending) {
        if (['Document Review','Ready for Assignment'].includes(c.status) && state.submittedDocumentIds.length) return send(res,200,detail);
        return send(res,409,{error:'This case is not awaiting a correction submission'});
      }
      if (!state.pendingDocumentIds.length) return send(res,400,{error:'Reupload the corrected documents before submitting'});
      if (state.missingTypes.length) return send(res,400,{error:`Reupload requested documents: ${state.missingTypes.join(', ')}`});
      if (detail.case.document_state!=='complete') return send(res,409,{error:'Upload every required document before submitting the corrections'});
      if (!caseQuote(c) && !(await processingGate(c,res))) return;
      const unpaidQuote=caseQuote(c) && !(await one("SELECT id FROM payments WHERE case_id=$id AND status IN ('PAID','verified','offline_approved') AND gateway!='demo'",{$id:c.id}));
      const status=unpaidQuote ? caseQuote(c).amount ? 'Awaiting Quoted Payment' : 'Awaiting Back Office Review' : c.backoffice_user_id ? 'Document Review' : 'Ready for Assignment', stamp=now();
      await run('UPDATE cases SET status=$status,updated_at=$at WHERE id=$id',{$id:c.id,$status:status,$at:stamp});
      const savedNote={id:id('note'),case_id:c.id,actor_id:user.id,actor:user.name,old_status:c.status,new_status:status,note:`Sales submitted ${state.pendingDocumentIds.length} corrected document(s) for review.`,visibility:'sales',next_action:JSON.stringify({type:'reupload_submission',requestIds:state.requestIds,documentIds:state.pendingDocumentIds}),created_at:stamp};
      await run('INSERT INTO notes VALUES ($id,$case,$actor,$old,$new,$note,$vis,$next,$at)',{$id:savedNote.id,$case:c.id,$actor:user.id,$old:c.status,$new:status,$note:savedNote.note,$vis:'sales',$next:savedNote.next_action,$at:stamp});
      await notifyCaseUpdate(c,user,'Corrected documents submitted for review',status);
      await syncCase(c.id);
      detail.notes.push(savedNote);
      detail.case={...detail.case,status,updated_at:stamp};
      detail.case.reupload=reuploadState(detail.case,detail.documents,detail.notes);
      return send(res,200,detail);
    }
    if (req.method === 'POST' && caseMatch[2] === 'remove-document') {
      if (json(c,'details_json',{})[INTAKE_UPLOADS]?.finalized === false) return send(res,409,{error:'Wait for the original document uploads to finish before removing files.'});
      if (['Closed','Delivered','Cancelled'].includes(c.status)) return send(res,409,{error:'This case is closed for document changes'});
      const b = await body(req);
      if (typeof b.documentId !== 'string' || !b.documentId) return send(res,400,{error:'Choose a document to remove'});
      const document = await one('SELECT * FROM documents WHERE id=$id AND case_id=$case',{$id:b.documentId,$case:c.id});
      if (!document) return send(res,404,{error:'Document not found'});
      if (document.doc_type === RECEIVED_DOCUMENT_TYPE && (!['backoffice','admin'].includes(user.role) || c.status !== 'Document Received')) return send(res,403,{error:'Only back office or admin can change the received document before submission'});
      if (document.state !== 'replaced') {
        await run("UPDATE documents SET state='replaced' WHERE id=$id",{$id:document.id});
        await run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:id('aud'),$actor:user.id,$action:'document.remove',$type:'document',$entity:document.id,$reason:`Removed ${document.doc_type} from case ${c.ref}`,$at:now()});
        await recomputeCase(c.id);
        await notifyCaseUpdate(await one('SELECT * FROM cases WHERE id=$id',{$id:c.id}),user,'Document removed');
      }
      return send(res,200,{ok:true,case:await caseRow(await one('SELECT * FROM cases WHERE id=$id',{$id:c.id}))});
    }
    if(req.method==='POST' && caseMatch[2]==='classify-document') {
      if(!['backoffice','admin'].includes(user.role))return send(res,403,{error:'Back office access required'});
      const details=json(c,'details_json',{}),b=await body(req);
      if(['Closed','Delivered','Cancelled'].includes(c.status) || !details[INTAKE_UPLOADS]?.finalized)return send(res,409,{error:'Case is unavailable for sorting'});
      const doc=await one("SELECT * FROM documents WHERE id=$doc AND case_id=$case AND state='uploaded'",{$doc:b.documentId,$case:c.id});
      const checklist=caseChecklist(c,await one('SELECT id,documents_json FROM variants WHERE id=$id',{$id:c.variant_id}));
      if(!doc || !details[INTAKE_UPLOADS].files.some(f=>f.documentId===doc.id && f.docType==='Other Documents') ||
         !checklist.some(d=>d.label===b.label && matchesIntake(d.when,details) && !/live photo|लाइव्ह फोटो/i.test([d.label,d.displayLabel,d.note].join(' '))))return send(res,400,{error:'Choose an applicable checklist document'});
      const name=safeFileName(String(b.name||'').trim().replace(/\.(pdf|jpe?g|png)$/i,'')||b.label)+extname(doc.file_name);
      await run('UPDATE documents SET doc_type=$label,file_name=$name WHERE id=$id',{$label:b.label,$name:name,$id:doc.id});
      await run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:id('aud'),$actor:user.id,$action:'document.classify',$type:'document',$entity:doc.id,$reason:doc.doc_type+' to '+b.label,$at:now()});
      await recomputeCase(c.id);
      return send(res,200,{ok:true});
    }
    if (req.method === 'POST' && caseMatch[2] === 'finish-uploads') {
      const details = json(c,'details_json',{}), batch = details[INTAKE_UPLOADS];
      if (batch) {
        const state = uploadBatchState(details, await all("SELECT id,state FROM documents WHERE case_id=$id AND state='uploaded'",{$id:c.id}));
        if (state.completed !== state.total) return send(res,409,{error:`Documents are still uploading: ${state.completed} of ${state.total} complete.`,uploads:state});
        const missing = await missingDocuments(c);
        if (missing.length) return send(res,409,{error:'Required documents are missing.',missingDocuments:missing});
        if(batch.deferred){
          const {suggestions={},scanPending,scanComplete}=await body(req);
          const late=batch.finalized;
          if(late && (!scanComplete || batch.scanStatus!=='pending' || ['Closed','Delivered','Cancelled'].includes(c.status)))return send(res,200,{ok:true,case:await caseRow(c)});
          if(late && c.sales_user_id!==user.id)return send(res,403,{error:'Only the uploader may finish identification.'});
          const checklist=caseChecklist(c,await one('SELECT id,documents_json FROM variants WHERE id=$id',{$id:c.variant_id}));
          let other=0;
          const counts=new Map();
          for(const file of batch.files.filter(f=>f.docType==='Other Documents')){
            const match=checklist.find(d=>d.label===suggestions?.[file.key] && matchesIntake(d.when,details) && !/live photo|लाइव्ह फोटो/i.test([d.label,d.displayLabel,d.note].join(' ')));
            const label=match?.label || 'Other Documents';
            counts.set(label,(counts.get(label)||0)+1);
            const name=match?safeFileName(label).slice(0,145)+' '+counts.get(label):'Other Documents '+(++other);
            if(late && !match)continue;
            await run("UPDATE documents SET doc_type=$label,file_name=$name WHERE id=$id AND case_id=$case AND doc_type='Other Documents' AND state='uploaded'",{$label:label,$name:name+({'image/jpeg':'.jpg','image/png':'.png','application/pdf':'.pdf'})[file.mimeType],$id:file.documentId,$case:c.id});
          }
          if(details._intakeVersion==='pro')batch.scanStatus=scanPending && !late?'pending':other?'review':'complete';
        }
        batch.finalized = true;
        c.details_json = JSON.stringify(details);
        await run('UPDATE cases SET details_json=$details WHERE id=$id',{$details:c.details_json,$id:c.id});
        await run('UPDATE upload_intents SET expires_at=$at WHERE case_id=$id AND completed_at IS NULL',{$at:now(),$id:c.id});
      }
      await recomputeCase(c.id);
      await notifyCaseUpdate(await one('SELECT * FROM cases WHERE id=$id',{$id:c.id}),user,batch?.scanStatus==='review'?'Compiled documents need manual review':'Documents updated');
      return send(res,200,{ok:true,case:await caseRow(await one('SELECT * FROM cases WHERE id=$id',{$id:c.id}))});
    }
    if (req.method === 'POST' && caseMatch[2] === 'upload-url') {
      const b = await body(req);
      if (!storageEnabled()) return send(res,503,{error:'Private cloud document storage is not configured.'});
      if (['Closed','Delivered','Cancelled'].includes(c.status)) return send(res,409,{error:'This case is closed for uploads'});
      const variant = await one('SELECT id,documents_json FROM variants WHERE id=$id',{$id:c.variant_id});
      if (b.docType === RECEIVED_DOCUMENT_TYPE ? !['backoffice','admin'].includes(user.role) || c.status !== 'Document Received' : !(b.docType==='Other Documents' && json(c,'details_json',{})[INTAKE_UPLOADS]?.deferred) && !caseChecklist(c,variant).some(d => d.label === b.docType)) return send(res,403,{error:'Document type or role is not allowed for this case.'});
      if (typeof b.fileName !== 'string' || !b.fileName || b.fileName.length > 255 || !['image/jpeg','image/png','application/pdf'].includes(b.mimeType) || !Number.isInteger(b.size) || b.size <= 0 || b.size > 10000000) return send(res,400,{error:'Choose JPG, PNG or PDF up to 10 MB.'});
      const uploadId = id('upload'), path = `staging/${c.id}/${randomUUID()}`;
      const {data,error} = await storage().createSignedUploadUrl(path);
      if (error) throw Object.assign(new Error('Could not authorize the document upload.'),{status:502});
      await run('INSERT INTO upload_intents VALUES ($id,$case,$user,$type,$name,$mime,$size,$path,$expires,NULL)',{$id:uploadId,$case:c.id,$user:user.id,$type:b.docType,$name:b.fileName,$mime:b.mimeType,$size:b.size,$path:path,$expires:new Date(Date.now()+2*3600000).toISOString()});
      return send(res,201,{uploadId,uploadUrl:data.signedUrl});
    }
    if (req.method === 'POST' && caseMatch[2] === 'documents') return body(req).then(async b => {
      let intent;
      if (b.uploadId) {
        intent = await one('SELECT * FROM upload_intents WHERE id=$id AND case_id=$case AND (user_id=$user OR $admin=1)',{$id:b.uploadId,$case:c.id,$user:user.id,$admin:user.role==='admin'?1:0});
        if (intent) Object.assign(b,{docType:intent.doc_type,fileName:intent.file_name,mimeType:intent.mime_type,size:intent.size});
        if (!intent) return send(res,404,{error:'Upload authorization not found.'});
        if (intent.completed_at) {
          const saved = await one('SELECT id FROM documents WHERE storage_path=$path',{$path:`supabase://${intent.storage_path}`});
          if (saved?.id) await recordIntakeUpload(c,b,saved.id);
          return send(res,200,{ok:true,documentId:saved?.id,case:await caseRow(c)});
        }
        if (intent.expires_at < now() && user.role!=='admin') return send(res,409,{error:'Upload authorization expired. Select the file again.'});
        Object.assign(b,{docType:intent.doc_type,fileName:intent.file_name,mimeType:intent.mime_type,size:intent.size});
      } else if (process.env.VERCEL) return send(res,400,{error:'Use the signed cloud upload flow for documents.'});
      if (json(c,'details_json',{})[INTAKE_UPLOADS]?.finalized === false && !b.uploadKey) return send(res,409,{error:'This case is still uploading its original documents. Use the background upload queue to retry.'});
      const manifestFile = uploadManifestEntry(json(c,'details_json',{}), b.uploadKey, b);
      if (manifestFile?.documentId && await one("SELECT id FROM documents WHERE id=$id AND case_id=$case AND state='uploaded'",{$id:manifestFile.documentId,$case:c.id})) {
        if (intent) await run('UPDATE upload_intents SET completed_at=$at WHERE id=$id',{$at:now(),$id:intent.id});
        return send(res,200,{ok:true,documentId:manifestFile.documentId});
      }
      if (['Closed','Delivered','Cancelled'].includes(c.status)) return send(res, 409, { error: 'This case is closed for uploads' });
      const variant = (await one('SELECT id,documents_json FROM variants WHERE id=$id', { $id: c.variant_id }));
      const allowed = caseChecklist(c,variant).map(d => d.label);
      const isReceivedDocument = b.docType === RECEIVED_DOCUMENT_TYPE;
      if(isPublicCustomer(user)&&!manifestFile){
        const detail=await caseDetailData(c,user);
        if(['Rejected','Cancelled','Closed','Delivered'].includes(c.status)||detail.case.reupload?.pending&&!detail.case.reupload.requestedTypes.includes(b.docType))return send(res,403,{error:'Only requested items may be corrected.'});
      }
      const multiple = !isReceivedDocument;
      if (isReceivedDocument && (user.role==='backoffice' && c.backoffice_user_id!==user.id || !['backoffice','admin'].includes(user.role) || c.status !== 'Document Received')) {
        return send(res, 403, { error: 'The received document can only be uploaded by back office when the status is Document Received' });
      }
      if (!isReceivedDocument && !(manifestFile && b.docType==='Other Documents') && !allowed.includes(b.docType)) return send(res, 400, { error: 'Document type is not in this checklist' });
      if (typeof b.fileName !== 'string' || !b.fileName || b.fileName.length > 255) return send(res, 400, { error: 'A valid file name is required' });
      if (!['image/jpeg','image/png','application/pdf'].includes(b.mimeType) || Number(b.size) > 10_000_000) return send(res, 400, { error: 'Only JPG, PNG, or PDF up to 10 MB is allowed' });
      const customer = (await one('SELECT * FROM customers WHERE id=$id', { $id: c.customer_id }));
      const safeName = b.docType==='Other Documents' ? safeFileName(b.fileName) : `${b.docType}${multiple ? ' - ' + randomUUID().slice(0,8) : ''} - ${customer.name} - ${c.ref}${extname(b.fileName) || '.bin'}`.replace(/[\\/:*?"<>|]/g, '-');
      const content = intent ? await readStorage(intent.storage_path) : Buffer.from(b.content || '', 'base64');
      if (!content.length || content.length > 10_000_000) return send(res, 400, { error: 'Uploaded file content is empty or exceeds 10 MB' });
      if (manifestFile && content.length !== manifestFile.size) return send(res,400,{error:'Upload size does not match the saved document manifest.'});
      if (intent && content.length !== intent.size) return send(res,400,{error:'Upload size does not match the selected document.'});
      const signatureOK = b.mimeType === 'application/pdf' ? content.subarray(0, 5).toString() === '%PDF-' : b.mimeType === 'image/png' ? content.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : content[0] === 255 && content[1] === 216 && content[2] === 255;
      if (!signatureOK) {
        if (intent) await run('UPDATE upload_intents SET expires_at=$at WHERE id=$id',{$at:now(),$id:intent.id});
        return send(res, 400, { error: 'File content does not match JPG, PNG, or PDF format' });
      }
      let storage;
      if (storageEnabled()) {
        const path = intent ? intent.storage_path : `cases/${c.id}/${randomUUID()}/${safeFileName(safeName)}`;
        if (!intent) await writeStorage(path,content,b.mimeType);
        storage = `supabase://${path}`;
      } else {
        const folder = join(DEMO_ROOT, 'documents', c.id);
        mkdirSync(folder, { recursive: true });
        storage = join(folder, `${randomUUID()} - ${safeFileName(safeName)}`);
        writeFileSync(storage, content);
      }
      const old = (await one('SELECT MAX(version) v FROM documents WHERE case_id=$id AND doc_type=$t', { $id: c.id, $t: b.docType }))?.v || 0;
      if (old && !multiple) (await run('UPDATE documents SET state=$replaced WHERE case_id=$id AND doc_type=$t AND state!=$replaced', { $id: c.id, $t: b.docType, $replaced: 'replaced' }));
      const documentId = id('doc');
      (await run('INSERT INTO documents VALUES ($id,$case_id,$doc_type,$file_name,$mime_type,$size,$storage,$drive,$state,$version,$created)', { $id: documentId, $case_id: c.id, $doc_type: b.docType, $file_name: safeName, $mime_type: b.mimeType, $size: content.length, $storage: storage, $drive: '', $state: 'uploaded', $version: old + 1, $created: now() }));
      if (intent) await run('UPDATE upload_intents SET completed_at=$at WHERE id=$id',{$id:intent.id,$at:now()});
      await recordIntakeUpload(c,b,documentId);
      if(intent && intent.user_id!==user.id && user.role==='admin') await run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:id('aud'),$actor:user.id,$action:'document.upload_recover',$type:'document',$entity:documentId,$reason:`Recovered the existing private-storage upload for ${c.ref}; size and file format verified.`,$at:now()});
      if (intent && !multiple) await run('UPDATE upload_intents SET expires_at=$at WHERE case_id=$case AND doc_type=$type AND completed_at IS NULL',{$at:now(),$case:c.id,$type:b.docType});
      if (b.deferMirrors) return send(res,201,{ok:true,documentId});
      await recomputeCase(c.id);
      await notifyCaseUpdate(await one('SELECT * FROM cases WHERE id=$id',{$id:c.id}),user,'Document uploaded');
      send(res, 201, { ok: true, documentId, case: (await caseRow((await one('SELECT * FROM cases WHERE id=$id', { $id: c.id })))) });
    });
    if (req.method === 'POST' && caseMatch[2] === 'payment-order') {
      if (!['sales','admin'].includes(user.role)) return send(res,403,{error:'Only sales or admin can open checkout'});
      const p = await paymentSystem.createOrder(c,user,{individual:(await body(req)).individual===true});
      await recomputeCase(c.id);
      return send(res,201,await paymentSystem.detail(p.id,user));
    }
    if (req.method === 'POST' && caseMatch[2] === 'verify-payment') return send(res,403,{error:'Use administrator receiving-account verification in Payments'});
    if (req.method === 'POST' && caseMatch[2] === 'payment-exception') {
      if(user.role !== 'admin') return send(res,403,{error:'Admin access required'});
      const b=await body(req),reason=String(b.reason || '').trim();
      if(!reason || reason.length>1000) return send(res,400,{error:'Enter an approval reason up to 1000 characters.'});
      if(['Cancelled','Rejected','Closed','Delivered','Deleted'].includes(c.status)) return send(res,409,{error:'This case is closed for payment approval.'});
      const decision=b.decision??'pending',paid=decision==='paid';
      if(!['paid','pending'].includes(decision))return send(res,400,{error:'Select paid or pending.'});
      if(adminApproved(c)&&!paid)return send(res,200,await caseDetailData(c,user));
      const row=await caseRow(c);
      if(paid&&row.adminPaymentApproval?.decision==='paid')return send(res,200,await caseDetailData(c,user));
      if(row.cashPayment&&(row.cashPayment.processingAllowed||!row.cashReceipts.some(p=>p.method==='Paid to Other QR'&&p.status==='AWAITING_VERIFICATION')))
        return send(res,409,{error:'Main Branch cash cases are handled automatically.'});
      if(row.payment_state==='paid') return send(res,409,{error:'Payment is already confirmed.'});
      if(caseQuote(c) && !caseQuote(c).amount) return send(res,409,{error:'Set the case price before approving pending payment.'});
      const stamp=now(),details=json(c,'details_json',{});
      const approval={by:user.id,at:stamp,reason,decision};
      if(paid){
        approval.paymentId=await paymentSystem.approvePaid(c,user,{...b,reason});
        delete details[ADMIN_APPROVAL_KEY];
        details[ADMIN_PAID_KEY]=approval;
      }else details[ADMIN_APPROVAL_KEY]=approval;
      const label=paid?ADMIN_PAID_STATUS:ADMIN_PENDING_STATUS;
      const status=c.backoffice_user_id || ['Correction Required','Customer Action Required'].includes(c.status)?c.status:label;
      await run('UPDATE cases SET details_json=$details,status=$status,updated_at=$at WHERE id=$id',{$id:c.id,$details:JSON.stringify(details),$status:status,$at:stamp});
      await run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:id('aud'),$actor:user.id,$action:'case.approve_payment_'+decision,$type:'case',$entity:c.id,$reason:reason,$at:stamp});
      await run('INSERT INTO notes VALUES ($id,$case,$actor,$old,$new,$note,$vis,$next,$at)',{$id:id('note'),$case:c.id,$actor:user.id,$old:c.status,$new:status,$note:`${label}. ${reason}`,$vis:'sales',$next:'',$at:stamp});
      await recomputeCase(c.id);
      const updated=await one('SELECT * FROM cases WHERE id=$id',{$id:c.id});
      await notifyCaseUpdate(updated,user,label);
      return send(res,200,await caseDetailData(updated,user));
    }
    if (req.method === 'POST' && caseMatch[2] === 'claim') {
      if (user.role !== 'backoffice') return send(res, 403, { error: 'Only back office can accept cases' });
      if (!(await documentGate(c, res))) return;
      if (!(await processingGate(c,res))) return;
      const claimable=[ADMIN_PENDING_STATUS,ADMIN_PAID_STATUS,'Ready for Assignment','Assigned','Document Review','Ready to Submit','Submitted to Official Portal','Under Government Review','Customer Action Required','Document Received','Correction Required','Approved','Application Resubmitted','Rejected'];
      if(!claimable.includes(c.status)) return send(res,409,{error:'Case is not ready to accept'});
      const status=['Ready for Assignment',ADMIN_PENDING_STATUS,ADMIN_PAID_STATUS].includes(c.status)?'Assigned':c.status;
      const result=await run('UPDATE cases SET backoffice_user_id=$u,status=$status,updated_at=$at WHERE id=$id AND backoffice_user_id IS NULL AND status=$old',{$u:user.id,$status:status,$at:now(),$id:c.id,$old:c.status});
      if(!result.changes) return send(res,409,{error:'Case was already accepted or is not ready'});
      await run('INSERT INTO notes VALUES ($id,$case,$actor,$old,$new,$note,$vis,$next,$at)',{$id:id('note'),$case:c.id,$actor:user.id,$old:c.status,$new:status,$note:`Case accepted by ${user.name}`,$vis:'sales',$next:'',$at:now()});
      await notifyCaseUpdate({...c,backoffice_user_id:user.id},user,`Case accepted by ${user.name}`,status);
      await syncCase(c.id);
      return send(res,200,{case:await caseRow(await one('SELECT * FROM cases WHERE id=$id',{$id:c.id}))});
    }
    if (req.method === 'POST' && caseMatch[2] === 'submit-received-document') {
      if (!['backoffice','admin'].includes(user.role)) return send(res, 403, { error: 'Only back office or admin can complete cases' });
      if (!(await documentGate(c, res))) return;
      if (!(await processingGate(c,res))) return;
      if(c.status==='Closed')return send(res,200,{case:await caseRow(c)});
      if (c.status !== 'Document Received') return send(res, 400, { error: 'Only a case with a received document can be completed' });
      const receivedDocument = (await one('SELECT id FROM documents WHERE case_id=$id AND doc_type=$type AND state!=$replaced ORDER BY created_at DESC LIMIT 1', { $id: c.id, $type: RECEIVED_DOCUMENT_TYPE, $replaced: 'replaced' }));
      if (!receivedDocument) return send(res, 400, { error: 'Upload the received document before submitting this case' });
      const at = now();
      (await run('UPDATE cases SET status=$status,completed_at=$at,updated_at=$at WHERE id=$id', { $status: 'Closed', $at: at, $id: c.id }));
      (await run('INSERT INTO notes VALUES ($id,$case,$actor,$old,$new,$note,$vis,$next,$at)', { $id: id('note'), $case: c.id, $actor: user.id, $old: c.status, $new: 'Closed', $note: 'Application complete; completed application document submitted', $vis: 'sales', $next: '', $at: at }));
      const balance=await paymentSystem.cash.summary(c.id);
      if(balance?balance.releaseAllowed:c.payment_state==='paid')await notifyCaseUpdate(c,user,'Application Complete - document available','Closed');
      (await syncCase(c.id));
      return send(res, 200, { case: (await caseRow((await one('SELECT * FROM cases WHERE id=$id', { $id: c.id })))) });
    }
    if (req.method === 'POST' && caseMatch[2] === 'progress') return body(req).then(async b => {
      if (!['backoffice','admin'].includes(user.role)) return send(res, 403, { error: 'Only back office or admin can update progress' });
      if (user.role==='backoffice' && c.backoffice_user_id!==user.id) return send(res,409,{error:'Accept the case before updating its status.'});
      if (['Closed','Delivered'].includes(b.status)) return send(res,400,{error:'Upload and submit the completed application document to complete this application.'});
      if (!transitions[c.status]?.includes(b.status)) return send(res, 400, { error: `Cannot move from ${c.status} to ${b.status}` });
      if (!['Awaiting Documents','Correction Required','Customer Action Required','Rejected','Cancelled'].includes(b.status) && !(await documentGate(c, res))) return;
      if (!['Awaiting Documents','Awaiting Payment','Correction Required','Customer Action Required','Rejected','Cancelled'].includes(b.status) && !(await processingGate(c,res))) return;
      if (['Awaiting Documents','Correction Required','Customer Action Required','Rejected','Cancelled'].includes(b.status) && !String(b.note || '').trim()) return send(res, 400, { error: 'A reason is required' });
      (await run('UPDATE cases SET status=$s,follow_up_date=$f,official_reference=COALESCE($r,official_reference),completed_at=CASE WHEN $s IN ($delivered,$closed) THEN $at ELSE completed_at END,updated_at=$at WHERE id=$id', { $s: b.status, $f: b.followUpDate || null, $r: b.officialReference || null, $delivered: 'Delivered', $closed: 'Closed', $at: now(), $id: c.id }));
      let nextAction=b.nextAction || '';
      if (correctionStatuses.includes(b.status) && (b.status==='Correction Required' || !correctionStatuses.includes(c.status))) {
        const baseline=await all("SELECT id FROM documents WHERE case_id=$id AND state='uploaded'",{$id:c.id});
        nextAction=JSON.stringify({type:'reupload_request',documentTypes:[],baselineDocumentIds:baseline.map(doc=>doc.id),instructions:nextAction});
      }
      const savedNote={id:id('note'),case_id:c.id,actor_id:user.id,actor:user.name,old_status:c.status,new_status:b.status,note:b.note || '',visibility:(correctionStatuses.includes(b.status) || b.status==='Rejected')?'sales':b.visibility || 'sales',next_action:nextAction,created_at:now()};
      (await run('INSERT INTO notes VALUES ($id,$case,$actor,$old,$new,$note,$vis,$next,$at)', { $id:savedNote.id,$case:c.id,$actor:user.id,$old:c.status,$new:b.status,$note:savedNote.note,$vis:savedNote.visibility,$next:savedNote.next_action,$at:savedNote.created_at }));
      await notifyCaseUpdate(c,user,b.status === 'Correction Required' ? 'Returned to sales for correction' : 'Case status updated',b.status);
      (await syncCase(c.id));
      const item=await caseRow(await one('SELECT * FROM cases WHERE id=$id',{$id:c.id}));
      if (correctionStatuses.includes(b.status)) item.reupload=reuploadState(item,await all('SELECT * FROM documents WHERE case_id=$id',{$id:c.id}),await all('SELECT * FROM notes WHERE case_id=$id ORDER BY created_at',{$id:c.id}));
      send(res, 200, { note:savedNote, case:item });
    });
  }
  if(req.method==='GET'&&url.pathname==='/api/admin/independent-customers'){
    if(user.role!=='admin')return send(res,403,{error:'Admin access required'});
    const accounts=await all(`SELECT a.user_id,a.mobile,p.payload FROM customer_accounts a
      LEFT JOIN app_records p ON p.id='profile:' || a.user_id`);
    const directory=new Map(accounts.map(a=>[a.user_id,{
      name:JSON.parse(a.payload||'{}').name||'Customer',mobile:a.mobile,registered:true,requests:[]
    }]));
    const requests=await all(`SELECT c.sales_user_id,c.id,c.ref,c.status,c.created_at,s.name AS service,
      cu.name,cu.mobile FROM cases c JOIN users u ON u.id=c.sales_user_id
      JOIN services s ON s.id=c.service_id JOIN customers cu ON cu.id=c.customer_id
      WHERE u.role='customer' AND c.status!='Deleted' ORDER BY c.created_at DESC`);
    for(const {sales_user_id:id,name,mobile,...request} of requests){
      if(!directory.has(id))directory.set(id,{name,mobile,registered:false,requests:[]});
      directory.get(id).requests.push(request);
    }
    return send(res,200,{customers:[...directory.values()].sort((a,b)=>a.name.localeCompare(b.name))},{'Cache-Control':'private, no-store'});
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/dashboard') {
    if (user.role !== 'admin') return send(res, 403, { error: 'Admin access required' });
    const period = analyticsPeriod(url.searchParams.get('period'));
    const params = { $start: period.start };
    const casesSummary = (await one(`SELECT SUM(CASE WHEN created_at >= $start THEN 1 ELSE 0 END) new_cases,
      SUM(CASE WHEN completed_at >= $start THEN 1 ELSE 0 END) completed,
      AVG(CASE WHEN completed_at >= $start THEN julianday(completed_at)-julianday(created_at) END) avg_turnaround
      FROM cases WHERE ${paidCaseSQL()} AND (created_at >= $start OR completed_at >= $start)`, params));
    const paymentSummary = (await one(`SELECT COUNT(*) payments,COALESCE(SUM(amount),0) collected,
      COALESCE(SUM(service_charge + tax),0) business_revenue,COALESCE(SUM(official_fee),0) official_fees
      FROM payments WHERE status IN ('PAID','verified','offline_approved') AND gateway NOT IN ('demo','acceptance_test') AND COALESCE(verified_at,created_at) >= $start`, params));
    const outstanding = 0;
    const operations = {
      active: (await one(`SELECT COUNT(*) n FROM cases WHERE ${paidCaseSQL()} AND status NOT IN ('Closed','Delivered','Cancelled','Rejected')`)).n,
      ready: (await one(`SELECT COUNT(*) n FROM cases WHERE ${paidCaseSQL()} AND status='Ready for Assignment' AND backoffice_user_id IS NULL`)).n,
      missingDocuments: (await one(`SELECT COUNT(*) n FROM cases WHERE ${paidCaseSQL()} AND document_state='missing' AND status NOT IN ('Closed','Cancelled')`)).n,
      unpaid: 0,
      followUpsDue: (await one(`SELECT COUNT(*) n FROM cases WHERE ${paidCaseSQL()} AND follow_up_date IS NOT NULL AND follow_up_date <= date('now') AND status NOT IN ('Closed','Delivered','Cancelled','Rejected')`)).n,
      overdue: (await one(`SELECT COUNT(*) n FROM cases WHERE ${paidCaseSQL()} AND due_date IS NOT NULL AND due_date < date('now') AND status NOT IN ('Closed','Delivered','Cancelled','Rejected')`)).n,
      syncFailures: (await one("SELECT COUNT(*) n FROM sync_jobs WHERE type='sheets' AND status='failed'")).n
    };
    const statusBreakdown = (await all(`SELECT status,COUNT(*) count FROM cases WHERE ${paidCaseSQL()} AND created_at >= $start GROUP BY status ORDER BY count DESC`, params));
    const serviceCases = (await all(`SELECT s.id,s.name,COUNT(c.id) cases,
      SUM(CASE WHEN c.completed_at >= $start THEN 1 ELSE 0 END) completed
      FROM services s LEFT JOIN cases c ON c.service_id=s.id AND c.created_at >= $start AND ${paidCaseSQL('c')}
      GROUP BY s.id ORDER BY cases DESC`, params));
    const serviceMoney = (await all(`SELECT c.service_id,COALESCE(SUM(p.amount),0) collected,COALESCE(SUM(p.service_charge+p.tax),0) revenue
      FROM payments p JOIN cases c ON c.id=p.case_id
      WHERE p.status IN ('PAID','verified','offline_approved') AND p.gateway NOT IN ('demo','acceptance_test') AND COALESCE(p.verified_at,p.created_at) >= $start GROUP BY c.service_id`, params));
    const moneyByService = new Map(serviceMoney.map(row => [row.service_id, row]));
    const servicePerformance = serviceCases.map(row => ({ ...row, collected: moneyByService.get(row.id)?.collected || 0, revenue: moneyByService.get(row.id)?.revenue || 0 }));
    const salesPerformance = (await all(`SELECT u.id,u.name,u.role,COUNT(DISTINCT c.id) cases,
      SUM(CASE WHEN c.completed_at >= $start THEN 1 ELSE 0 END) completed,
      COALESCE((SELECT SUM(p.amount) FROM payments p JOIN cases pc ON pc.id=p.case_id WHERE pc.sales_user_id=u.id AND p.status IN ('PAID','verified','offline_approved') AND p.gateway NOT IN ('demo','acceptance_test') AND COALESCE(p.verified_at,p.created_at) >= $start),0) collected
      FROM users u LEFT JOIN cases c ON c.sales_user_id=u.id AND c.created_at >= $start AND ${paidCaseSQL('c')}
      WHERE u.role='sales' AND u.active=1 GROUP BY u.id ORDER BY collected DESC,cases DESC`, params));
    const backofficePerformance = (await all(`SELECT u.id,u.name,u.role,COUNT(DISTINCT CASE WHEN c.updated_at >= $start THEN c.id END) assigned,
      SUM(CASE WHEN c.completed_at >= $start THEN 1 ELSE 0 END) completed,
      SUM(CASE WHEN c.status NOT IN ('Closed','Delivered','Cancelled','Rejected') AND c.payment_state='paid' THEN 1 ELSE 0 END) active
      FROM users u LEFT JOIN cases c ON c.backoffice_user_id=u.id AND ${paidCaseSQL('c')}
      WHERE u.role='backoffice' AND u.active=1 GROUP BY u.id ORDER BY completed DESC,assigned DESC`, params));
    const bucket = period.group === 'day' ? "date(created_at)" : "strftime('%Y-%m',created_at)";
    const paymentBucket = period.group === 'day' ? "date(COALESCE(verified_at,created_at))" : "strftime('%Y-%m',COALESCE(verified_at,created_at))";
    const caseTrend = (await all(`SELECT ${bucket} bucket,COUNT(*) cases FROM cases WHERE ${paidCaseSQL()} AND created_at >= $start GROUP BY bucket ORDER BY bucket`, params));
    const paymentTrend = (await all(`SELECT ${paymentBucket} bucket,COALESCE(SUM(amount),0) collected FROM payments WHERE status IN ('PAID','verified','offline_approved') AND gateway NOT IN ('demo','acceptance_test') AND COALESCE(verified_at,created_at) >= $start GROUP BY bucket ORDER BY bucket`, params));
    const trendMap = new Map(caseTrend.map(row => [row.bucket, { bucket: row.bucket, cases: row.cases, collected: 0 }]));
    for (const row of paymentTrend) trendMap.set(row.bucket, { ...(trendMap.get(row.bucket) || { bucket: row.bucket, cases: 0 }), collected: row.collected });
    const recentPayments = (await all(`SELECT p.id,p.amount,p.status,p.gateway,p.transaction_id,p.verified_at,c.ref,cu.name customer
      FROM payments p JOIN cases c ON c.id=p.case_id JOIN customers cu ON cu.id=c.customer_id
      WHERE p.status IN ('PAID','verified','offline_approved') AND p.gateway NOT IN ('demo','acceptance_test') AND COALESCE(p.verified_at,p.created_at) >= $start
      ORDER BY COALESCE(p.verified_at,p.created_at) DESC LIMIT 10`, params));
    return send(res, 200, {
      period,
      metrics: {
        newCases: casesSummary.new_cases || 0, completed: casesSummary.completed || 0,
        averageTurnaroundDays: Math.round((casesSummary.avg_turnaround || 0) * 10) / 10,
        payments: paymentSummary.payments || 0, collected: paymentSummary.collected || 0,
        businessRevenue: paymentSummary.business_revenue || 0, officialFees: paymentSummary.official_fees || 0,
        outstanding
      },
      operations, statusBreakdown, servicePerformance,
      staffPerformance: { sales: salesPerformance, backoffice: backofficePerformance },
      trend: [...trendMap.values()].sort((a,b) => a.bucket.localeCompare(b.bucket)),
      recentPayments,
      integrations: { sheets: process.env.SHEETS_MODE === 'live' }
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/performance') {
    if (user.role !== 'admin') return send(res,403,{error:'Admin access required'});
    const role=url.searchParams.get('role');
    if (!['sales','backoffice'].includes(role)) return send(res,400,{error:'Choose sales or backoffice performance.'});
    let period=analyticsPeriod(url.searchParams.get('period'));
    if(url.searchParams.get('period')==='custom') {
      const from=url.searchParams.get('from'),to=url.searchParams.get('to');
      const valid=v=>/^\d{4}-\d{2}-\d{2}$/.test(v || '') && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10)===v;
      if(!valid(from) || !valid(to) || from>to) return send(res,400,{error:'Choose a valid start and end date, with start before end.'});
      period={key:'custom',start:new Date(from+'T00:00:00+05:30').toISOString(),end:new Date(Date.parse(to+'T00:00:00+05:30')+86400000).toISOString()};
    }
    const employees=await all('SELECT id,name,username,role,active FROM users WHERE role=$role ORDER BY active DESC,name',{$role:role});
    const employeeId=url.searchParams.get('employee');
    const employee=employeeId?employees.find(e=>e.id===employeeId):employees[0];
    if(employeeId && !employee) return send(res,404,{error:'Employee not found in this role.'});
    if(!employee) return send(res,200,{employees,report:null});
    const owner=role==='sales'?'sales_user_id':'backoffice_user_id';
    const [work,payments,notes]=await Promise.all([
      all(`SELECT c.*,s.name service_name,v.name variant_name,cu.name customer_name FROM cases c JOIN services s ON s.id=c.service_id JOIN variants v ON v.id=c.variant_id JOIN customers cu ON cu.id=c.customer_id WHERE c.${owner}=$employee AND ${paidCaseSQL('c')}`,{$employee:employee.id}),
      all(`SELECT p.* FROM payments p JOIN cases c ON c.id=p.case_id WHERE c.${owner}=$employee AND p.status IN ('PAID','verified','offline_approved') AND p.gateway NOT IN ('demo','acceptance_test')`,{$employee:employee.id}),
      all(`SELECT n.case_id,n.actor_id,n.new_status,n.created_at FROM notes n JOIN cases c ON c.id=n.case_id WHERE c.${owner}=$employee AND ${paidCaseSQL('c')}`,{$employee:employee.id})
    ]);
    return send(res,200,{employees,report:staffPerformance({employee,cases:work,payments,notes,period})});
  }
  const employeeMatch=url.pathname.match(/^\/api\/admin\/employees\/([^/]+)$/);
  if(employeeMatch && ['PATCH','DELETE'].includes(req.method)) {
    if(user.role!=='admin') return send(res,403,{error:'Admin access required'});
    return send(res,200,await staffAccounts.change(employeeMatch[1],user,req.method,req.method==='PATCH'?await body(req):{}));
  }
  if (url.pathname === '/api/admin/employees') {
    if (user.role !== 'admin') return send(res, 403, { error: 'Admin access required' });
    if (req.method === 'POST') return body(req).then(async b => {
      const username = String(b.username || '').trim().toLowerCase();
      const name = String(b.name || '').trim();
      if (/\p{N}/u.test(name)) return send(res, 400, { error: 'Name cannot contain numbers' });
      if (!['sales','backoffice'].includes(b.role) || !name || name.length > 100 || !/^[a-z0-9._-]{3,50}$/.test(username) || typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 128) return send(res, 400, { error: 'Enter a name, sales/back-office role, username (3–50 letters, numbers, dots, underscores or hyphens), and password (8–128 characters).' });
      if ((await one('SELECT id FROM users WHERE username=$username COLLATE NOCASE', { $username: username }))) return send(res, 409, { error: 'Username already exists' });
      const employee = { id: id('usr'), username, name, role: b.role, active: 1 };
      (await run('INSERT INTO users VALUES ($id,$username,$name,$role,$hash,1,$at)', { $id: employee.id, $username: username, $name: name, $role: b.role, $hash: hashPassword(b.password), $at: now() }));
      (await run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)', { $id: id('aud'), $actor: user.id, $action: 'employee.create', $type: 'user', $entity: employee.id, $reason: b.role, $at: now() }));
      return send(res, 201, { employee });
    });
    if (req.method === 'GET') {
      let period = analyticsPeriod(url.searchParams.get('period'));
      if (url.searchParams.get('period') === 'custom') {
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        const valid = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') && !isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
        if (!valid(from) || !valid(to) || from > to) return send(res, 400, { error: 'Choose a valid start and end date, with start before end.' });
        period = { key: 'custom', start: new Date(from + 'T00:00:00+05:30').toISOString(), end: new Date(Date.parse(to + 'T00:00:00+05:30') + 86400000).toISOString() };
      }
      const within = value => value && value >= period.start && value < period.end;
      const work = (await all(`SELECT * FROM cases WHERE ${paidCaseSQL()}`));
      const payments = (await all("SELECT p.*,c.sales_user_id FROM payments p JOIN cases c ON c.id=p.case_id WHERE p.status IN ('PAID','verified','offline_approved') AND p.gateway NOT IN ('demo','acceptance_test')"));
      const activity = (await all(`SELECT actor_id,case_id,created_at FROM notes WHERE case_id IN (SELECT id FROM cases WHERE ${paidCaseSQL()})`));
      const employees = (await all("SELECT id,username,name,role,active FROM users WHERE role IN ('sales','backoffice') AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.entity_id=users.id AND a.action='employee.delete') ORDER BY role,name")).map(employee => {
        const owned = work.filter(c => c[employee.role === 'sales' ? 'sales_user_id' : 'backoffice_user_id'] === employee.id);
        const completed = owned.filter(c => within(c.completed_at) && ['Closed','Delivered'].includes(c.status));
        const open = owned.filter(c => !['Closed','Delivered','Cancelled','Rejected'].includes(c.status) && payments.some(payment=>payment.case_id===c.id));
        return { ...employee, cases: owned.filter(c => within(c.created_at)).length, completed: completed.length,
          collected: employee.role === 'sales' ? payments.filter(p => p.sales_user_id === employee.id && within(p.verified_at || p.created_at)).reduce((sum,p) => sum + p.amount, 0) : 0,
          handled: new Set(activity.filter(n => n.actor_id === employee.id && within(n.created_at)).map(n => n.case_id)).size,
          activeCases: open.length, overdue: open.filter(c => c.due_date && c.due_date < now().slice(0,10)).length,
          turnaround: completed.length ? Math.round(completed.reduce((sum,c) => sum + (Date.parse(c.completed_at) - Date.parse(c.created_at)) / 86400000, 0) / completed.length * 10) / 10 : null };
      });
      return send(res, 200, { period, employees });
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/users') return send(res, 200, { users: (await all("SELECT id,username,name,role,active FROM users WHERE role NOT IN ('customer','pricing') ORDER BY role,username")) });
  send(res, 404, { error: 'Not found' });
}

function staticFile(req, res, url) {
  if (!['GET','HEAD'].includes(req.method)) return send(res, 405, { error: 'Method not allowed' });
  const path = resolve('public', ['/','/customer','/customer/'].includes(url.pathname) ? 'index.html' : '.' + decodeURIComponent(url.pathname));
  if (!path.startsWith(resolve('public') + '/') && !path.startsWith(resolve('public') + '\\')) { res.writeHead(403).end(); return; }
  if (!existsSync(path)) { res.writeHead(404).end('Not found'); return; }
  const types = { '.webmanifest':'application/manifest+json', '.png':'image/png', '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.pdf':'application/pdf' };
  res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' });
  res.end(readFileSync(path));
}

async function preserveServicePrices() {
  for(const v of await all('SELECT v.*,s.slug service_slug FROM variants v JOIN services s ON s.id=v.service_id')) await run('INSERT INTO service_prices(variant_id,price,original_price,original_config) VALUES ($id,$price,$price,$original) ON CONFLICT(variant_id) DO NOTHING',{$id:v.id,$price:v.service_charge,$original:JSON.stringify({serviceCharge:v.service_charge,officialFee:v.official_fee,taxRate:v.tax_rate,...(['income-certificate','domicile-certificate','caste-certificate','police-clearance'].includes(v.service_slug) ? {testPricingExempt:true} : {})})});
}
let initialization;
const governmentTracking=createGovernmentTracking({db,requireUser,canSee,staffCanReadCase,body,send,caseDetailData,isSynthetic:c=>isAcceptanceCase(c,SESSION_SECRET)});
export async function initialize({setup = false} = {}) {
  if (setup || !db.cloud) {
    if (!db.cloud) await migrate();
    await db.transaction(async () => {
      if (db.cloud) await db.exec(readFileSync(new URL('./supabase/schema.sql', import.meta.url),'utf8'));
      if (db.cloud) await db.exec(paymentSchema);
      await seed();
      await preserveServicePrices();
      await seedServiceCatalog();
      await restoreEditedServices(db);
      await ensureGazettePricingOptions(db);
      await syncServiceOptions(db);
      await preserveServicePrices();
      // Keep simulated history, but correct cached case payment state on upgrade.
      await run("UPDATE cases SET payment_state='unpaid',status=CASE WHEN status='Ready for Assignment' THEN 'Awaiting Payment' ELSE status END WHERE payment_state='paid' AND EXISTS (SELECT 1 FROM payments WHERE payments.case_id=cases.id AND gateway='demo') AND NOT EXISTS (SELECT 1 FROM payments WHERE payments.case_id=cases.id AND status IN ('PAID','verified','offline_approved') AND gateway NOT IN ('demo','acceptance_test'))");
    });
  }
  if(db.cloud) {
    await ensureGazettePricingOptions(db);
    const ready=async()=> {
      const rows=await all("SELECT s.slug,v.name FROM variants v JOIN services s ON s.id=v.service_id JOIN service_prices p ON p.variant_id=v.id WHERE v.active=1 AND s.slug IN ('passport','domicile-certificate')");
      return rows.filter(r=>IntakeRules.availableVariant(r.slug,r.name,true)).length===5;
    };
    if(!await ready())await db.transaction(async()=>{
      await one('SELECT pg_advisory_xact_lock(73194206)');
      if(await ready())return;
      await syncServiceOptions(db,{slugs:['passport','domicile-certificate']});
      await preserveServicePrices();
    });
  }
  await ensureIndependentPricing(db);
  await db.transaction(async()=>{
    await run("INSERT INTO services VALUES ('svc_other','Other Services','other-services',0,'Custom enquiry','','By review',1) ON CONFLICT(id) DO NOTHING");
    await run("INSERT INTO variants VALUES ('var_other','svc_other','Enquiry',0,0,0,'[]','[]','',1,0) ON CONFLICT(id) DO NOTHING");
  });
  activeServiceForms = currentServiceForms(await db.all('SELECT v.id,v.name,s.slug FROM variants v JOIN services s ON s.id=v.service_id'));
  for (const setting of await all('SELECT name,value FROM integration_settings')) if(!setting.name.startsWith('SERVICE_CHECKLIST_') && !setting.name.startsWith('INTAKE_VERSION_')) process.env[setting.name] = setting.value;
  servicePrices=new Map((await all('SELECT variant_id,price,original_config FROM service_prices')).map(p=>[p.variant_id,{price:p.price,original:JSON.parse(p.original_config)}]));
}

export async function handler(req, res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('cache-control', 'no-store');
  if (!['GET','HEAD'].includes(req.method) && req.headers.origin && req.headers.origin !== APP_ORIGIN) return send(res, 403, { error: 'Request origin is not allowed' });
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    initialization ||= initialize().catch(error => { initialization = null; throw error; });
    await initialization;
    if (!url.pathname.startsWith('/api/')) return staticFile(req, res, url);
    // Portal requests run outside a database transaction; the tracker takes short
    // row locks only when claiming and storing a check.
    if(await governmentTracking.handle(req,res,url)) return;
    // Commit before sending success; a database failure must not appear successful.
    let response;
    const buffered = {
      writeHead(status, headers) { response = { status, headers }; return this; },
      end(content) { response ||= {status:200,headers:{}}; response.content = content; },
      setHeader(key,value) { res.setHeader(key,value); }
    };
    const sheetsJobs = new Set(),caseMirrorJobs=new Set();
    const documentRequest = req.method==='POST' && (url.pathname==='/api/cases' || /\/api\/cases\/[^/]+\/(documents|finish-uploads)$/.test(url.pathname));
    const workflowRequest = req.method==='POST' && /\/api\/cases\/[^/]+\/(progress|claim|payment-exception|submit-received-document|request-reupload|submit-reupload|submit-review|set-quote|remark|resume-upload)$/.test(url.pathname);
    const paymentRequest = url.pathname==='/api/sms-observer/events' || /^\/api\/payments(?:\/|$)/.test(url.pathname) || /\/(payment-order|cash-payment|discount|additional-payment)$/.test(url.pathname) || req.method==='DELETE' && /^\/api\/cases\/[^/]+$/.test(url.pathname);
    const readOnly = (req.method === 'GET' && (
      ['/api/admin/services','/api/workspace/documents','/api/health','/api/me','/api/services','/api/cases','/api/notifications','/api/customers','/api/users','/api/admin/dashboard','/api/admin/employees','/api/payments','/api/payments/cash-pending'].includes(url.pathname) ||
      /^\/api\/cases\/[^/]+(?:\/messages)?$/.test(url.pathname) || /^\/api\/documents\/[^/]+\/(download|preview|view)$/.test(url.pathname) || /^\/api\/announcements(?:\/[^/]+\/image)?$/.test(url.pathname)
    )) || (req.method === 'POST' && ['/api/login','/api/logout'].includes(url.pathname));
    const route = async () => {
      // List screens do not need to reload payment configuration or hold a
      // transaction connection while independent related records are fetched.
      if (!readOnly || url.pathname === '/api/services') {
        const [settings, prices] = await Promise.all([
          db.cloud ? all('SELECT name,value FROM integration_settings') : [],
          all('SELECT variant_id,price,original_config FROM service_prices')
        ]);
        for (const setting of settings) if(!setting.name.startsWith('SERVICE_CHECKLIST_') && !setting.name.startsWith('INTAKE_VERSION_')) process.env[setting.name] = setting.value;
        servicePrices=new Map(prices.map(p=>[p.variant_id,{price:p.price,original:JSON.parse(p.original_config)}]));
      }
      if (db.cloud && url.pathname!=='/api/payments/cash-pending' && (url.pathname==='/api/sms-observer/events' || /^\/api\/payments\//.test(url.pathname) || /\/(payment-order|discount|additional-payment)$/.test(url.pathname) || req.method==='DELETE' && /^\/api\/cases\/[^/]+$/.test(url.pathname))) await one('SELECT pg_advisory_xact_lock(73194204)');
      await routeApi(req, buffered, url);
    };
    await deferredCaseMirrors.run(caseMirrorJobs,()=>deferredSheets.run(sheetsJobs, () => readOnly && db.cloud ? route() : db.transaction(route)));
    const syncWork = async () => {
      await deferredSheets.run(sheetsJobs,async()=>{for(const caseId of caseMirrorJobs) await syncCase(caseId);});
      const reportingJobs=sheetsJobs;
      await Promise.all([...reportingJobs].map(caseId=>performSheetsSync(caseId)));
    };
    if (!paymentRequest && !documentRequest && !workflowRequest) {
      await syncWork();
      if (url.pathname === '/api/google/sheets/activate' && response.status === 200) {
        const failures = await all("SELECT entity_id,last_error FROM sync_jobs WHERE type='sheets' AND status='failed'");
        if (failures.length) throw new Error(`Workbook connected, but ${failures.length} case syncs failed: ${failures[0].last_error}`);
      }
    }
    if(url.pathname==='/api/visits' && req.method==='POST' && response.status===200){
      const visit=JSON.parse(response.content).visit;
      await plan.mirror(visit.id).catch(()=>{});
    }
    res.writeHead(response.status, {...response.headers,'cache-control':'no-store'}); res.end(response.content);
    if ((paymentRequest || documentRequest || workflowRequest) && (sheetsJobs.size || caseMirrorJobs.size)) {
      const work = syncWork().catch(error=>console.error('Deferred Sheets sync failed:',error.code || error.name));
      if (process.env.VERCEL) waitUntil(work);
    }
  } catch (error) {
    const constraint = ['23505','SQLITE_CONSTRAINT_UNIQUE'].includes(error.code) || error.errcode===2067;
    const status = error.status || (constraint ? 409 : 500);
    if (status >= 500) console.error('Request failed:', error.code || error.name);
    send(res, status, { error: constraint ? 'This reference or order is already assigned. Refresh and review the existing record.' : status >= 500 ? 'Server request failed. Check the server configuration and retry.' : error.message, ...(error.status && error.code ? {code:error.code} : {}) });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await initialize();
  initialization = Promise.resolve();
  http.createServer(handler).listen(PORT, () => console.log(`Success Online running at http://localhost:${PORT}`));
}
