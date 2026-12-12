import { createClient } from 'npm:@supabase/supabase-js@2';

const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin' },
});
const categories = new Set(['preservation', 'frames', 'clocks', 'nameplates', 'trays', 'coasters', 'gifts']);
const placeholderReviewIds = new Set([
  'f53c8835-bb98-4765-8361-3a6ee66e13f8',
  'd55d9620-18e7-40e9-8bdd-ed8a7a751285',
]);

async function currentUser(request: Request) {
  const token = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  return error ? null : data.user;
}

async function requireAdmin(request: Request) {
  const user = await currentUser(request);
  if (!user) return { user: null, error: json({ error: 'Sign in with an admin account first.' }, 401) };
  const { data: profile, error } = await supabase.from('profiles').select('role').eq('id', user.id).maybeSingle();
  if (error || profile?.role !== 'admin') return { user: null, error: json({ error: 'Admin access is required.' }, 403) };
  return { user, error: null };
}

async function storeImage(value: string) {
  const match = value.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return value;
  const extension = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  const mime = extension === 'jpg' ? 'image/jpeg' : `image/${extension}`;
  const bytes = Uint8Array.from(atob(match[2]), (character) => character.charCodeAt(0));
  const filePath = `${crypto.randomUUID()}.${extension}`;
  const { error } = await supabase.storage.from('product-images').upload(filePath, bytes, { contentType: mime, upsert: false });
  if (error) throw new Error('Could not upload the product image.');
  return supabase.storage.from('product-images').getPublicUrl(filePath).data.publicUrl;
}

async function prepareProduct(input: Record<string, unknown>, current?: Record<string, unknown>) {
  const merged = { ...(current || {}), ...input };
  const name = String(merged.name || '').trim().slice(0, 100);
  const category = String(merged.category || '');
  const sub = String(merged.sub || '').trim().slice(0, 160);
  const tag = String(merged.tag || '').trim().slice(0, 32);
  const price = Number(merged.price ?? 1);
  const oldPrice = Number(merged.old ?? merged.old_price ?? price);
  const image = String(merged.img || '').trim();
  const dimensions = String(merged.dimensions || '').trim().slice(0, 120) || null;
  const material = String(merged.material || '').trim().slice(0, 120) || null;
  const isImage = (item: string) => item.length <= 3_500_000 && /^(https?:\/\/[^\s]+|\/assets\/uploads\/[a-f0-9-]+\.(png|jpg|webp)|data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+)$/i.test(item);
  const rawImages = Array.isArray(merged.images) ? merged.images.map(String) : [];
  const images = [...new Set([image, ...rawImages].filter(Boolean))].slice(0, 20);
  const specs = Array.isArray(merged.specs) ? merged.specs.slice(0, 8).map((spec) => ({
    label: String(spec?.label || '').trim().slice(0, 50),
    value: String(spec?.value || '').trim().slice(0, 140),
  })).filter((spec) => spec.label && spec.value) : [];
  if (name.length < 2 || !categories.has(category) || !sub || !Number.isFinite(price) || price < 1 ||
      !Number.isFinite(oldPrice) || oldPrice < price || !tag || !isImage(image) || images.some((item) => !isImage(item))) {
    throw new Error('Check the product details and image.');
  }
  const mainImage = await storeImage(image);
  const storedImages = await Promise.all(images.map((item) => item === image ? mainImage : storeImage(item)));
  return {
    name, category, sub, price, old_price: oldPrice, tag, img: mainImage,
    images: [...new Set([mainImage, ...storedImages])], specs, dimensions, material,
    published: Boolean(merged.published), updated_at: new Date().toISOString(), sort_order: Date.now(),
  };
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    const url = new URL(request.url);
    const route = url.searchParams.get('route') || '';

    if (request.method === 'GET' && route === '/api/config') {
      return json({ studioPhone: Deno.env.get('STUDIO_PHONE') || '', whatsappNumber: Deno.env.get('WHATSAPP_NUMBER') || '' });
    }
    if (request.method === 'GET' && route === '/api/products') {
      const { data, error } = await supabase.from('products').select('*').eq('published', true).order('sort_order', { ascending: false });
      if (error) throw error;
      return json({ products: data.map(({ price: _price, old_price: _oldPrice, ...product }) => product) });
    }
    if (request.method === 'GET' && route === '/api/reviews') {
      const { data, error } = await supabase.from('reviews').select('id,name,rating,comment,created_at').order('created_at', { ascending: false }).limit(60);
      if (error) throw error;
      return json({ reviews: data.filter((review) => !placeholderReviewIds.has(review.id)).map((review) => ({ ...review, createdAt: review.created_at })) });
    }
    if (request.method === 'POST' && route === '/api/reviews') {
      const user = await currentUser(request);
      if (!user) return json({ error: 'Sign in before submitting feedback.' }, 401);
      const payload = await request.json();
      const rating = Number(payload.rating);
      const { data: profile } = await supabase.from('profiles').select('name').eq('id', user.id).maybeSingle();
      const name = String(payload.name || profile?.name || user.user_metadata?.name || user.email || '').trim().slice(0, 80);
      const comment = String(payload.comment || '').trim();
      if (name.length < 2 || !Number.isInteger(rating) || rating < 1 || rating > 5 || comment.length < 8 || comment.length > 600) {
        return json({ error: 'Enter your name, choose 1–5 stars and write feedback between 8 and 600 characters.' }, 400);
      }
      const review = { id: crypto.randomUUID(), user_id: user.id, name, rating, comment, created_at: new Date().toISOString() };
      const { error } = await supabase.from('reviews').insert(review);
      if (error) throw error;
      return json({ review: { ...review, createdAt: review.created_at } }, 201);
    }

    if (request.method === 'GET' && route === '/api/admin/session') {
      const { user, error } = await requireAdmin(request);
      return error || json({ authenticated: Boolean(user) });
    }
    if (route.startsWith('/api/admin/products')) {
      const { error: authError } = await requireAdmin(request);
      if (authError) return authError;
      if (request.method === 'GET' && route === '/api/admin/products') {
        const { data, error } = await supabase.from('products').select('*').order('sort_order', { ascending: false });
        if (error) throw error;
        return json({ products: data.map((product) => ({ ...product, old: product.old_price })) });
      }
      if (request.method === 'POST' && route === '/api/admin/products') {
        const input = await request.json();
        const product = { id: crypto.randomUUID(), ...await prepareProduct(input) };
        const { error } = await supabase.from('products').insert(product);
        if (error) throw error;
        return json({ product: { ...product, old: product.old_price } }, 201);
      }
      const id = route.match(/^\/api\/admin\/products\/([a-z0-9-]+)$/i)?.[1];
      if (id && request.method === 'PUT') {
        const { data: current, error: lookupError } = await supabase.from('products').select('*').eq('id', id).maybeSingle();
        if (lookupError) throw lookupError;
        if (!current) return json({ error: 'Product not found.' }, 404);
        const product = await prepareProduct(await request.json(), { ...current, old: current.old_price });
        const { data, error } = await supabase.from('products').update(product).eq('id', id).select().single();
        if (error) throw error;
        return json({ product: { ...data, old: data.old_price } });
      }
      if (id && request.method === 'DELETE') {
        const { data, error } = await supabase.from('products').delete().eq('id', id).select('id').maybeSingle();
        if (error) throw error;
        if (!data) return json({ error: 'Product not found.' }, 404);
        return json({ ok: true });
      }
    }
    return json({ error: 'Not found.' }, 404);
  } catch (error) {
    console.error('Giftloop API error:', error instanceof Error ? error.message : 'unknown error');
    return json({ error: error instanceof Error ? error.message : 'Something went wrong. Please try again.' }, 500);
  }
});
