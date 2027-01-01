# Sign-in emails

The two emails people get from the portal. They replace Supabase's plain default ones, and their buttons open
<https://jeevunjee.com/#/portal/confirm> directly, where the person presses one button to finish.

| File | Supabase template | Subject |
| --- | --- | --- |
| `confirm-sign-up.html` | Confirm sign up | `Confirm your email for the Jeevunjee Scholarship portal` |
| `reset-password.html` | Reset password | `Choose a new password for the Jeevunjee Scholarship portal` |

## Put them live (about 10 minutes, once)

**1. Add a real sender.** Supabase's built-in email only reaches people on the Supabase team, sends a couple of emails an
hour, and on the free plan its templates can't be edited. Any sender fixes all three. With a Gmail account:

1. On the Google account that should send the emails, turn on 2-Step Verification, then make an
   [app password](https://myaccount.google.com/apppasswords) named *Jeevunjee*.
2. Supabase → **Authentication → Emails → SMTP Settings** → turn on **Enable custom SMTP**:
   sender email = that Gmail address, sender name = `Jeevunjee Family Scholarship`, host = `smtp.gmail.com`,
   port = `465`, username = that Gmail address, password = the app password. **Save.**

**2. Paste the templates.** Supabase → **Authentication → Emails → Templates**. For each row in the table above, set the
subject, switch the body to **Source**, replace everything with the file's contents, and **Save**.
Put the site live first: the button needs the confirm page on jeevunjee.com.

**3. Check.** On the site: **Sign in → Forgot password?** with your own email. The email should look like the design, and
its button should open "Reset your password" on jeevunjee.com.

Never put the app password in this repo or in a message. It goes in Supabase only.
