import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const supabaseUrl = process.env.SUPABASE_URL || '';
const publishableKey = process.env.SUPABASE_ANON_KEY || '';
if (!supabaseUrl || !publishableKey) {
  throw new Error('Set SUPABASE_URL and SUPABASE_ANON_KEY in .env for local builds or Cloudflare Pages build settings.');
}
const output = `window.GIFTLOOP_CONFIG = ${JSON.stringify({ supabaseUrl, supabaseAnonKey: publishableKey })};\n`;
await fs.writeFile(path.join(root, 'frontend', 'config.js'), output, 'utf8');
console.log('Generated frontend/config.js with public Supabase settings.');
