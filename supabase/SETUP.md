# Connecting the trustee portal (one-time, about 15 minutes)

The portal (`/#/portal` on the site) keeps every student's profile, course, payment schedule, payments and documents
in a private **Supabase** database. Until it's connected, the portal runs in **preview mode** on fictional sample data,
and applications keep going to the Google Sheet as before.

Supabase's free plan is enough for the Trust. Nothing here needs code.

> **Quick way (one command):** from a copy of this repo, run
> `node supabase/setup.mjs --admins first@gmail.com,second@gmail.com --import path/to/import-existing-students.sql`.
> It opens Supabase so you can make an access token, then does steps 1–6 below for you. It refuses to touch a
> project that's already used for something else, and prints the two keys at the end. Needs Node 18+.

---

## 1. Create the project

1. Go to <https://supabase.com> → **Start your project** and sign in (signing in with GitHub is easiest).
2. **New project**:
   - **Name:** `jeevunjee`
   - **Database password:** use the *Generate* button, then save it in a password manager. You'll rarely need it.
   - **Region:** *South Asia (Mumbai)*, or *Southeast Asia (Singapore)*, whichever is offered. This keeps it close to Sri Lanka.
   - **Plan:** Free.
3. Wait a minute or two while it's set up.

## 2. Create the tables and security rules

1. In the left menu, open **SQL Editor** → **New query**.
2. Paste in the whole of [`schema.sql`](./schema.sql) and press **Run**. You should see *"Success. No rows returned"*.

This creates the database, the two trusts, the private file storage, and the rules for who can see what:
- Trustees see everything.
- A student sees only their own file.
- The public can only send an application.

## 3. Make the first trustee code

Run this in a **new** SQL query (the text is just a label for who the code is for):

```sql
select public.issue_trustee_invite('First trustee');
```

It returns a one-time **trustee code** (valid 48 hours). Whoever enters it links their own email as a trustee, so give
it privately (phone or WhatsApp, not a public group). If a code expires, run the line again for a new one.

After that, trustees add the others from the portal: **Trustees → Invite a trustee** makes a code and a message to
send. The older email-bound route still works: `select public.issue_trustee_code('trustee@example.com');`.

## 4. Two settings in Authentication

1. **Add an email sender and the designed emails:** follow [`email-templates/README.md`](./email-templates/README.md).
   Supabase's built-in email only reaches the project's own team, so without this, students and trustees never get
   their confirmation or password-reset emails. Then keep **Confirm email** turned **on**
   (Authentication → Sign In / Providers → Email). Until a sender is set up, turn it **off**, or nobody outside the
   team can finish signing up. (Every sign-up needs a one-time code either way.)
2. **Authentication → URL Configuration**:
   - **Site URL:** `https://jeevunjee.com/`
   - **Redirect URLs → Add URL:** `https://jeevunjee.com/**`

## 5. Send the two keys

Open **Project Settings → API Keys** (on older dashboards, **Project Settings → API**) and copy:
- the **Project URL**, which looks like `https://abcdxyz.supabase.co`
- the **anon / publishable** key

Send both to whoever manages the site. They are designed to be public: what they can do is limited by the security
rules from step 2.

> ⚠️ **Never** share the **service_role** / **secret** key. It bypasses every rule.

## 6. Bring in the existing students (optional, recommended)

Run the separate `import-existing-students.sql` in the SQL Editor. It loads the students from the old trust
spreadsheet: names, courses, fees and what's been paid. A few things from that sheet need checking, and the file
lists them at the top (possible duplicate names, due dates, exchange rates).

## 7. Trustees create their logins

Once the site is connected, each trustee opens the site → **Sign in** → **I have a trustee code** → enters the
code, then their name, email and a password. The login lasts until it is deleted; the code is only for joining.

**If you ran an older version of this guide:** run the whole of `schema.sql` again (it is safe to re-run), then
check who already holds a trustee login:

```sql
select a.email, a.claimed, u.created_at from public.admin_emails a left join auth.users u on lower(u.email) = lower(a.email);
```

Every row with `claimed = true` must be a trustee you know set up their own login. Anything unexpected: delete that
user under **Authentication → Users**, then issue a fresh code for the real trustee.

---

## Everyday use

- **Add a student** (Students → *Add student*), or accept one from **Applications**. Accepting an application fills
  in the student's details, course, payment plan and documents automatically.
- **Payment schedule:** add one instalment per payment (e.g. *Year 2 — Semester 1*), with rupee and foreign amounts.
- **Log a payment** next to the instalment. Enter the exchange rate on the day, so the real cost in rupees is
  locked in.
- **Give a student a login:** open their file → **Login** → **Create an access code** → *Send on WhatsApp*. The
  code works once, for 14 days. With it, the student can see their schedule and upload invoices and results.
- Every student has a **code** (S-001, S-002…) next to their name everywhere, so students with the same name are
  never mixed up.

## Keep the database on

An hourly job on Netlify (`netlify/functions/keep-database-on.mjs`) uses the database a little, so it isn't paused, and
switches it back on if it ever is. Switching on needs a Supabase token, once:

1. Supabase → your account → **Access Tokens** → make one that can reach only this project, with **Project settings: read
   and write**. Choose the longest expiry, and put a reminder in your calendar to renew it.
2. Netlify → **jeevunjee-trust-preview** → **Project configuration → Environment variables** → add
   `SUPABASE_ACCESS_TOKEN` with that token, marked as secret. It is used from the next deploy.

To check it: Netlify → **Logs → Functions → keep-database-on**. It says "The database is on." every hour. A paused
database takes a few minutes to start again, so at worst the portal is away for about an hour. Only Supabase's paid plan
guarantees it is never paused.

## Good to know

- **Password resets** need the email sender from step 4 too.
- **Free projects pause** after a week with little use, and then nobody can apply or sign in until someone presses
  **Resume project** in Supabase. It happened in October and November 2026. See "Keep the database on" below.
- **Backups:** Database → Backups. On the free plan, export important data now and then. *Table Editor → students
  → Export to CSV* gives you a spreadsheet.
- **Testing the rules:** `tests/run_security_tests.py` runs over 200 checks against a local Postgres to prove a student
  can't see another student's file, the public can't read anything, and so on.
