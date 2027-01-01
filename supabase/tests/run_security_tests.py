import os, subprocess, sys, uuid
HERE = os.path.dirname(os.path.abspath(__file__))
D = os.environ.get('PGHOST', '/home/claude/pgtest')
def psql(sql, db='jvj', role=None, uid=None):
    pre = ''
    if role:  # what PostgREST does for every website request
        pre += f"set role {role}; select set_config('request.jwt.claims', '{{\"role\":\"{role}\"}}', false); "
    pre += f"select set_config('request.jwt.claim.sub', '{uid or ''}', false); "
    r = subprocess.run(['psql','-h',D,'-p','54329','-U','postgres','-d',db,'-At','-q','-v','ON_ERROR_STOP=1','-c', pre + sql],
                       capture_output=True, text=True)
    out = [l for l in r.stdout.strip().split('\n') if l != '']
    return r.returncode == 0, (out[-1] if out else ''), r.stderr.strip()
fails = 0
def check(name, cond, detail=''):
    global fails
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else f'   <- {detail}'))
    if not cond: fails += 1
def ok(name, sql, **kw):
    s, out, err = psql(sql, **kw); check(name, s, err); return out
def denied(name, sql, **kw):
    s, out, err = psql(sql, **kw); check(name, not s, f'unexpectedly succeeded: {out}')
def equals(name, sql, expected, **kw):
    s, out, err = psql(sql, **kw); check(name, s and out == str(expected), f'got {out!r} {err}')
    return out

subprocess.run(['psql','-h',D,'-p','54329','-U','postgres','-qc','drop database if exists jvj'], capture_output=True)
subprocess.run(['psql','-h',D,'-p','54329','-U','postgres','-qc','drop role if exists anon; drop role if exists authenticated'], capture_output=True)
subprocess.run(['psql','-h',D,'-p','54329','-U','postgres','-qc','create database jvj'], check=True)
for f in [os.path.join(HERE, 'supabase_shim.sql'), os.path.join(HERE, '..', 'schema.sql'), os.path.join(HERE, '..', 'schema.sql')]:
    r = subprocess.run(['psql','-h',D,'-p','54329','-U','postgres','-d','jvj','-q','-v','ON_ERROR_STOP=1','-f',f], capture_output=True, text=True)
    check(f'load {f.split("/")[-1]}', r.returncode == 0, r.stderr[-600:])
if fails: sys.exit(1)

# --- sign-ups ---------------------------------------------------------------
tcode = ok('owner issues a trustee code in the SQL editor', "select issue_trustee_code('trustee@x.test')")
check('trustee code is 10 safe characters', len(tcode) == 10 and not any(c in tcode for c in '01IO'), tcode)
denied('anon cannot issue trustee codes', "select issue_trustee_code('evil@x.test')", role='anon')
denied('stranger cannot sign up', "insert into auth.users (email) values ('evil@x.test')")
denied('knowing the trustee email is not enough', "insert into auth.users (email) values ('trustee@x.test')")
denied('trustee email with a wrong code is refused', """insert into auth.users (email, raw_user_meta_data) values ('trustee@x.test', '{"access_code":"ABCDEFGHJK"}')""")
denied('trustee code is bound to its email', f"""insert into auth.users (email, raw_user_meta_data) values ('evil3@x.test', '{{"access_code":"{tcode}"}}')""")
A = ok('trustee signs up with email + code', f"""insert into auth.users (email, raw_user_meta_data) values ('Trustee@x.test', '{{"access_code":"{tcode.lower()}"}}') returning id""")
equals('trustee became admin', f"select role from profiles where id = '{A}'", 'admin')
equals('trustee code used up', "select coalesce(invite_code, 'none') || ':' || claimed from admin_emails", 'none:true')
denied('cannot issue a code for an email that already has a login', "select issue_trustee_code('trustee@x.test')")
denied('stranger with bogus code cannot sign up', """insert into auth.users (email, raw_user_meta_data) values ('evil2@x.test', '{"access_code":"ABCDEFGH"}')""")

# --- public applicant -------------------------------------------------------
fid = str(uuid.uuid4())
answers = """'{"fullName":"Test Applicant","email":"a@x.test","phone":"077","signatureName":"Test Applicant","dateOfBirth":"2004-04-22",
 "courseTitle":"BEng EEE","institution":"SLIIT","totalFeeLkr":"1320000","totalFeeForeign":"950","foreignCurrency":"GBP","durationYears":"3",
 "plan":[{"label":"Year 1","when":"2023-09","amountLkr":"440000","amountForeign":"","payer":"self"},
         {"label":"Year 3","when":"2025-09","amountLkr":"440000","amountForeign":"950","payer":"trust"}]}'::jsonb"""
files = f"""'[{{"field":"photo","label":"Passport photo","name":"me.jpg","path":"incoming/{fid}/photo.jpg","mime":"image/jpeg","size":1000,"padding":"{'x'*5000}"}},
             {{"field":"edu:1","label":"IGCSE certificate","name":"c.pdf","path":"incoming/{fid}/cert.pdf","mime":"application/pdf","size":2000}}]'::jsonb"""
token = 'tok_' + uuid.uuid4().hex + uuid.uuid4().hex
denied('anon upload needs a fresh random folder', "insert into storage.objects (bucket_id, name) values ('applications', 'incoming/junk/a/b/c.bin')", role='anon')
denied('anon cannot upload outside incoming/', f"insert into storage.objects (bucket_id, name) values ('applications', 'x/{fid}/a.jpg')", role='anon')
denied('anon submit refuses files that were never uploaded', f"select submit_application({answers}, {files}, '{token}')", role='anon')
ok('anon uploads application file', f"insert into storage.objects (bucket_id, name) values ('applications', 'incoming/{fid}/photo.jpg'), ('applications','incoming/{fid}/cert.pdf')", role='anon')
fid2 = str(uuid.uuid4())
ok('anon uploads into a second folder', f"insert into storage.objects (bucket_id, name) values ('applications', 'incoming/{fid2}/x.pdf')", role='anon')
denied('anon submit refuses files from two folders', f"""select submit_application({answers}, '[{{"path":"incoming/{fid}/photo.jpg"}},{{"path":"incoming/{fid2}/x.pdf"}}]')""", role='anon')
denied('anon submit refuses a bad token', f"select submit_application({answers}, {files}, 'short')", role='anon')
ref = ok('anon submits application', f"select submit_application({answers}, {files}, '{token}')", role='anon')
check('reference format', ref.startswith('JVJ-') and len(ref) == 14, ref)
denied("another application cannot claim the first one's files", f"select submit_application({answers}, {files})", role='anon')
denied('no more uploads into a used folder', f"insert into storage.objects (bucket_id, name) values ('applications', 'incoming/{fid}/more.jpg')", role='anon')
equals('notifier with a wrong token gets nothing', f"select coalesce(claim_notification('{ref}', 'tok_' || repeat('x', 40))::text, 'null')", 'null', role='anon')
equals('notifier with the token gets the application once', f"select claim_notification('{ref}', '{token}') ->> 'full_name'", 'Test Applicant', role='anon')
equals('second claim gets nothing', f"select coalesce(claim_notification('{ref}', '{token}')::text, 'null')", 'null', role='anon')
equals('anon cannot read applications', "select count(*) from applications", 0, role='anon')
denied('anon cannot insert application directly', "insert into applications (reference, full_name, answers) values ('x','y','{}')", role='anon')
denied('anon submit rejects bad file path', f"""select submit_application({answers}, '[{{"path":"../files/students/x"}}]')""", role='anon')
denied('anon submit needs a signature', """select submit_application('{"fullName":"X","email":"e"}', '[]')""", role='anon')
denied('anon cannot upload into student files', "insert into storage.objects (bucket_id, name) values ('files', 'students/x/a.pdf')", role='anon')
equals('anon cannot list storage', "select count(*) from storage.objects", 0, role='anon')
equals('anon cannot read students', "select count(*) from students", 0, role='anon')
denied('anon cannot issue access codes', "select issue_access_code(gen_random_uuid())", role='anon')

# --- trustee ----------------------------------------------------------------
equals('extra keys in file entries are dropped', "select count(*) from applications where files::text like '%padding%'", 0)
equals('trustee sees the application', "select count(*) from applications", 1, role='authenticated', uid=A)
ok('an abandoned upload ages', f"update storage.objects set created_at = now() - interval '2 days' where name = 'incoming/{fid2}/x.pdf'")
equals('trustee lists stale uploads', "select string_agg(n, ',') from stale_application_uploads() n", f'incoming/{fid2}/x.pdf', role='authenticated', uid=A)
equals('trustee can delete applicant uploads', f"with d as (delete from storage.objects where bucket_id = 'applications' and name = 'incoming/{fid2}/x.pdf' returning 1) select count(*) from d", 1, role='authenticated', uid=A)
denied('anon cannot list stale uploads', "select * from stale_application_uploads()", role='anon')
trust = equals('trusts seeded', "select count(*) from trusts", 2, role='authenticated', uid=A)
T = ok('get trust id', "select id from trusts where name = 'Rukan Trust'", role='authenticated', uid=A)
appid = ok('get application id', "select id from applications", role='authenticated', uid=A)
S1 = ok('trustee enrols applicant', f"select enrol_application('{appid}', '{T}')", role='authenticated', uid=A)
equals('student got a code', f"select code from students where id = '{S1}'", 'S-001', role='authenticated', uid=A)
equals('course created with fees', f"select title || '|' || total_fee_lkr || '|' || total_fee_foreign || foreign_currency from courses where student_id = '{S1}'", 'BEng EEE|1320000.00|950.00GBP', role='authenticated', uid=A)
equals('plan became 2 instalments', f"select string_agg(funded_by || ':' || coalesce(foreign_currency,'-'), ',' order by label) from instalments where student_id = '{S1}'", 'self:-,trust:GBP', role='authenticated', uid=A)
equals('application files became documents', f"select string_agg(category, ',' order by category) from documents where student_id = '{S1}'", 'certificate,photo', role='authenticated', uid=A)
equals('application marked accepted', f"select status from applications where id = '{appid}'", 'accepted', role='authenticated', uid=A)
S2 = ok('trustee adds another student by hand', "insert into students (full_name) values ('Other Student') returning id", role='authenticated', uid=A)
C2 = ok('course for other student', f"insert into courses (student_id, trust_id, title) values ('{S2}', '{T}', 'BSc') returning id", role='authenticated', uid=A)
ok('instalment for other student', f"insert into instalments (course_id, student_id, label, amount_lkr) values ('{C2}', '{S1}', 'Year 1', 1000)", role='authenticated', uid=A)
equals('instalment student forced to match course', f"select count(*) from instalments where course_id = '{C2}' and student_id = '{S2}'", 1, role='authenticated', uid=A)
equals('payment cost locked with rate', f"insert into payments (student_id, paid_on, amount_lkr, amount_foreign, foreign_currency, fx_rate) values ('{S1}', '2024-01-10', 50000, 325, 'GBP', 450) returning total_lkr", '196250.00', role='authenticated', uid=A)
denied('foreign amount needs a currency', f"insert into payments (student_id, paid_on, amount_foreign) values ('{S1}', '2024-01-10', 10)", role='authenticated', uid=A)
ok('trustee writes notes', f"insert into notes (student_id, body) values ('{S1}', 'private'), ('{S2}', 'private 2')", role='authenticated', uid=A)
ok('trustee uploads to student folder', f"insert into storage.objects (bucket_id, name) values ('files', 'students/{S1}/inv.pdf'), ('files', 'students/{S2}/inv.pdf')", role='authenticated', uid=A)
code = ok('trustee issues access code', f"select issue_access_code('{S1}')", role='authenticated', uid=A)
check('code is 8 safe characters', len(code) == 8 and not any(c in code for c in '01IO'), code)

# --- student ----------------------------------------------------------------
U = ok('student signs up with code', f"""insert into auth.users (email, raw_user_meta_data) values ('stu@x.test', '{{"access_code":"{code[:4]}-{code[4:].lower()}"}}') returning id""")
equals('student profile linked', f"select role || ':' || (student_id = '{S1}') from profiles where id = '{U}'", 'student:true')
denied('code works only once', f"""insert into auth.users (email, raw_user_meta_data) values ('stu2@x.test', '{{"access_code":"{code}"}}')""")
equals('student sees only themself', "select string_agg(id::text, ',') from students", S1, role='authenticated', uid=U)
equals('student sees own instalments only', "select count(*) from instalments", 2, role='authenticated', uid=U)
equals('student sees own payments', "select count(*) from payments", 1, role='authenticated', uid=U)
equals('student cannot see notes', "select count(*) from notes", 0, role='authenticated', uid=U)
equals('student cannot see applications', "select count(*) from applications", 0, role='authenticated', uid=U)
equals('student cannot see other profiles', "select count(*) from profiles", 1, role='authenticated', uid=U)
equals('student cannot edit their record', f"with u as (update students set full_name = 'hacked' where id = '{S1}' returning 1) select count(*) from u", 0, role='authenticated', uid=U)
denied('student cannot add notes', f"insert into notes (student_id, body) values ('{S1}', 'x')", role='authenticated', uid=U)
denied('student cannot log payments', f"insert into payments (student_id, paid_on) values ('{S1}', '2024-01-01')", role='authenticated', uid=U)
equals('student cannot mark instalments paid', "with u as (update instalments set status = 'paid' returning 1) select count(*) from u", 0, role='authenticated', uid=U)
ok('student uploads an invoice record', f"insert into documents (student_id, path, category, title, uploaded_by, uploaded_by_role) values ('{S1}', 'students/{S1}/x.pdf', 'invoice', 'Invoice', '{U}', 'student')", role='authenticated', uid=U)
denied('student cannot file it as identity', f"insert into documents (student_id, path, category, title, uploaded_by, uploaded_by_role) values ('{S1}', 'students/{S1}/y.pdf', 'identity', 'ID', '{U}', 'student')", role='authenticated', uid=U)
denied('student cannot pose as admin uploader', f"insert into documents (student_id, path, category, title, uploaded_by, uploaded_by_role) values ('{S1}', 'students/{S1}/y.pdf', 'invoice', 'I', '{U}', 'admin')", role='authenticated', uid=U)
denied('student cannot add to another file', f"insert into documents (student_id, path, category, title, uploaded_by, uploaded_by_role) values ('{S2}', 'students/{S2}/y.pdf', 'invoice', 'I', '{U}', 'student')", role='authenticated', uid=U)
# --- proof attached to a payment step ------------------------------------------
I1 = ok('find own instalment', f"select id from instalments where student_id = '{S1}' order by label limit 1", role='authenticated', uid=U)
I2 = ok('trustee finds the other student instalment', f"select id from instalments where student_id = '{S2}' limit 1", role='authenticated', uid=A)
PAY1 = ok('trustee finds the payment', f"select id from payments where student_id = '{S1}' limit 1", role='authenticated', uid=A)
ok('student attaches a cheque photo to own instalment', f"insert into documents (student_id, path, category, title, uploaded_by, uploaded_by_role, instalment_id) values ('{S1}', 'students/{S1}/chq.jpg', 'cheque', 'Cheque', '{U}', 'student', '{I1}')", role='authenticated', uid=U)
ok('student attaches a receipt to own payment', f"insert into documents (student_id, path, category, title, uploaded_by, uploaded_by_role, payment_id) values ('{S1}', 'students/{S1}/rcpt.jpg', 'receipt', 'Receipt', '{U}', 'student', '{PAY1}')", role='authenticated', uid=U)
denied('student cannot attach to another student instalment', f"insert into documents (student_id, path, category, title, uploaded_by, uploaded_by_role, instalment_id) values ('{S1}', 'students/{S1}/z.jpg', 'receipt', 'R', '{U}', 'student', '{I2}')", role='authenticated', uid=U)
denied('trustee cannot link a document to another student payment step', f"insert into documents (student_id, path, category, title, instalment_id) values ('{S1}', 'students/{S1}/z.jpg', 'receipt', 'R', '{I2}')", role='authenticated', uid=A)
denied('a document cannot be moved to another student step later', f"update documents set instalment_id = '{I2}' where path = 'students/{S1}/chq.jpg'", role='authenticated', uid=A)
equals('student sees proof linked to own instalment', f"select count(*) from documents where instalment_id = '{I1}'", 1, role='authenticated', uid=U)
ok('student uploads to own folder', f"insert into storage.objects (bucket_id, name) values ('files', 'students/{S1}/mine.pdf')", role='authenticated', uid=U)
denied('student cannot upload to another folder', f"insert into storage.objects (bucket_id, name) values ('files', 'students/{S2}/x.pdf')", role='authenticated', uid=U)
equals('student storage view is own files + own application files', "select string_agg(name, ',' order by name) from storage.objects",
       f"incoming/{fid}/cert.pdf,incoming/{fid}/photo.jpg,students/{S1}/inv.pdf,students/{S1}/mine.pdf", role='authenticated', uid=U)
denied('student cannot issue codes', f"select issue_access_code('{S2}')", role='authenticated', uid=U)
denied('student cannot enrol', f"select enrol_application('{appid}', '{T}')", role='authenticated', uid=U)
equals('student cannot delete files', "with u as (delete from storage.objects returning 1) select count(*) from u", 0, role='authenticated', uid=U)
equals('student cannot read admin allow-list', "select count(*) from admin_emails", 0, role='authenticated', uid=U)
denied('random_code not callable from the site', "select random_code(5)", role='anon')
denied('student cannot issue trustee codes', "select issue_trustee_code('x@x.test')", role='authenticated', uid=U)
denied('student cannot list stale uploads', "select * from stale_application_uploads()", role='authenticated', uid=U)
equals('student cannot delete applicant uploads', "with d as (delete from storage.objects where bucket_id = 'applications' returning 1) select count(*) from d", 0, role='authenticated', uid=U)

# --- trustee invites (Trustees page): only the owner makes codes, and codes last 48 hours -------------
denied('anon cannot create trustee invites', "select issue_trustee_invite('x')", role='anon')
denied('student cannot create trustee invites', "select issue_trustee_invite('x')", role='authenticated', uid=U)
denied('a trustee who is not the owner cannot create invites', "select issue_trustee_invite('x')", role='authenticated', uid=A)
inv_owner = ok('owner creates their own code in the SQL editor', "select issue_trustee_invite('Owner')")
O = ok('owner signs up with that code', f"""insert into auth.users (email, raw_user_meta_data) values ('owner@x.test', '{{"access_code":"{inv_owner}","full_name":"Owner"}}') returning id""")
equals('a code from the SQL editor makes the owner', f"select role || '|' || can_invite from profiles where id = '{O}'", 'admin|true')
denied('a trustee who is not the owner cannot issue email-bound trustee codes either', "select issue_trustee_code('sneaky@x.test')", role='authenticated', uid=A)
equals('an email-bound trustee is not the owner', f"select can_invite::text from profiles where id = '{A}'", 'false')
equals('trustee cannot make themselves the owner', f"with u as (update profiles set can_invite = true where id = '{A}' returning 1) select count(*) from u", 0, role='authenticated', uid=A)
ok('the portal owner can still issue an email-bound trustee code', "select issue_trustee_code('later.trustee@x.test')", role='authenticated', uid=O)
denied('an invite must say who it is for', "select issue_trustee_invite('  ')", role='authenticated', uid=O)
inv = ok('owner creates an invite in the portal', "select issue_trustee_invite('For Imran')", role='authenticated', uid=O)
check('invite code is 10 safe characters', len(inv) == 10 and not any(c in inv for c in '01IO'), inv)
equals('invite lasts 48 hours', f"select (expires_at - created_at) = interval '48 hours' from trustee_invites where code = '{inv}'", 't')
equals('anyone can check a working code', f"select trustee_code_ok('{inv[:5].lower()}-{inv[5:]}')", 't', role='anon')
equals('a wrong code checks as not working', "select trustee_code_ok('ABCDEFGHJK')", 'f', role='anon')
equals('a student code is not a trustee code', f"select trustee_code_ok('{code}')", 'f', role='anon')
equals('anon cannot read invites', "select count(*) from trustee_invites", 0, role='anon')
equals('student cannot read invites', "select count(*) from trustee_invites", 0, role='authenticated', uid=U)
equals('trustee sees invites', "select count(*) from trustee_invites", 2, role='authenticated', uid=A)
denied('trustee cannot write invite codes directly', "insert into trustee_invites (code, label, expires_at, can_invite) values ('AAAAAAAAAA', 'x', now() + interval '1 year', true)", role='authenticated', uid=A)
equals('trustee cannot extend an invite', "with u as (update trustee_invites set expires_at = now() + interval '1 year' returning 1) select count(*) from u", 0, role='authenticated', uid=O)
B = ok('new trustee links their own email with the invite', f"""insert into auth.users (email, raw_user_meta_data) values ('New.Trustee@x.test', '{{"access_code":"{inv[:5]}-{inv[5:]}","full_name":"New Trustee"}}') returning id""")
equals('invite made them a trustee, not an owner', f"select role || '|' || full_name || '|' || can_invite from profiles where id = '{B}'", 'admin|New Trustee|false')
denied('a trustee invited from the portal cannot invite others', "select issue_trustee_invite('x')", role='authenticated', uid=B)
equals('invite records who used it', f"select used_email || '|' || (used_by = '{B}') from trustee_invites where code = '{inv}'", 'new.trustee@x.test|true', role='authenticated', uid=A)
equals('used code no longer checks as working', f"select trustee_code_ok('{inv}')", 'f', role='anon')
denied('invite works only once', f"""insert into auth.users (email, raw_user_meta_data) values ('second@x.test', '{{"access_code":"{inv}"}}')""")
equals('new trustee sees students', "select count(*) from students", 2, role='authenticated', uid=B)
equals('student cannot cancel invites', "with d as (delete from trustee_invites returning 1) select count(*) from d", 0, role='authenticated', uid=U)
equals('used invites cannot be deleted', f"with d as (delete from trustee_invites where code = '{inv}' returning 1) select count(*) from d", 0, role='authenticated', uid=B)
spare = ok('owner creates an invite to cancel', "select issue_trustee_invite('Spare')", role='authenticated', uid=O)
equals('any trustee can cancel an unused invite', f"with d as (delete from trustee_invites where code = '{spare}' returning 1) select count(*) from d", 1, role='authenticated', uid=B)
denied('cancelled invite no longer works', f"""insert into auth.users (email, raw_user_meta_data) values ('third@x.test', '{{"access_code":"{spare}"}}')""")
old = ok('owner creates an invite to let expire', "select issue_trustee_invite('Old')", role='authenticated', uid=O)
ok('the invite expires', f"update trustee_invites set expires_at = now() - interval '1 minute' where code = '{old}'")
denied('expired invite does not work', f"""insert into auth.users (email, raw_user_meta_data) values ('late@x.test', '{{"access_code":"{old}"}}')""")

# --- reminder and new-trustee emails (Apps Script mailer) ------------------------------------------
import json
denied('anon cannot make the mailer key', "select set_mailer_key()", role='anon')
denied('trustee cannot make the mailer key', "select set_mailer_key()", role='authenticated', uid=A)
MK = ok('owner makes the mailer key in the SQL editor', "select set_mailer_key()")
check('mailer key is long and random', len(MK) == 64, MK)
equals('wrong key gets nothing', "select coalesce(mailer_digest(repeat('a', 64))::text, 'none')", 'none', role='anon')
equals('no key gets nothing', "select coalesce(mailer_digest(null)::text, 'none')", 'none', role='anon')
ok('a student with payments coming up', """do $$ declare s uuid; c uuid; t date := (now() at time zone 'Asia/Colombo')::date; begin
  insert into students (full_name, email) values ('Remind Me', 'remind@x.test') returning id into s;
  insert into courses (student_id, title) values (s, 'BSc') returning id into c;
  insert into instalments (course_id, student_id, label, due_date, amount_lkr) values
    (c, s, 'Week', t + 5, 1000), (c, s, 'Tomorrow', t + 1, 1000), (c, s, 'Late', t - 4, 1000), (c, s, 'Far', t + 40, 1000),
    (c, s, 'Yesterday', t - 1, 1000);
  insert into instalments (course_id, student_id, label, due_date, amount_lkr, status) values (c, s, 'Cancelled', t + 3, 1000, 'cancelled');
  insert into students (full_name) values ('No Email') returning id into s;
  insert into courses (student_id, title) values (s, 'BA') returning id into c;
  insert into instalments (course_id, student_id, label, due_date, amount_lkr) values (c, s, 'Week', t + 5, 1000);
end $$""")
d = json.loads(ok('mailer collects its emails', f"select mailer_digest('{MK}')::text", role='anon') or 'null')
mine = sorted(f"{r['label']}:{r['kind']}" for r in d['reminders'] if r['email'] == 'remind@x.test')
check('reminders: due within a week, tomorrow, and overdue; not cancelled, far off or no email', mine == ['Late:overdue', 'Tomorrow:day', 'Week:week'] and len(d['reminders']) == 3, str(d['reminders']))
check('trustees who joined are announced', len(d['new_trustees']) >= 1, str(d['new_trustees']))
d = json.loads(ok('mailer asks again', f"select mailer_digest('{MK}')::text", role='anon') or 'null')
check('each reminder and announcement goes once', d['reminders'] == [] and d['new_trustees'] == [], str(d))
equals('anon cannot read reminders sent', "select count(*) from reminders_sent", 0, role='anon')
equals('student cannot read reminders sent', "select count(*) from reminders_sent", 0, role='authenticated', uid=U)
equals('trustee sees reminders sent', "select count(*) from reminders_sent", 3, role='authenticated', uid=A)
equals('trustee cannot change the announced flag', f"with u as (update profiles set announced = false where id = '{A}' returning 1) select count(*) from u", 0, role='authenticated', uid=A)
inv3 = ok('owner invites one more', "select issue_trustee_invite('Later')", role='authenticated', uid=O)
ok('later trustee joins', f"""insert into auth.users (email, raw_user_meta_data) values ('later@x.test', '{{"access_code":"{inv3}","full_name":"Later Trustee"}}') returning id""")
d = json.loads(ok('mailer asks after the new trustee', f"select mailer_digest('{MK}')::text", role='anon') or 'null')
check('the other trustees are told about the new one', [t['email'] for t in d['new_trustees']] == ['later@x.test']
      and {'trustee@x.test', 'owner@x.test', 'new.trustee@x.test'} <= set(d['trustee_emails']) and 'later@x.test' not in d['trustee_emails'], str(d))
# --- applications whose instant email never went out -------------------------------------------------
ok('an application arrives and its ping is lost', "insert into applications (reference, full_name, answers, created_at) values ('JVJ-T-LOST', 'Lost Ping', '{}', now() - interval '20 days')")
ok('one has only just arrived', "insert into applications (reference, full_name, answers) values ('JVJ-T-FRESH', 'Fresh', '{}')")
ok('one was already read', "insert into applications (reference, full_name, answers, status, created_at) values ('JVJ-T-READ', 'Read', '{}', 'reviewing', now() - interval '1 day')")
equals('wrong key gets no applications', "select coalesce(mailer_applications(repeat('a', 64))::text, 'none')", 'none', role='anon')
equals('no key gets no applications', "select coalesce(mailer_applications(null)::text, 'none')", 'none', role='anon')
equals('a trustee without the key gets none either', "select coalesce(mailer_applications('x')::text, 'none')", 'none', role='authenticated', uid=A)
equals('only the missed one is handed over', f"select string_agg(x ->> 'reference', ',') from jsonb_array_elements(mailer_applications('{MK}')) x", 'JVJ-T-LOST', role='anon')
equals('and only once', f"select mailer_applications('{MK}')::text", '[]', role='anon')
equals('releasing needs the key', "select mailer_release_application(repeat('a', 64), 'JVJ-T-LOST')", 'f', role='anon')
equals('a failed email hands it back', f"select mailer_release_application('{MK}', 'JVJ-T-LOST')", 't', role='anon')
equals('so the next run gets it again', f"select string_agg(x ->> 'full_name', ',') from jsonb_array_elements(mailer_applications('{MK}')) x", 'Lost Ping', role='anon')
denied('the key check is not callable from the site', f"select mailer_key_ok('{MK}')", role='anon')
ok('clear those applications', "delete from applications where reference like 'JVJ-T-%'")
ok('owner replaces the mailer key', "select set_mailer_key()")
equals('the old key stops working', f"select coalesce(mailer_digest('{MK}')::text, 'none')", 'none', role='anon')
# --- amounts written the way people write them ------------------------------------------------------
for wrote, want in [('1,320,000', '1320000.00'), ('Rs. 220 000/=', '220000.00'), ('LKR 50,000.50', '50000.50'), ('12 lakhs', '-'), ('400k', '-'), ('', '-'), ('99999999999999', '-')]:
    equals(f'amount “{wrote}” reads as {want}', f"select coalesce(as_amount('{wrote}')::text, '-')", want)
MESSY = ok('an application with commas and odd answers', '''insert into applications (reference, full_name, answers) values ('JVJ-E-1', 'Comma Person',
  '{"fullName":"Comma Person","dateOfBirth":"2005-02-31","courseTitle":"BSc","durationYears":"3","startMonth":"2026-13","totalFeeLkr":"1,320,000","foreignCurrency":"XYZ",
    "plan":[{"label":"Y1","when":"2026-09","amountLkr":"220,000"},{"label":"Y2","amountLkr":"about 4 lakhs"}]}') returning id''')
S9 = ok('can be accepted', f"select enrol_application('{MESSY}', '{T}')", role='authenticated', uid=A)
equals('the fee keeps its full amount', f"select total_fee_lkr || '|' || duration_years from courses where student_id = '{S9}'", '1320000.00|3.0')
equals('a readable instalment is right, an unreadable one is 0 with a note', f"select string_agg(label || ':' || amount_lkr || ':' || coalesce(due_date::text, '-') || ':' || (notes is not null), ',' order by label) from instalments where student_id = '{S9}'", 'Y1:220000.00:2026-09-01:false,Y2:0.00:-:true')
ok('remove that student', f"delete from students where id = '{S9}'")
ok('and the application', f"delete from applications where id = '{MESSY}'")
# --- flood guards ---------------------------------------------------------------
ok('fill the hour with applications', "insert into applications (reference, full_name, answers) select 'JVJ-F-' || g, 'F', '{}' from generate_series(1, 14) g")
s_, out_, err_ = psql(f"""select submit_application('{{"fullName":"X","email":"e","signatureName":"X"}}', '[]')""", role='anon')
check('submissions pause after 15 an hour', not s_ and 'JVJ_BUSY' in err_, err_ or out_)
ok('clear the flood', "delete from applications where reference like 'JVJ-F-%'")
ok('fill the hour with uploads', "insert into storage.objects (bucket_id, name) select 'applications', 'incoming/' || gen_random_uuid() || '/f' from generate_series(1, 150)")
denied('uploads pause after 150 an hour', f"insert into storage.objects (bucket_id, name) values ('applications', 'incoming/{uuid.uuid4()}/a.jpg')", role='anon')
ok('clear the uploads', "delete from storage.objects where name like 'incoming/%/f'")

equals('records untouched after student attempts', f"select (select full_name from students where id = '{S1}') || '|' || (select count(*) from instalments where status='paid') || '|' || (select count(*) from storage.objects)", 'Test Applicant|0|5', role='authenticated', uid=A)
# --- one currency ----------------------------------------------------------------
denied('anon cannot convert currencies', "select convert_to_rupees('{\"GBP\": 400}')", role='anon')
denied('student cannot convert currencies', "select convert_to_rupees('{\"GBP\": 400}')", role='authenticated', uid=U)
denied('unknown currency refused', "select convert_to_rupees('{\"XYZ\": 400}')", role='authenticated', uid=A)
denied('zero rate refused', "select convert_to_rupees('{\"GBP\": 0}')", role='authenticated', uid=A)
equals('trustee converts old foreign amounts', "select convert_to_rupees('{\"GBP\": 400}')", 3, role='authenticated', uid=A)
equals('payment kept its own locked rate', f"select amount_lkr || '|' || amount_foreign || '|' || total_lkr from payments where id = '{PAY1}'", '196250.00|0.00|196250.00', role='authenticated', uid=A)
equals('instalment folded into rupees', f"select amount_lkr || '|' || amount_foreign from instalments where student_id = '{S1}' and label = 'Year 3'", '820000.00|0.00', role='authenticated', uid=A)
equals('course fee folded into rupees', f"select total_fee_lkr || '|' || coalesce(foreign_currency, '-') from courses where student_id = '{S1}'", '1700000.00|-', role='authenticated', uid=A)
equals('conversion leaves a note', f"select count(*) from instalments where notes like '%950.00 GBP, converted at 400%'", 1, role='authenticated', uid=A)
equals('running it again changes nothing', "select convert_to_rupees('{\"GBP\": 400}')", 0, role='authenticated', uid=A)
# --- deletion ------------------------------------------------------------------
P = ok('find the application photo document', f"select id from documents where student_id = '{S1}' and category = 'photo'", role='authenticated', uid=A)
equals('trustee deletes the photo document', f"with d as (delete from documents where id = '{P}' returning 1) select count(*) from d", 1, role='authenticated', uid=A)
equals('deleted photo is gone from the application too', f"select count(*) from applications where files::text like '%photo.jpg%'", 0)
equals('deleted photo is no longer the student photo', f"select coalesce(photo_path, 'none') from students where id = '{S1}'", 'none')
equals('trustee can remove the stored file', f"with d as (delete from storage.objects where bucket_id = 'applications' and name = 'incoming/{fid}/photo.jpg' returning 1) select count(*) from d", 1, role='authenticated', uid=A)
ok('trustee deletes the student', f"delete from students where id = '{S1}'", role='authenticated', uid=A)
ok('re-enrol the application', f"select enrol_application('{appid}', '{T}')", role='authenticated', uid=A)
equals('re-enrolment does not bring the deleted photo back', "select count(*) from documents where category = 'photo'", 0, role='authenticated', uid=A)
print(f'\n{fails} failure(s)')
sys.exit(1 if fails else 0)
