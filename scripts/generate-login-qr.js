import QRCode from 'qrcode';
import {mkdirSync,writeFileSync} from 'node:fs';

export const loginUrl='https://success-online.vercel.app/';
mkdirSync('public/downloads',{recursive:true});
const options={errorCorrectionLevel:'H',margin:4,width:1024,color:{dark:'#103c35',light:'#ffffff'}};
await QRCode.toFile('public/downloads/success-online-login-qr.png',loginUrl,options);
writeFileSync('public/downloads/success-online-login-qr.svg',await QRCode.toString(loginUrl,{...options,type:'svg'}));

export const customerUrl=new URL('customer',loginUrl).href;
await QRCode.toFile('public/downloads/success-online-customer-qr.png',customerUrl,options);
writeFileSync('public/downloads/success-online-customer-qr.svg',await QRCode.toString(customerUrl,{...options,type:'svg'}));
