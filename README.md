# Garden Payment Book

Garden Payment Book is a very simple digital payment book for a small gardening business. It helps two or more people use the same link to see who has paid for a month and who has not paid.

## What it does

- Opens straight to the payment book (no login, no user accounts).
- Shows the month, a **PAID** total, and a **NOT PAID** total.
- Shows every customer in a clear list with a big **PAID / NOT PAID** button.
- Saves each change to Supabase right away.
- Lets you choose past months and see saved records.
- Lets you add, rename, remove, or put customers back on the list.
- Keeps old payment records when a customer is removed from the active list.

## Simple by design

- Large text and large buttons
- Clear green (paid) and red (not paid) colours
- Works on phones, tablets, and computers
- No expenses, invoices, reports, payroll, or other accounting features

## Tech used

- React + Vite (JavaScript)
- Tailwind CSS
- Supabase (PostgreSQL database)
- Lucide React icons
- Vercel-ready setup

## How to run it on your computer

1. Install Node.js (version 18 or newer).
2. Install the project:

```bash
npm install
```

3. Copy the example settings file:

```bash
cp .env.example .env
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

4. Add your Supabase details to `.env` (see below).
5. Start the app:

```bash
npm run dev
```

6. Build for live use:

```bash
npm run build
```

## Supabase setup

### 1. Create a Supabase project

Create a new project at [https://supabase.com](https://supabase.com).

### 2. Run the database setup

1. Open **SQL Editor** in Supabase.
2. Open `supabase/setup.sql` from this project.
3. Paste it in and run it.

This creates:
- `customers` table
- `monthly_payments` table
- `monthly_balances` table (manual Main account + Savings pocket balances per month)
- a private `app_settings` table (for the book code)
- safe database functions for saving changes
- Row Level Security (RLS) rules

If you already set up the app before this feature, run `supabase/migration_monthly_balances.sql` in the Supabase SQL Editor (safe to re-run).

### 3. Set the shared book code

The app has no login screen, but changes are still protected by a shared **book code**.

In the Supabase SQL Editor, run this (replace the code with your own):

```sql
insert into public.app_settings (key, value)
values ('book_access_code_hash', encode(digest('your-book-code-here', 'sha256'), 'hex'))
on conflict (key) do update
set value = excluded.value, updated_at = now();
```

Choose a code you can share with the people who should be allowed to make changes.

### 4. Add your Supabase keys to `.env`

In Supabase, go to **Project Settings > API** and copy:

- Project URL
- anon public key

Put them in `.env`:

```env
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-public-key
```

Use only the **anon/public** key. Never put the `service_role` key in this app.

## Access control (important)

Because there are no user accounts, the app uses a simple shared-code approach:

- **Anyone with the link can open the book and see the payment list.** This makes it easy to use.
- **The database does not allow direct public writes.** RLS is turned on, and there are no public insert/update/delete table permissions.
- **Changes are saved only through Supabase database functions** (RPCs) that check the shared book code.
- The book code is stored as a **hash** in the database (not as plain text).
- The code is asked for only when a change needs to be saved, and then it is remembered on that device.

This is a simple protection for a small private business book. It is not the same as full personal user accounts. For stronger security, use Supabase Auth with named user accounts.

## Monthly records

- When a month is opened, the app makes sure every active customer has a payment record for that month.
- New month records start as **NOT PAID**.
- Old months are kept and are not overwritten.
- If a customer is removed from the active list, their old payment records stay in the database.

## Deploy to Vercel

1. Push this project to GitHub.
2. Import it into Vercel.
3. Add the same environment variables in Vercel:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
4. Deploy.

`vercel.json` is included so page refreshes work correctly.

## Project files

```text
src/
  App.jsx                    # The main payment book screen
  main.jsx                   # App start
  index.css                  # Styles
  lib/
    supabase.js              # Supabase connection
    date.js                  # Month/date helpers
    bookCode.js              # Saved book code on this device
  services/
    paymentBookService.js    # Database reads/writes

supabase/
  setup.sql                  # Database setup and security rules
```
