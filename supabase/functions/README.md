# Supabase deployment

1. Create a Supabase project and apply `migrations/202612110001_giftloop_schema.sql` in the SQL Editor.
2. Configure Authentication email confirmations and the email template to display the OTP token (`{{ .Token }}`). For customer delivery, configure SMTP under **Authentication → SMTP Settings**. Keep the SMTP app password in Supabase's dashboard, not in the frontend.
3. Deploy `functions/giftloop-api` with `verify_jwt = false`. The function validates customer JWTs itself and checks `profiles.role` for admin operations.
4. Supabase provides `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to the Edge Function. Set only `STUDIO_PHONE` and `WHATSAPP_NUMBER` as function secrets. Never set the service role key in Cloudflare or the frontend.
5. Create an admin account through Supabase Auth, let its profile row be created, then promote it in the SQL Editor:

   ```sql
   update public.profiles set role = 'admin' where email = 'admin@example.com';
   ```

6. Migrate the local catalog and reviews with `npm run migrate:supabase` after putting the project URL and service role key in local `.env`. Existing local customer password hashes cannot be used as Supabase Auth accounts; customers need to sign up again.

See the repository `README.md` for Cloudflare Pages settings and environment variable placement.
