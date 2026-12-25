import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PNG} from 'pngjs';
import jsQR from 'jsqr';

test('login QR scans to the production Success Online login page',()=>{
  const png=PNG.sync.read(readFileSync('public/downloads/success-online-login-qr.png'));
  const decoded=jsQR(new Uint8ClampedArray(png.data),png.width,png.height);
  assert.equal(decoded?.data,'https://success-online.vercel.app/');
  assert.match(readFileSync('public/downloads/success-online-login-qr.svg','utf8'),/<svg/);
});

test('customer QR scans to the production Success Online customer page',()=>{
  const png=PNG.sync.read(readFileSync('public/downloads/success-online-customer-qr.png'));
  const decoded=jsQR(new Uint8ClampedArray(png.data),png.width,png.height);
  assert.equal(decoded?.data,'https://success-online.vercel.app/customer');
  assert.match(readFileSync('public/downloads/success-online-customer-qr.svg','utf8'),/<svg/);
});
