# Giftloop Resin Art Studio

The code is split for a static Cloudflare Pages frontend and a Supabase Auth, Edge Functions, Postgres and Storage backend.

## Project layout

- `frontend/` contains the storefront, admin page, logo and uploaded product images. Cloudflare Pages publishes this directory.
- `supabase/functions/giftloop-api/` contains the server API. It validates Supabase Auth sessions and admin roles before database writes.
- `supabase/migrations/` contains the Postgres schema, trigger, access policies and product image bucket.
- `server.js` remains a local development server using the ignored SQLite database in `data/`.

## Deploy the Supabase backend

1. Create a Supabase project.
2. Apply `supabase/migrations/202612110001_giftloop_schema.sql` in the Supabase SQL Editor.
3. In **Authentication → Sign In / Providers**, enable email confirmation. In the confirmation email template, include `{{ .Token }}` so the signup screen can accept the OTP.
4. In **Authentication → SMTP Settings**, configure Gmail SMTP with the Gmail App Password. Supabase's built-in mailer is restricted to project team addresses and has a low test limit; configure custom SMTP to email customers.
5. Push this repository to GitHub. In **Settings → Secrets and variables → Actions**, add `SUPABASE_ACCESS_TOKEN` (a fresh Personal Access Token) and `SUPABASE_PROJECT_REF`. The workflow in `.github/workflows/deploy-supabase.yml` deploys the Edge Function when changes are pushed to `main`; you can also start it from the Actions tab.
6. Set the function secrets for `STUDIO_PHONE` and `WHATSAPP_NUMBER` in Supabase's Edge Function secrets. Supabase provides the project URL and service role key to Edge Functions; never put the service role key in frontend or Cloudflare variables.
7. Create an admin user in Supabase Auth, then mark its profile as admin in SQL:

   ```sql
   update public.profiles set role = 'admin' where email = 'admin@example.com';
   ```

## Deploy the frontend to Cloudflare Pages

Connect this GitHub repository to Cloudflare Pages and configure:

- Build command: `npm run build:frontend`
- Build output directory: `frontend`
- Build environment variables: `SUPABASE_URL` and `SUPABASE_ANON_KEY` from the Supabase project API settings.

The generated `frontend/config.js` contains only the Supabase project URL and publishable/anon key. These are public browser settings, protected by server-side authorization and database access rules. The service role key and Gmail App Password must never be added to Cloudflare Pages variables or frontend code.

## Move the local catalog to Supabase

Put `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in the private local `.env` (the service role key is only used by the import script), then run:

```powershell
npm run migrate:supabase
```

The script uploads local product images to Supabase Storage and imports products and reviews. Customer password hashes are not imported into Supabase Auth; customers will need to create accounts again. Keep `data/` backed up privately before removing the local copy.

## Run locally

Install Node.js 22.13 or newer, then run `npm install` and `npm start`. Open http://localhost:5173. The local server uses SQLite and the Gmail SMTP values in the private `.env`; this local mode is separate from the deployed Supabase backend.

The `.env` file is intentionally ignored by Git. It contains local SMTP credentials and Supabase migration credentials. `.env.example` is intentionally not included.
