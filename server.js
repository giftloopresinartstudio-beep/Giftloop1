import http from 'node:http';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { DatabaseSync } from 'node:sqlite';
import nodemailer from 'nodemailer';

dotenv.config();
const root = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.join(root, 'frontend');
const port = Number(process.env.PORT || 5173);
const usersPath = path.join(root, 'data', 'users.json');
const productsPath = path.join(root, 'data', 'products.json');
const reviewsPath = path.join(root, 'data', 'reviews.json');
const placeholderReviewIds = new Set(['f53c8835-bb98-4765-8361-3a6ee66e13f8', 'd55d9620-18e7-40e9-8bdd-ed8a7a751285']);
const databasePath = path.join(root, 'data', 'giftloop.sqlite');
await fs.mkdir(path.dirname(databasePath), { recursive:true });
const db = new DatabaseSync(databasePath);
db.exec(`PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, sub TEXT NOT NULL, price REAL NOT NULL, old_price REAL NOT NULL, tag TEXT NOT NULL, img TEXT NOT NULL, images_json TEXT NOT NULL, specs_json TEXT NOT NULL, dimensions TEXT, material TEXT, published INTEGER NOT NULL, updated_at TEXT NOT NULL, sort_order INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, name TEXT NOT NULL, rating INTEGER NOT NULL, comment TEXT NOT NULL, created_at TEXT NOT NULL);`);
const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css', '.js':'text/javascript', '.json':'application/json', '.png':'image/png', '.jpg':'image/jpeg', '.svg':'image/svg+xml' };
const sessions = new Map();
const adminSessions = new Map();
const challenges = new Map();
const emailConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS && process.env.SMTP_FROM);
const mailer = emailConfigured ? nodemailer.createTransport({
  host:process.env.SMTP_HOST,
  port:Number(process.env.SMTP_PORT || 587),
  secure:process.env.SMTP_SECURE === 'true',
  auth:{ user:process.env.SMTP_USER, pass:process.env.SMTP_PASS },
}) : null;
const hash = (password, salt = crypto.randomBytes(16).toString('hex')) => ({ salt, hash:crypto.scryptSync(password, salt, 64).toString('hex') });
const safeEqual = (a,b) => { const x=Buffer.from(a), y=Buffer.from(b); return x.length===y.length && crypto.timingSafeEqual(x,y); };
const tokenHash = token => crypto.createHash('sha256').update(token).digest('hex');
function readLegacyJson(file) { try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return []; } }
function migrateLegacyJson() {
  if (db.prepare('SELECT 1 FROM app_meta WHERE key=?').get('legacy_json_import_v1')) return;
  const insertUser=db.prepare('INSERT OR IGNORE INTO users(email,name,phone,salt,password_hash,created_at) VALUES(?,?,?,?,?,?)');
  const insertProduct=db.prepare('INSERT OR IGNORE INTO products(id,name,category,sub,price,old_price,tag,img,images_json,specs_json,dimensions,material,published,updated_at,sort_order) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const insertReview=db.prepare('INSERT OR IGNORE INTO reviews(id,name,rating,comment,created_at) VALUES(?,?,?,?,?)');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const u of readLegacyJson(usersPath)) insertUser.run(u.email,u.name,u.phone||'',u.salt,u.passwordHash,u.createdAt||new Date().toISOString());
    const products=readLegacyJson(productsPath);
    products.forEach((p,i)=>insertProduct.run(p.id,p.name,p.category,p.sub,p.price,p.old,p.tag,p.img,JSON.stringify(p.images||[p.img]),JSON.stringify(p.specs||[]),p.dimensions||null,p.material||null,p.published?1:0,p.updatedAt||new Date().toISOString(),products.length-i));
    for (const r of readLegacyJson(reviewsPath)) insertReview.run(r.id,r.name,r.rating,r.comment,r.createdAt||new Date().toISOString());
    db.prepare('INSERT INTO app_meta(key,value) VALUES(?,?)').run('legacy_json_import_v1',new Date().toISOString());
    db.exec('COMMIT');
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}
migrateLegacyJson();
const readUsers = async () => db.prepare('SELECT email,name,phone,salt,password_hash AS passwordHash,created_at AS createdAt FROM users ORDER BY rowid').all();
const writeUsers = async users => { const stmt=db.prepare('INSERT INTO users(email,name,phone,salt,password_hash,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(email) DO UPDATE SET name=excluded.name,phone=excluded.phone,salt=excluded.salt,password_hash=excluded.password_hash,created_at=excluded.created_at');db.exec('BEGIN IMMEDIATE');try{for(const u of users)stmt.run(u.email,u.name,u.phone||'',u.salt,u.passwordHash,u.createdAt||new Date().toISOString());db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e} };
const cookie = (sid, maxAge) => `giftloop_session=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${process.env.NODE_ENV==='production'?'; Secure':''}`;
const securityHeaders={ 'X-Content-Type-Options':'nosniff', 'X-Frame-Options':'DENY', 'Referrer-Policy':'strict-origin-when-cross-origin', 'Permissions-Policy':'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy':"default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com; font-src 'self' data: https://fonts.gstatic.com https://cdnjs.cloudflare.com; img-src 'self' data: blob: https:; connect-src 'self' https://*.supabase.co wss://*.supabase.co" };
function send(res, status, data, headers={}) { res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', ...securityHeaders, ...headers }); res.end(JSON.stringify(data)); }
async function body(req) { let raw=''; for await (const chunk of req) { raw += chunk; if(raw.length > 4_000_000) throw new Error('Request too large'); } return JSON.parse(raw || '{}'); }
function sessionUser(req) { const sid=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('giftloop_session='))?.split('=')[1]; const session=sid && sessions.get(sid); if(!session || session.expires < Date.now()) return null; return session.user; }
function adminSession(req) { const sid=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('giftloop_admin='))?.split('=')[1]; const session=sid && adminSessions.get(sid); return session && session.expires>Date.now() ? session : null; }
const writeProducts=async products=>{const stmt=db.prepare('INSERT INTO products(id,name,category,sub,price,old_price,tag,img,images_json,specs_json,dimensions,material,published,updated_at,sort_order) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');db.exec('BEGIN IMMEDIATE');try{db.exec('DELETE FROM products');products.forEach((p,i)=>stmt.run(p.id,p.name,p.category,p.sub,p.price,p.old,p.tag,p.img,JSON.stringify(p.images||[p.img]),JSON.stringify(p.specs||[]),p.dimensions||null,p.material||null,p.published?1:0,p.updatedAt||new Date().toISOString(),products.length-i));db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}};
async function persistImage(image) {
  const match=String(image||'').match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if(!match) return image;
  const extension=match[1].toLowerCase()==='jpeg'?'jpg':match[1].toLowerCase(), name=`${crypto.randomUUID()}.${extension}`;
  const folder=path.join(frontendRoot,'assets','uploads'); await fs.mkdir(folder,{recursive:true}); await fs.writeFile(path.join(folder,name),Buffer.from(match[2],'base64'));
  return `/assets/uploads/${name}`;
}
async function persistProductImages(product) {
  const mainImage=product.img;product.img=await persistImage(mainImage);
  product.images=await Promise.all((product.images||[]).map(image=>image===mainImage?product.img:persistImage(image)));
  if(!product.images.includes(product.img))product.images.unshift(product.img);
  return product;
}
const readProducts=async()=>{
  let products=db.prepare('SELECT * FROM products ORDER BY sort_order DESC,rowid').all().map(p=>({id:p.id,name:p.name,category:p.category,sub:p.sub,price:p.price,old:p.old_price,tag:p.tag,img:p.img,images:JSON.parse(p.images_json||'[]'),specs:JSON.parse(p.specs_json||'[]'),dimensions:p.dimensions,material:p.material,published:Boolean(p.published),updatedAt:p.updated_at}));
  let changed=false;
  for(const product of products){const before=JSON.stringify([product.img,product.images]);await persistProductImages(product);if(JSON.stringify([product.img,product.images])!==before)changed=true}
  if(changed)await writeProducts(products);return products;
};
const readReviews=async()=>db.prepare('SELECT id,name,rating,comment,created_at AS createdAt FROM reviews ORDER BY rowid').all();
const writeReviews=async reviews=>{const stmt=db.prepare('INSERT INTO reviews(id,name,rating,comment,created_at) VALUES(?,?,?,?,?)');db.exec('BEGIN IMMEDIATE');try{db.exec('DELETE FROM reviews');for(const r of reviews)stmt.run(r.id,r.name,r.rating,r.comment,r.createdAt);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}};
const productCategories=new Set(['preservation','frames','clocks','nameplates','trays','coasters','gifts']);
function cleanProduct(input, current={}) {
  const name=String(input.name??current.name??'').trim().slice(0,100), category=String(input.category??current.category??''), sub=String(input.sub??current.sub??'').trim().slice(0,160), tag=String(input.tag??current.tag??'').trim().slice(0,32);
  const price=Number(input.price??current.price??1), old=Number(input.old??current.old??price), img=String(input.img??current.img??'').trim();
  const dimensions=String(input.dimensions??current.dimensions??'').trim().slice(0,120)||null, material=String(input.material??current.material??'').trim().slice(0,120)||null;
  const isImage=value=>value.length<=3_500_000 && /^(https?:\/\/[^\s]+|\/assets\/uploads\/[a-f0-9-]+\.(png|jpg|webp)|data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+)$/i.test(value);
  const suppliedImages=input.images??current.images??[], images=[img,...(Array.isArray(suppliedImages)?suppliedImages:[])].map(x=>String(x).trim()).filter((x,i,a)=>x&&a.indexOf(x)===i).slice(0,20);
  const suppliedSpecs=input.specs??current.specs??[]; const specs=Array.isArray(suppliedSpecs)?suppliedSpecs.slice(0,8).map(s=>({label:String(s.label||'').trim().slice(0,50),value:String(s.value||'').trim().slice(0,140)})).filter(s=>s.label&&s.value):[];
  if(name.length<2 || !productCategories.has(category) || !sub || !Number.isFinite(price) || price<1 || price>10_000_000 || !Number.isFinite(old) || old<price || old>10_000_000 || !tag || !isImage(img) || images.some(x=>!isImage(x))) throw new Error('Check the product details and image. Use HTTPS image URLs or PNG, JPG or WebP uploads under 2 MB.');
  return { ...current,name,category,sub,tag,price,old,img,images,specs,dimensions,material,published:typeof input.published==='boolean'?input.published:Boolean(current.published),updatedAt:new Date().toISOString() };
}
function createAdminSession(res) { const sid=crypto.randomBytes(32).toString('hex');adminSessions.set(sid,{expires:Date.now()+8*3600000});send(res,200,{ok:true},{'Set-Cookie':`giftloop_admin=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${process.env.NODE_ENV==='production'?'; Secure':''}`}); }
async function sendCode(email, code, purpose) {
  if(!emailConfigured) throw new Error('Email verification is not configured. Add SMTP_HOST, SMTP_USER, SMTP_PASS and SMTP_FROM to .env, then restart the server.');
  try {
    const subject=purpose==='signup'?'Verify your Giftloop email':'Your Giftloop sign-in code';
    const text=`Your Giftloop verification code is ${code}. It expires in 10 minutes. If you did not request it, you can ignore this email.`;
    const html=`<div style="font-family:Arial,sans-serif;color:#29241f;max-width:520px;margin:30px auto;padding:32px;border:1px solid #e9ded3"><p style="color:#ad6651;letter-spacing:2px">GIFTLOOP RESIN ART STUDIO</p><h1 style="font-family:Georgia,serif;font-weight:500">Your little piece of forever starts here.</h1><p>Your one-time verification code is:</p><p style="font-size:32px;letter-spacing:8px;color:#814331"><b>${code}</b></p><p>This code expires in 10 minutes.</p></div>`;
    await mailer.sendMail({from:process.env.SMTP_FROM,to:email,subject,text,html});
  } catch(error) {
    console.error('Giftloop email delivery failed:',error.message);
    throw new Error('We could not send the verification email. Check the SMTP settings in .env.');
  }
}
async function issueCode(email,purpose) {
  const now=Date.now(); const previous=challenges.get(`${purpose}:${email}`);
  if(previous && now-previous.sentAt<45_000) return { wait:Math.ceil((45_000-(now-previous.sentAt))/1000) };
  const code=String(crypto.randomInt(0,1_000_000)).padStart(6,'0');
  challenges.set(`${purpose}:${email}`, { codeHash:tokenHash(code), expires:now+600_000, sentAt:now, attempts:0 });
  try { await sendCode(email,code,purpose); } catch(error) { challenges.delete(`${purpose}:${email}`); throw error; }
  return {};
}
async function verifyCode(email,purpose,code) {
  const key=`${purpose}:${email}`; const challenge=challenges.get(key);
  if(!challenge || challenge.expires<Date.now() || challenge.attempts>=5) { challenges.delete(key); return false; }
  if(!safeEqual(challenge.codeHash,tokenHash(String(code||'')))) { challenge.attempts+=1; if(challenge.attempts>=5)challenges.delete(key); return false; }
  challenges.delete(key); return true;
}
function createSession(res,user) {
  const customer={name:user.name,email:user.email,phone:user.phone||''};const sid=crypto.randomBytes(32).toString('hex'); sessions.set(sid,{ user:customer, expires:Date.now()+30*86400000 });
  send(res,200,{ user:customer },{ 'Set-Cookie':cookie(sid,30*86400) });
}

const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  try {
    if(req.method==='GET' && url.pathname==='/api/config') return send(res,200,{ studioPhone:process.env.STUDIO_PHONE||'', whatsappNumber:process.env.WHATSAPP_NUMBER||'' });
    if(req.method==='GET' && url.pathname==='/api/products') return send(res,200,{products:(await readProducts()).filter(p=>p.published).map(({price,old,...product})=>product)});
    if(req.method==='GET' && url.pathname==='/api/reviews') return send(res,200,{reviews:(await readReviews()).filter(review=>!placeholderReviewIds.has(review.id)).slice(-60).reverse()});
    if(req.method==='POST' && url.pathname==='/api/reviews') {
      const user=sessionUser(req),{rating,comment,name}=await body(req),score=Number(rating),message=String(comment||'').trim(),reviewer=String(user?.name||name||'').trim().slice(0,80);
      if(reviewer.length<2||!Number.isInteger(score)||score<1||score>5||message.length<8||message.length>600)return send(res,400,{error:'Enter your name, choose 1–5 stars and write feedback between 8 and 600 characters.'});
      const reviews=await readReviews(),review={id:crypto.randomUUID(),name:reviewer,rating:score,comment:message,createdAt:new Date().toISOString()};reviews.push(review);await writeReviews(reviews);return send(res,201,{review});
    }
    if(req.method==='GET' && url.pathname==='/api/admin/session') return send(res,200,{authenticated:Boolean(adminSession(req))});
    if(req.method==='POST' && url.pathname==='/api/admin/login') {
      const {username,password}=await body(req);
      if(!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) return send(res,503,{error:'Admin credentials are not configured in .env.'});
      if(!safeEqual(String(username||''),process.env.ADMIN_USERNAME) || !safeEqual(String(password||''),process.env.ADMIN_PASSWORD)) return send(res,401,{error:'Username or password is incorrect.'});
      return createAdminSession(res);
    }
    if(req.method==='POST' && url.pathname==='/api/admin/logout') { const sid=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('giftloop_admin='))?.split('=')[1];if(sid)adminSessions.delete(sid);return send(res,200,{ok:true},{'Set-Cookie':'giftloop_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'}); }
    if(url.pathname.startsWith('/api/admin/products')) {
      if(!adminSession(req)) return send(res,401,{error:'Sign in to the admin panel first.'});
      if(req.method==='GET' && url.pathname==='/api/admin/products') return send(res,200,{products:await readProducts()});
      if(req.method==='POST' && url.pathname==='/api/admin/products') {
        const input=await body(req), product=await persistProductImages(cleanProduct(input)); product.id=crypto.randomUUID(); const products=await readProducts(); products.unshift(product); await writeProducts(products); return send(res,201,{product});
      }
      const match=url.pathname.match(/^\/api\/admin\/products\/([a-f0-9-]+)$/i);
      if(match && req.method==='PUT') {
        const input=await body(req), products=await readProducts(), index=products.findIndex(p=>p.id===match[1]); if(index<0)return send(res,404,{error:'Product not found.'});
        products[index]=await persistProductImages(cleanProduct(input,products[index]));await writeProducts(products);return send(res,200,{product:products[index]});
      }
      if(match && req.method==='DELETE') {
        const products=await readProducts(), next=products.filter(p=>p.id!==match[1]);if(next.length===products.length)return send(res,404,{error:'Product not found.'});await writeProducts(next);return send(res,200,{ok:true});
      }
      return send(res,404,{error:'Not found'});
    }
    if(req.method==='GET' && url.pathname==='/api/session') return send(res,200,{ user:sessionUser(req) });
    if(req.method==='POST' && url.pathname==='/api/register') {
      const {name,email,password,phone}=await body(req); const normalized=String(email||'').trim().toLowerCase(),mobile=String(phone||'').replace(/\D/g,'');
      if(!name?.trim() || !/^\S+@\S+\.\S+$/.test(normalized) || String(password||'').length<8 || !/^[6-9]\d{9}$/.test(mobile)) return send(res,400,{error:'Enter your name, valid email, 10-digit Indian mobile number and a password with at least 8 characters.'});
      if((await readUsers()).some(u=>u.email===normalized)) return send(res,409,{error:'An account already exists for this email. Sign in instead.'});
      const delivery=await issueCode(normalized,'signup'); if(delivery.wait) return send(res,429,{error:`Please wait ${delivery.wait} seconds before requesting another code.`});
      const passwordData=hash(password); challenges.set(`signup-data:${normalized}`,{name:name.trim().slice(0,80),phone:mobile,...passwordData,expires:Date.now()+600000});
      return send(res,200,{message:'We sent a verification code to your email.'});
    }
    if(req.method==='POST' && url.pathname==='/api/verify-email') {
      const {email,code}=await body(req); const normalized=String(email||'').trim().toLowerCase(); const pending=challenges.get(`signup-data:${normalized}`);
      if(!pending || pending.expires<Date.now() || !await verifyCode(normalized,'signup',code)) return send(res,400,{error:'That code is invalid or expired. Request a new one and try again.'});
      const users=await readUsers(); if(users.some(u=>u.email===normalized)) return send(res,409,{error:'An account already exists for this email.'});
      const user={name:pending.name,email:normalized,phone:pending.phone,salt:pending.salt,passwordHash:pending.hash,createdAt:new Date().toISOString()}; users.push(user); await writeUsers(users); challenges.delete(`signup-data:${normalized}`); return createSession(res,user);
    }
    if(req.method==='POST' && url.pathname==='/api/resend-code') {
      const {email}=await body(req); const normalized=String(email||'').trim().toLowerCase(); const purpose='signup';
      const pending=challenges.get(`signup-data:${normalized}`);if(!pending || pending.expires<Date.now()) return send(res,400,{error:'Please start sign-up again to request a new code.'});
      const delivery=await issueCode(normalized,purpose); if(delivery.wait) return send(res,429,{error:`Please wait ${delivery.wait} seconds before requesting another code.`});
      pending.expires=Date.now()+600_000;
      return send(res,200,{message:'A new verification code was sent.'});
    }
    if(req.method==='POST' && url.pathname==='/api/login') {
      const {email,password}=await body(req); const normalized=String(email||'').trim().toLowerCase(); const users=await readUsers(); const user=users.find(u=>u.email===normalized);
      if(!user || !safeEqual(hash(String(password||''),user.salt).hash,user.passwordHash)) return send(res,401,{error:'Email or password is incorrect.'});
      return createSession(res,user);
    }
    if(req.method==='POST' && url.pathname==='/api/logout') { const sid=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('giftloop_session='))?.split('=')[1]; if(sid) sessions.delete(sid); return send(res,200,{ok:true},{'Set-Cookie':cookie('',0)}); }
    if(req.method==='GET' && url.pathname.startsWith('/api/')) return send(res,404,{error:'Not found'});
    const relative=decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname);
    const upload=/^\/assets\/uploads\/[a-f0-9-]+\.(png|jpg|webp)$/i.test(relative);
    if(relative!=='/index.html' && relative!=='/admin' && relative!=='/admin.html' && relative!=='/config.js' && relative!=='/assets/logo.png' && !upload) return send(res,404,{error:'Not found'});
    const file=path.resolve(frontendRoot, (relative==='/admin'?'/admin.html':relative).replace(/^[/\\]+/,''));
    if(!file.startsWith(frontendRoot+path.sep)) return send(res,404,{error:'Not found'});
    const content=await fs.readFile(file); res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store, max-age=0',...securityHeaders}); res.end(content);
  } catch(error) { console.error(error); const emailError=error.message.startsWith('Email verification is not configured')?503:error.message.startsWith('We could not send the verification email')?502:500;send(res,emailError,{error:error.message==='Request too large'?'Request too large':emailError!==500?error.message:'Something went wrong. Please try again.'}); }
});
server.listen(port,'127.0.0.1',()=>console.log(`Giftloop is ready at http://localhost:${port}`));
