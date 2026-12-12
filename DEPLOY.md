# Deploying Reading Room to Vercel (with Multi-User Accounts)

Everything is pre-configured for **Vercel** (free tier) + **Supabase** (free tier) with zero build step and zero npm installs.

---

## Step 1: Set up free Supabase (Accounts & Cloud Database)

1. Go to [supabase.com](https://supabase.com) and create a free project.
2. In your Supabase project, open **SQL Editor → New Query**, paste the entire contents of [`supabase/schema.sql`](supabase/schema.sql), and click **Run**.
   - This creates `profiles`, `tests` (with Public Library sharing), and `user_items` (private attempts, vocabulary, highlights/notes, mistakes) with **Row-Level Security (RLS)** so every user's data is private.
3. (Optional, for instant sign-up without email verification during testing) Go to **Authentication → Providers → Email** and turn off **Confirm email** if you want users to sign in immediately after registering.
4. Go to **Project Settings → API** and copy:
   - **Project URL** (`SUPABASE_URL`)
   - **anon public** key (`SUPABASE_ANON_KEY`)

---

## Step 2: Deploy to Vercel

1. Push this `Ielts` folder to a GitHub repository (or run `npx vercel` directly from `c:\Users\user\Desktop\Ielts`).
2. Import the repo at [vercel.com/new](https://vercel.com/new) (Framework Preset: **Other**, Build Command: leave empty, Output Directory: leave empty).
3. Under **Environment Variables**, add:

| Variable | Required? | Purpose |
|---|---|---|
| `SUPABASE_URL` | Required for accounts | Your Supabase Project URL |
| `SUPABASE_ANON_KEY` | Required for accounts | Your Supabase `anon` public key |
| `DEEPSEEK_API_KEY` | Optional | Sponsor DeepSeek AI for all users (otherwise users add their own key in AI & Settings) |
| `GEMINI_API_KEY` | Optional | Sponsor Google Gemini AI for all users |
| `OPENROUTER_API_KEY` | Optional | Sponsor OpenRouter for all users |
| `GROQ_API_KEY` | Optional | Sponsor Groq for all users |

4. Click **Deploy**. Your live URL (`https://your-project.vercel.app`) is ready!

---

## How it works for everyone

- **Sign Up / Sign In**: Anyone can click **Sign in** in the top bar to create an account (Email + Password + Display Name) or continue in **Guest Mode**.
- **Public Library**: When signed in, uploading an HTML reading test shows a **"Share with everyone in the Public Library"** checkbox. Public tests appear for all visitors; private tests stay visible only to their uploader.
- **Private Sync**: Each user's scores, vocabulary cards, highlights/notes, and Mistake Journal sync automatically to their own Supabase account.
