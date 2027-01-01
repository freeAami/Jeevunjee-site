# Committee inbox: one-time setup (about 10 minutes)

When someone applies on the website:

- **A new row appears in a Google Sheet.** It has their answers, a **Status** dropdown (New → Reading → Asked a question → Approved / Not this time) and a column for committee notes.
- **Their documents stay in the trustee portal** (nothing is copied to Drive or attached to emails).
- **Altaf and Imran get an email** with the application and an **"Open in the applications sheet"** button. Documents are never attached to emails.
- **The applicant gets a short confirmation email** with their reference number, if they gave an email address.

To download everything as Excel: in the sheet, **File → Download → Microsoft Excel (.xlsx)**.

It's free. There are no new accounts, logins or servers: it runs inside the Google account that owns the sheet.

---

## 1. Create the sheet

1. Sign in to the Google account that should **own** the applications. Ideally that's a shared committee account rather than a personal one.
2. Go to <https://sheets.new> and name the sheet **Jeevunjee applications**.

## 2. Add the script

1. In the sheet: **Extensions → Apps Script**.
2. Delete what's in the editor, then paste in the whole of [`Code.gs`](./Code.gs).
3. Set who gets the emails: **Project Settings** (gear icon) → **Script properties → Add script property**. Name
   `ADMIN_EMAILS`, value the addresses separated by commas. Save. (Kept here, they survive every future update.)
4. Click **Save** (the disk icon).

## 3. Run setup once

1. In the toolbar's function dropdown, choose **setup**, then click **Run**.
2. Google asks for permission. Choose the account, then **Advanced → Go to project (unsafe) → Allow**.
   The warning appears because this is your own unpublished script. It only asks to use your sheet, to send
   email as you, and to contact the portal database.
3. The sheet now has a formatted **Applications** tab.

## 4. Put it online for the website

1. **Deploy → New deployment**. Click the gear icon and choose **Web app**.
2. Set **Execute as: Me** and **Who has access: Anyone**.
   ("Anyone" only means the website can ping it. It acts only on applications that really exist in the portal
   database, once each, and only with the secret that the applicant's own browser holds — so nobody can use the
   link to send emails, add fake rows or read anything.)
3. Click **Deploy**, then copy the **Web app URL**. It ends in `/exec`.

## 5. Connect the website

Send the `/exec` Web app URL and the sheet's URL to whoever manages the site. They go in `src/lib/application.ts`
and `src/content.ts`; pushing to GitHub redeploys the site automatically.

**Test it once:** send a test application on the live site. Within a few seconds you should see a new row and an
email to each admin. Then delete the test row (and the test application in the portal).

## 6. Give the other committee member access

Share the sheet with them (the **Share** button, as *Editor*). Nobody else should be added.

---

## 7. Payment reminders and new-trustee emails (about 5 minutes)

Once this is on, the script checks the portal every hour and:

- emails each student **a week before** a payment is due, **the day before**, and again **3 days after** if it still
  isn't marked paid (only active students on an ongoing course, with an email address in their file);
- emails **every trustee** when someone new joins as a trustee, so nobody can join unnoticed.

Each email goes once. Replies go to the trustees.

1. In Supabase → **SQL Editor → New query**, run `select public.set_mailer_key();` and copy the long key it shows.
2. In Apps Script → **Project Settings** (gear icon) → **Script properties → Add script property**: name
   `MAILER_KEY`, value the key. Save. (Keep it here only — not in `Code.gs`, not in the sheet.)
3. Back in the editor, choose **setupMailer** in the function dropdown and click **Run**. Allow the new permission
   (it needs to run on a timer).

To stop payment reminders, set `SEND_PAYMENT_REMINDERS = false` at the top of the script. If the key ever leaks, run
step 1 again and paste the new key: the old one stops working at once.

The same hourly check also picks up any new application whose instant email didn't go out, so none can be missed.

## Is it working?

Open the web app's `/exec` address in a browser. It says:

- **which version is live.** It should match `VERSION` at the top of [`Code.gs`](./Code.gs). If you see a different or
  older message, the latest script was pasted but not deployed: see "If you change the script later";
- **whether the email addresses, the key and the hourly check are set.** Each "no" points to the step above to redo.

In the portal, **Applications** shows a yellow notice when an application arrived but no email went out about it. The
application itself is safe there. Fix whatever the status page says "no" to, and the next hourly check sends the email.

## Day to day

- New applications arrive as emails. Click **Open in the applications sheet**.
- Change **Status** as you go. Use **Committee notes** for anything you want to remember.
- To reply, just reply to the notification email. It goes straight to the applicant.
- If an applicant asks for their data to be deleted: in the portal open the application and choose **Delete
  application & documents** (or, if they became a student, delete their documents in the student file); then delete
  their row in this sheet and the notification emails.

## If you change the script later

Paste the new [`Code.gs`](./Code.gs) over everything in the editor and **Save**. Pasting alone changes nothing on the
website: go to **Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy**. This keeps the same URL,
so the website doesn't need changing.

## Limits

A regular Gmail account can send about 100 emails a day through scripts. The script never sends more than 25
trustee emails, 20 applicant emails, 40 payment reminders and 10 new-trustee emails a day (`MAX_…_PER_DAY` at the top), so it can't use the quota up; anything
beyond that still arrives in the sheet and the portal. The database also pauses new applications after 15 in an
hour or 60 in a day.
