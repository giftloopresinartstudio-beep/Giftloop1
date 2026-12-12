import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
if (!url || !key) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env first.');

const db = new DatabaseSync(path.join(root, 'data', 'giftloop.sqlite'));
const products = db.prepare('select * from products order by sort_order desc').all();
const placeholderReviewIds = new Set(['f53c8835-bb98-4765-8361-3a6ee66e13f8', 'd55d9620-18e7-40e9-8bdd-ed8a7a751285']);
const reviews = db.prepare('select * from reviews order by rowid').all().filter((review) => !placeholderReviewIds.has(review.id));
const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };

async function uploadImage(source) {
  let bytes;
  let mime;
  let extension;
  const data = String(source || '').match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (data) {
    extension = data[1].toLowerCase() === 'jpeg' ? 'jpg' : data[1].toLowerCase();
    mime = extension === 'jpg' ? 'image/jpeg' : `image/${extension}`;
    bytes = Buffer.from(data[2], 'base64');
  } else if (/^\/assets\//.test(String(source))) {
    const relative = String(source).replace(/^\//, '').replaceAll('/', path.sep);
    const file = path.resolve(root, 'frontend', relative);
    if (!file.startsWith(path.resolve(root, 'frontend') + path.sep)) throw new Error('Invalid local image path.');
    bytes = await fs.readFile(file);
    extension = path.extname(file).slice(1).toLowerCase();
    mime = extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg' : `image/${extension}`;
    if (extension === 'jpeg') extension = 'jpg';
  } else {
    return source;
  }
  const fileName = `${crypto.createHash('sha256').update(bytes).digest('hex')}.${extension}`;
  const response = await fetch(`${url}/storage/v1/object/product-images/${fileName}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': mime, 'x-upsert': 'true' },
    body: bytes,
  });
  if (!response.ok) throw new Error(`Image upload failed with HTTP ${response.status}. Confirm the product-images bucket migration has been applied.`);
  return `${url}/storage/v1/object/public/product-images/${fileName}`;
}

async function migrateProducts() {
  for (const row of products) {
    const originalImages = JSON.parse(row.images_json || '[]');
    const allImages = [...new Set([row.img, ...originalImages].filter(Boolean))];
    const imageMap = new Map();
    for (const image of allImages) imageMap.set(image, await uploadImage(image));
    const product = {
      id: row.id, name: row.name, category: row.category, sub: row.sub,
      price: row.price, old_price: row.old_price, tag: row.tag,
      img: imageMap.get(row.img) || row.img,
      images: allImages.map((image) => imageMap.get(image) || image),
      specs: JSON.parse(row.specs_json || '[]'), dimensions: row.dimensions,
      material: row.material, published: Boolean(row.published),
      updated_at: row.updated_at, sort_order: row.sort_order,
    };
    const response = await fetch(`${url}/rest/v1/products?on_conflict=id`, {
      method: 'POST', headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(product),
    });
    if (!response.ok) throw new Error(`Product ${row.id} import failed with HTTP ${response.status}: ${await response.text()}`);
  }
}

async function migrateReviews() {
  if (!reviews.length) return;
  const payload = reviews.map((row) => ({
    id: row.id, user_id: null, name: row.name, rating: row.rating,
    comment: row.comment, created_at: row.created_at,
  }));
  const response = await fetch(`${url}/rest/v1/reviews?on_conflict=id`, {
    method: 'POST', headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(`Review import failed with HTTP ${response.status}: ${await response.text()}`);
}

await migrateProducts();
await migrateReviews();
console.log(`Imported ${products.length} products and ${reviews.length} reviews. Customer accounts were not copied; customers sign up again through Supabase Auth.`);
db.close();
