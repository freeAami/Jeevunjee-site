-- =====================================================================================================
-- Jeevunjee Scholarship portal — database schema for Supabase.
--
-- Run this once in the Supabase dashboard: SQL Editor → New query → paste this whole file → Run.
-- It is safe to run again; it only creates what is missing.
--
-- Who can see what (enforced by the database itself, not the website):
--   • Trustees (admins) see and edit everything.
--   • A student sees only their own profile, course, payment schedule and documents, and can upload
--     invoices, results and receipts to their own file. They never see notes or other students.
--   • The public can only submit an application (and upload its files). They can read nothing back.
-- =====================================================================================================

-- ---------- trusts ------------------------------------------------------------------------------------
create table if not exists public.trusts (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  created_at timestamptz not null default now()
);
insert into public.trusts (name) values ('Rukan Trust'), ('Y A J Noorbhai Trust') on conflict (name) do nothing;

-- ---------- trustee email allow-list (filled in during setup; never readable from the website) ---------
-- A trustee login needs BOTH the listed email and a one-time trustee code (see issue_trustee_code), so knowing
-- a trustee's email address is never enough to sign up as them.
create table if not exists public.admin_emails (
  email text primary key,
  claimed boolean not null default false
);
alter table public.admin_emails add column if not exists invite_code text;
alter table public.admin_emails add column if not exists invite_expires timestamptz;

-- ---------- trustee invites (the usual way to add a trustee) -------------------------------------------
-- A trustee creates a one-time code in the portal (Trustees page). Whoever holds it can link their own email as a
-- trustee login, once, within 48 hours. Codes are only created by the portal owner and never listed
-- to the public; used invites stay as a record of who joined and from which code.
create table if not exists public.trustee_invites (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  label text not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by uuid references auth.users (id) on delete set null,
  used_email text
);

-- ---------- applications from the public website -----------------------------------------------------
create table if not exists public.applications (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  status text not null default 'new' check (status in ('new', 'reviewing', 'interview', 'accepted', 'declined')),
  full_name text not null,
  email text,
  phone text,
  answers jsonb not null,
  files jsonb not null default '[]'::jsonb,   -- [{ field, label, name, path, mime, size }] in the "applications" bucket
  review_notes text,
  created_at timestamptz not null default now()
);
-- The applicant's browser holds a random token; only its hash is kept. The email notifier must present it.
alter table public.applications add column if not exists notify_token_hash text;
alter table public.applications add column if not exists notified_at timestamptz;
create index if not exists applications_created_idx on public.applications (created_at);

-- ---------- students ----------------------------------------------------------------------------------
create sequence if not exists public.student_code_seq start 1;

create table if not exists public.students (
  id uuid primary key default gen_random_uuid(),
  -- Short unique code shown everywhere, so two students with the same name are never mixed up.
  code text not null unique default ('S-' || lpad(nextval('public.student_code_seq')::text, 3, '0')),
  status text not null default 'active' check (status in ('active', 'paused', 'completed', 'withdrawn')),
  full_name text not null,
  preferred_name text,
  date_of_birth date,
  nic text,
  phone text,
  whatsapp text,
  email text,
  address text,
  city text,
  school text,
  guardian_details text,
  family_situation text,
  ambition text,
  photo_bucket text,
  photo_path text,
  application_id uuid references public.applications (id) on delete set null,
  access_code text unique,
  access_code_expires timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.applications add column if not exists student_id uuid references public.students (id) on delete set null;

-- ---------- logins ------------------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  role text not null check (role in ('admin', 'student')),
  student_id uuid references public.students (id) on delete cascade,
  email text,
  full_name text,
  created_at timestamptz not null default now(),
  check ((role = 'student') = (student_id is not null))
);

-- ---------- courses, instalments, payments ------------------------------------------------------------
create table if not exists public.courses (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students (id) on delete cascade,
  trust_id uuid references public.trusts (id),
  title text not null,
  institution text,
  awarding_body text,
  start_date date,
  duration_years numeric(3, 1),
  payment_plan text,
  total_fee_lkr numeric(14, 2) not null default 0,
  total_fee_foreign numeric(14, 2) not null default 0,
  foreign_currency text check (foreign_currency in ('GBP', 'USD', 'EUR', 'AUD')),
  status text not null default 'ongoing' check (status in ('ongoing', 'completed', 'paused', 'withdrawn')),
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists public.instalments (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses (id) on delete cascade,
  student_id uuid not null references public.students (id) on delete cascade,   -- copied from the course
  label text not null,
  due_date date,
  amount_lkr numeric(14, 2) not null default 0,
  amount_foreign numeric(14, 2) not null default 0,
  foreign_currency text check (foreign_currency in ('GBP', 'USD', 'EUR', 'AUD')),
  funded_by text not null default 'trust' check (funded_by in ('trust', 'self')),
  status text not null default 'due' check (status in ('due', 'paid', 'cancelled')),
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students (id) on delete cascade,
  course_id uuid references public.courses (id) on delete set null,
  instalment_id uuid references public.instalments (id) on delete set null,
  trust_id uuid references public.trusts (id),
  paid_on date not null,
  amount_lkr numeric(14, 2) not null default 0,
  amount_foreign numeric(14, 2) not null default 0,
  foreign_currency text check (foreign_currency in ('GBP', 'USD', 'EUR', 'AUD')),
  -- Rupees per 1 unit of foreign currency on the day it was paid, so the real cost to the trust is fixed.
  fx_rate numeric(12, 4),
  total_lkr numeric(16, 2) generated always as (amount_lkr + coalesce(amount_foreign * fx_rate, 0)) stored,
  method text,
  paid_to text,
  reference text,
  notes text,
  recorded_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  check (amount_foreign = 0 or foreign_currency is not null)
);

-- ---------- documents and notes -----------------------------------------------------------------------
create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students (id) on delete cascade,
  bucket text not null default 'files' check (bucket in ('files', 'applications')),
  path text not null,
  category text not null check (category in
    ('photo', 'identity', 'certificate', 'results', 'invoice', 'cheque', 'receipt', 'fee_schedule', 'application', 'income', 'other')),
  title text not null,
  mime text,
  size_bytes bigint,
  uploaded_by uuid default auth.uid() references auth.users (id) on delete set null,
  uploaded_by_role text not null default 'admin' check (uploaded_by_role in ('admin', 'student', 'applicant')),
  created_at timestamptz not null default now()
);

create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students (id) on delete cascade,
  body text not null,
  author uuid default auth.uid() references auth.users (id) on delete set null,
  author_name text,
  created_at timestamptz not null default now()
);

create index if not exists courses_student_idx on public.courses (student_id);
create index if not exists instalments_student_idx on public.instalments (student_id);
create index if not exists instalments_due_idx on public.instalments (due_date) where status = 'due';
create index if not exists payments_student_idx on public.payments (student_id);
create index if not exists documents_student_idx on public.documents (student_id);
create index if not exists notes_student_idx on public.notes (student_id);
-- Every link between tables has an index, so deletes and look-ups stay quick as the trust grows.
create index if not exists applications_student_idx on public.applications (student_id);
create index if not exists students_application_idx on public.students (application_id);
create index if not exists profiles_student_idx on public.profiles (student_id);
create index if not exists courses_trust_idx on public.courses (trust_id);
create index if not exists instalments_course_idx on public.instalments (course_id);
create index if not exists payments_course_idx on public.payments (course_id);
create index if not exists payments_instalment_idx on public.payments (instalment_id);
create index if not exists payments_trust_idx on public.payments (trust_id);
create index if not exists payments_recorded_by_idx on public.payments (recorded_by);
create index if not exists documents_uploaded_by_idx on public.documents (uploaded_by);
create index if not exists notes_author_idx on public.notes (author);
create index if not exists trustee_invites_created_by_idx on public.trustee_invites (created_by);
create index if not exists trustee_invites_used_by_idx on public.trustee_invites (used_by);

-- ---------- emails sent by the Apps Script mailer (Nov 2026) --------------------------------------------
-- The mailer proves itself with a long random key; only its hash is kept. Make one with set_mailer_key().
create table if not exists public.mailer_key (
  id int primary key default 1 check (id = 1),
  key_hash text not null,
  created_at timestamptz not null default now()
);
-- One row per payment reminder sent, so each reminder goes out once.
create table if not exists public.reminders_sent (
  instalment_id uuid not null references public.instalments (id) on delete cascade,
  kind text not null check (kind in ('week', 'day', 'overdue')),
  sent_at timestamptz not null default now(),
  primary key (instalment_id, kind)
);
-- A new trustee login stays "not announced" until the other trustees have been emailed about it.
alter table public.profiles add column if not exists announced boolean not null default true;
-- Only the owner makes trustee codes. A code made in the SQL editor makes an owner; codes made in the portal don't.
alter table public.trustee_invites add column if not exists can_invite boolean not null default false;
alter table public.profiles add column if not exists can_invite boolean not null default false;

-- ---------- proof for each payment step (Nov 2026) -----------------------------------------------------
-- A document can belong to one step of the payment schedule (an instalment) and/or one logged payment,
-- so the invoice, the cheque from the trust and the institution's receipt sit together with that payment.
alter table public.documents add column if not exists instalment_id uuid references public.instalments (id) on delete set null;
alter table public.documents add column if not exists payment_id uuid references public.payments (id) on delete set null;
create index if not exists documents_instalment_idx on public.documents (instalment_id) where instalment_id is not null;
create index if not exists documents_payment_idx on public.documents (payment_id) where payment_id is not null;
-- Older databases have the category check without 'cheque'.
alter table public.documents drop constraint if exists documents_category_check;
alter table public.documents add constraint documents_category_check check (category in
  ('photo', 'identity', 'certificate', 'results', 'invoice', 'cheque', 'receipt', 'fee_schedule', 'application', 'income', 'other'));

-- A document may only point at an instalment or payment of the same student.
create or replace function public.check_document_link() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.instalment_id is not null and not exists
     (select 1 from public.instalments i where i.id = new.instalment_id and i.student_id = new.student_id) then
    raise exception 'JVJ_LINK_MISMATCH: that payment step belongs to a different student';
  end if;
  if new.payment_id is not null and not exists
     (select 1 from public.payments p where p.id = new.payment_id and p.student_id = new.student_id) then
    raise exception 'JVJ_LINK_MISMATCH: that payment belongs to a different student';
  end if;
  return new;
end $$;

drop trigger if exists documents_link_check on public.documents;
create trigger documents_link_check before insert or update of instalment_id, payment_id, student_id on public.documents
  for each row execute function public.check_document_link();

-- =====================================================================================================
-- Helpers
-- =====================================================================================================

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

create or replace function public.my_student_id() returns uuid
language sql stable security definer set search_path = public as $$
  select student_id from public.profiles where id = auth.uid() and role = 'student' limit 1;
$$;

-- Random code from a strong source (gen_random_uuid). No 0/O/1/I so it can be read out over the phone.
create or replace function public.random_code(n int) returns text
language plpgsql volatile set search_path = public as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  out text := '';
  bytes bytea;
  i int;
begin
  while length(out) < n loop
    bytes := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    -- bytes 6 and 8 carry the uuid version/variant bits; skip them
    for i in 0..15 loop
      if i not in (6, 8) and length(out) < n then
        out := out || substr(alphabet, 1 + (get_byte(bytes, i) % 32), 1);
      end if;
    end loop;
  end loop;
  return out;
end $$;

create or replace function public.touch_updated_at() returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;

drop trigger if exists students_touch on public.students;
create trigger students_touch before update on public.students
  for each row execute function public.touch_updated_at();

-- Instalments always belong to the same student as their course.
create or replace function public.instalment_student() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select student_id into new.student_id from public.courses where id = new.course_id;
  return new;
end $$;

drop trigger if exists instalments_student on public.instalments;
create trigger instalments_student before insert or update of course_id on public.instalments
  for each row execute function public.instalment_student();

-- =====================================================================================================
-- Sign-up: only allow-listed trustees, or students holding a valid access code, may create an account.
-- Anyone else is refused, so the sign-up form cannot be used by strangers.
-- =====================================================================================================

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_code text := upper(replace(trim(coalesce(new.raw_user_meta_data ->> 'access_code', '')), '-', ''));
  v_owner boolean;
  v_student public.students%rowtype;
begin
  -- Trustee invite: a valid, unused code from the Trustees page makes this login a trustee, whatever its email.
  if v_code <> '' then
    update public.trustee_invites set used_at = now(), used_by = new.id, used_email = lower(new.email)
      where code = v_code and used_at is null and expires_at > now()
      returning can_invite into v_owner;
    if found then
      update public.admin_emails set claimed = true, invite_code = null, invite_expires = null
        where lower(email) = lower(new.email);
      insert into public.profiles (id, role, email, full_name, announced, can_invite)
        values (new.id, 'admin', new.email, nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), false, v_owner);
      return new;
    end if;
  end if;

  -- Trustee (older route): the email must be on the list AND the matching one-time trustee code must be given.
  if exists (select 1 from public.admin_emails where lower(email) = lower(new.email)) then
    if v_code <> '' and exists (select 1 from public.admin_emails
                                where lower(email) = lower(new.email) and not claimed
                                  and invite_code = v_code and invite_expires > now()
                                for update) then
      update public.admin_emails set claimed = true, invite_code = null, invite_expires = null
        where lower(email) = lower(new.email);
      insert into public.profiles (id, role, email, full_name, announced)
        values (new.id, 'admin', new.email, nullif(new.raw_user_meta_data ->> 'full_name', ''), false);
      return new;
    end if;
    raise exception 'JVJ_SIGNUP_NOT_ALLOWED';
  end if;

  if v_code <> '' then
    select * into v_student from public.students
      where access_code = v_code and access_code_expires > now()
      for update;
    if found then
      insert into public.profiles (id, role, student_id, email, full_name)
        values (new.id, 'student', v_student.id, new.email, v_student.full_name);
      update public.students set access_code = null, access_code_expires = null where id = v_student.id;
      return new;
    end if;
  end if;

  raise exception 'JVJ_SIGNUP_NOT_ALLOWED';
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Trustee creates a one-time code (valid 14 days) that lets a student create their login.
create or replace function public.issue_access_code(p_student uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  loop
    v := public.random_code(8);
    exit when not exists (select 1 from public.students where access_code = v);
  end loop;
  update public.students set access_code = v, access_code_expires = now() + interval '14 days' where id = p_student;
  if not found then raise exception 'student not found'; end if;
  return v;
end $$;

-- One-time trustee code (valid 7 days). Run from the Supabase SQL editor by the project owner:
--   select public.issue_trustee_code('trustee@example.com');
-- or by the portal owner when signed in. Give the code to the trustee privately; they enter it when creating their login.
create or replace function public.issue_trustee_code(p_email text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v text;
  e text := lower(trim(coalesce(p_email, '')));
begin
  -- Allowed for the portal owner (can_invite), or for the project owner in the SQL editor (no website request behind
  -- it: every call from the website carries request.jwt.claims, set by Supabase itself). Ordinary trustees can't,
  -- the same rule as issue_trustee_invite, so this older route is not a way around "only the owner adds trustees".
  if not (coalesce(current_setting('request.jwt.claims', true), '') = ''
          or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and can_invite)) then
    raise exception 'only the portal owner can make trustee codes';
  end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid email'; end if;
  if exists (select 1 from auth.users where lower(email) = e) then raise exception 'this email already has a login'; end if;
  v := public.random_code(10);
  insert into public.admin_emails (email, claimed, invite_code, invite_expires)
  values (e, false, v, now() + interval '7 days')
  on conflict (email) do update set claimed = false, invite_code = excluded.invite_code,
                                    invite_expires = excluded.invite_expires;
  return v;
end $$;

-- One-time trustee invite (valid 48 hours), not tied to an email: the person who receives it links their own.
-- Created from the portal's Trustees page, or by the project owner in the SQL editor:
--   select public.issue_trustee_invite('For Imran');
create or replace function public.issue_trustee_invite(p_label text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v text;
  l text := left(trim(coalesce(p_label, '')), 100);
  v_editor boolean := coalesce(current_setting('request.jwt.claims', true), '') = '';
begin
  if not (v_editor or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and can_invite)) then
    raise exception 'only the portal owner can make trustee codes';
  end if;
  if l = '' then raise exception 'say who the invite is for'; end if;
  loop
    v := public.random_code(10);
    exit when not exists (select 1 from public.trustee_invites where code = v)
          and not exists (select 1 from public.admin_emails where invite_code = v);
  end loop;
  insert into public.trustee_invites (code, label, created_by, expires_at, can_invite)
    values (v, l, auth.uid(), now() + interval '48 hours', v_editor);
  return v;
end $$;

-- Lets the "I have a trustee code" screen say whether a code works before asking for an email and password.
-- Answers only yes/no; codes are 10 characters from 32, far too many to guess.
create or replace function public.trustee_code_ok(p_code text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.trustee_invites
                 where code = upper(replace(trim(coalesce(p_code, '')), '-', '')) and used_at is null and expires_at > now());
$$;

-- =====================================================================================================
-- Public application submission. The website calls this; the public can never read applications back.
-- =====================================================================================================

drop function if exists public.submit_application(jsonb, jsonb);
create or replace function public.submit_application(p_answers jsonb, p_files jsonb default '[]'::jsonb,
                                                     p_notify_token text default null) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_name text := left(trim(coalesce(p_answers ->> 'fullName', '')), 200);
  v_ref text;
  v_folder text;
  v_files jsonb := '[]'::jsonb;
  f jsonb;
begin
  if jsonb_typeof(p_answers) <> 'object' or pg_column_size(p_answers) > 200000 then raise exception 'invalid answers'; end if;
  if v_name = '' then raise exception 'missing name'; end if;
  if coalesce(p_answers ->> 'email', '') = '' and coalesce(p_answers ->> 'phone', '') = '' then
    raise exception 'missing contact';
  end if;
  if coalesce(p_answers ->> 'signatureName', '') = '' then raise exception 'missing signature'; end if;
  if p_notify_token is not null and p_notify_token !~ '^[A-Za-z0-9_-]{32,128}$' then raise exception 'invalid token'; end if;

  -- Flood guard: a small trust gets a handful of applications a week. Past these limits, ask people to try later.
  perform pg_advisory_xact_lock(hashtext('jvj_submit_application'));
  if (select count(*) from public.applications where created_at > now() - interval '1 hour') >= 15
     or (select count(*) from public.applications where created_at > now() - interval '1 day') >= 60 then
    raise exception 'JVJ_BUSY';
  end if;

  -- Files: every one must be an object actually uploaded into ONE fresh folder that no other application uses.
  if jsonb_typeof(p_files) <> 'array' or jsonb_array_length(p_files) > 30 then raise exception 'invalid files'; end if;
  for f in select * from jsonb_array_elements(p_files) loop
    if jsonb_typeof(f) <> 'object' or coalesce(f ->> 'path', '') !~ '^incoming/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$' then
      raise exception 'invalid file path';
    end if;
    if v_folder is null then v_folder := split_part(f ->> 'path', '/', 2);
    elsif split_part(f ->> 'path', '/', 2) <> v_folder then raise exception 'invalid file path';
    end if;
    if not exists (select 1 from storage.objects where bucket_id = 'applications' and name = f ->> 'path') then
      raise exception 'invalid file path';
    end if;
    -- keep only the known fields, each bounded, so nothing else can be smuggled into the row
    v_files := v_files || jsonb_build_array(jsonb_build_object(
      'field', left(coalesce(f ->> 'field', ''), 60), 'label', left(coalesce(f ->> 'label', ''), 120),
      'name', left(coalesce(f ->> 'name', ''), 120), 'path', f ->> 'path', 'mime', left(coalesce(f ->> 'mime', ''), 60),
      'size', case when coalesce(f ->> 'size', '') ~ '^\d{1,9}$' then (f ->> 'size')::bigint end));
  end loop;
  if v_folder is not null and exists (
       select 1 from public.applications a, jsonb_array_elements(a.files) g
       where split_part(g ->> 'path', '/', 2) = v_folder) then
    raise exception 'invalid file path';
  end if;

  loop
    v_ref := 'JVJ-' || to_char(now(), 'YYYY') || '-' || public.random_code(5);
    exit when not exists (select 1 from public.applications where reference = v_ref);
  end loop;

  insert into public.applications (reference, full_name, email, phone, answers, files, notify_token_hash)
  values (v_ref, v_name, nullif(left(p_answers ->> 'email', 200), ''), nullif(left(p_answers ->> 'phone', 50), ''),
          p_answers, v_files,
          case when p_notify_token is not null then encode(sha256(convert_to(p_notify_token, 'UTF8')), 'hex') end);
  return v_ref;
end $$;

-- What the email notifier is given about an application. Internal: only the functions below use it.
create or replace function public.application_mail(a public.applications) returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_build_object('reference', a.reference, 'created_at', a.created_at, 'full_name', a.full_name,
                            'email', a.email, 'phone', a.phone, 'answers', a.answers,
                            'file_count', jsonb_array_length(a.files));
$$;

-- The trustees' email notifier (Apps Script) calls this with the reference and the applicant's token. It returns the
-- application exactly once, within an hour of submission. Forged or repeated calls get nothing, so nobody can use
-- the notifier to send mail or to read an application.
create or replace function public.claim_notification(p_reference text, p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a public.applications%rowtype;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{32,128}$' then return null; end if;
  update public.applications set notified_at = now()
   where reference = p_reference
     and notify_token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
     and notified_at is null
     and created_at > now() - interval '1 hour'
  returning * into a;
  if not found then return null; end if;
  return public.application_mail(a);
end $$;

-- Applicants may upload only into incoming/<fresh random folder>/<file>, at most 30 files per folder, never into
-- a folder an application already uses, and only so many files per hour and per day across the whole site.
create or replace function public.application_upload_ok(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare parts text[] := string_to_array(coalesce(p_name, ''), '/');
begin
  if coalesce(array_length(parts, 1), 0) <> 3 or parts[1] <> 'incoming' or parts[3] = ''
     or parts[2] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  if (select count(*) from storage.objects where bucket_id = 'applications' and name like 'incoming/' || parts[2] || '/%') >= 30
     or (select count(*) from storage.objects where bucket_id = 'applications' and created_at > now() - interval '1 hour') >= 150
     or (select count(*) from storage.objects where bucket_id = 'applications' and created_at > now() - interval '1 day') >= 400
     or exists (select 1 from public.applications a, jsonb_array_elements(a.files) g
                where split_part(g ->> 'path', '/', 2) = parts[2]) then
    return false;
  end if;
  return true;
end $$;

-- Trustees: applicant uploads that never became an application (abandoned or junk), older than a day.
create or replace function public.stale_application_uploads() returns setof text
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  return query
    select o.name from storage.objects o
    where o.bucket_id = 'applications' and o.created_at < now() - interval '1 day'
      and not exists (select 1 from public.applications a, jsonb_array_elements(a.files) g where g ->> 'path' = o.name)
      and not exists (select 1 from public.documents d where d.bucket = 'applications' and d.path = o.name)
    order by o.name
    limit 1000;
end $$;

-- The mailer's key. Run `select public.set_mailer_key();` in the SQL editor and paste the result into the Apps Script
-- settings (MAILER_KEY). Running it again replaces the key, and the old one stops working.
create or replace function public.set_mailer_key() returns text
language plpgsql security definer set search_path = public as $$
declare
  v text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if coalesce(current_setting('request.jwt.claims', true), '') <> '' then raise exception 'not allowed'; end if;
  insert into public.mailer_key (id, key_hash) values (1, encode(sha256(convert_to(v, 'UTF8')), 'hex'))
    on conflict (id) do update set key_hash = excluded.key_hash, created_at = now();
  return v;
end $$;

create or replace function public.mailer_key_ok(p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(p_key, '') ~ '^[0-9a-f]{64}$' and exists (
    select 1 from public.mailer_key where key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex'));
$$;

-- Safety net for new applications. Normally the applicant's browser tells the notifier straight away (see
-- claim_notification). If that never arrives (weak signal, closed tab, notifier down), the mailer picks the
-- application up here on its hourly run, so no application can go unannounced. Each is handed over once; ones a trustee
-- has already opened and moved on from "New" are skipped. Without the right key it gets nothing.
create or replace function public.mailer_applications(p_key text, p_max int default 10) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.mailer_key_ok(p_key) then return null; end if;
  with pick as (
    select id from public.applications
    where notified_at is null and status = 'new' and created_at < now() - interval '10 minutes'
    order by created_at
    limit greatest(0, least(coalesce(p_max, 10), 50))
    for update skip locked
  ), mark as (
    update public.applications a set notified_at = now() from pick where a.id = pick.id returning a.*
  )
  select coalesce(jsonb_agg(public.application_mail(m::public.applications) order by m.created_at), '[]'::jsonb) into v from mark m;
  return v;
end $$;

-- The mailer hands an application back when the trustees' email could not be sent, so the next run tries again and the
-- portal shows it as not emailed yet.
create or replace function public.mailer_release_application(p_key text, p_reference text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.mailer_key_ok(p_key) then return false; end if;
  update public.applications set notified_at = null
   where reference = p_reference and notified_at > now() - interval '1 day';
  return found;
end $$;

-- The mailer calls this every hour with its key, and is handed each of these once:
--   reminders: payments due within a week, due today or tomorrow, or 3 to 30 days overdue,
--              for active students on an ongoing course who have an email address;
--   new_trustees: trustees who joined since the last call, and trustee_emails: the other trustees to tell.
-- Without the right key it gets nothing.
create or replace function public.mailer_digest(p_key text, p_max int default 40) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  today date := (now() at time zone 'Asia/Colombo')::date;
  v_rem jsonb;
  v_new jsonb;
  v_ids uuid[];
  v_to jsonb;
begin
  if not public.mailer_key_ok(p_key) then return null; end if;

  with due as (
    select i.id, i.label, i.due_date, i.amount_lkr, i.funded_by, s.code, s.email,
           coalesce(nullif(trim(s.preferred_name), ''), s.full_name) as name, c.title as course, c.institution,
           case when i.due_date between today and today + 1 then 'day'
                when i.due_date between today + 2 and today + 7 then 'week'
                when i.due_date between today - 30 and today - 3 then 'overdue' end as kind
    from public.instalments i
    join public.students s on s.id = i.student_id
    join public.courses c on c.id = i.course_id
    where i.status = 'due' and i.due_date between today - 30 and today + 7
      and s.status = 'active' and c.status = 'ongoing'
      and coalesce(s.email, '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  ), pick as (
    select * from due d
    where d.kind is not null
      and not exists (select 1 from public.reminders_sent r where r.instalment_id = d.id and r.kind = d.kind)
    order by d.due_date
    limit greatest(0, least(coalesce(p_max, 40), 200))
  ), mark as (
    insert into public.reminders_sent (instalment_id, kind) select id, kind from pick
    on conflict do nothing returning instalment_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('kind', p.kind, 'name', p.name, 'email', p.email, 'code', p.code,
           'label', p.label, 'due_date', p.due_date, 'amount_lkr', p.amount_lkr, 'funded_by', p.funded_by,
           'course', p.course, 'institution', p.institution) order by p.due_date), '[]'::jsonb)
    into v_rem from pick p join mark m on m.instalment_id = p.id;

  with n as (
    update public.profiles set announced = true where role = 'admin' and not announced
    returning id, full_name, email, created_at
  )
  select coalesce(jsonb_agg(jsonb_build_object('name', full_name, 'email', email, 'joined', created_at)), '[]'::jsonb),
         array_agg(id)
    into v_new, v_ids from n;

  select coalesce(jsonb_agg(distinct lower(p.email)), '[]'::jsonb) into v_to from public.profiles p
    where p.role = 'admin' and coalesce(p.email, '') <> '' and not (p.id = any (coalesce(v_ids, '{}')));

  return jsonb_build_object('reminders', v_rem, 'new_trustees', v_new, 'trustee_emails', v_to);
end $$;

-- People type amounts as they write them: "1,320,000", "Rs. 220 000/=". Anything that isn't clearly one number is null.
create or replace function public.as_amount(t text) returns numeric
language sql immutable set search_path = public as $$
  select case when v ~ '^\d{1,11}(\.\d+)?$' then round(v::numeric, 2) end
  from (select regexp_replace(regexp_replace(lower(coalesce(t, '')), '^\s*(rs\.?|lkr)|(/[=-]|lkr|rupees)?\s*$', '', 'g'),
                              '[,\s]', '', 'g') as v) x;
$$;

-- A date, or null when the text isn't a real one.
create or replace function public.as_date(t text) returns date
language plpgsql immutable set search_path = public as $$
begin
  return case when coalesce(t, '') ~ '^\d{4}-\d{2}-\d{2}$' then t::date end;
exception when others then return null;
end $$;

-- Trustee turns an application into a student file: profile, course, payment plan and documents. Answers that can't be
-- read as a number or date never block this: the amount is left at 0 and a note says what the applicant wrote.
create or replace function public.enrol_application(p_application uuid, p_trust uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  a public.applications%rowtype;
  ans jsonb;
  v_student uuid;
  v_course uuid;
  v_currency text;
  r jsonb;
  f jsonb;
  photo jsonb;
  v_category text;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  select * into a from public.applications where id = p_application for update;
  if not found then raise exception 'application not found'; end if;
  if a.student_id is not null then return a.student_id; end if;
  ans := a.answers;
  v_currency := case when ans ->> 'foreignCurrency' in ('GBP', 'USD', 'EUR', 'AUD') then ans ->> 'foreignCurrency' end;
  select value into photo from jsonb_array_elements(a.files) where value ->> 'field' = 'photo' limit 1;

  insert into public.students (full_name, date_of_birth, phone, whatsapp, email, city, school,
                               family_situation, ambition, photo_bucket, photo_path, application_id)
  values (a.full_name,
          public.as_date(ans ->> 'dateOfBirth'),
          a.phone, a.phone, a.email,
          nullif(ans ->> 'city', ''),
          nullif(ans ->> 'school', ''),
          nullif(ans ->> 'familySituation', ''),
          nullif(concat_ws(E'\n\n', nullif(ans ->> 'ambition', ''), nullif(ans ->> 'goals', '')), ''),
          case when photo is not null then 'applications' end,
          photo ->> 'path',
          a.id)
  returning id into v_student;

  insert into public.courses (student_id, trust_id, title, institution, awarding_body, start_date, duration_years,
                              payment_plan, total_fee_lkr, total_fee_foreign, foreign_currency, notes)
  values (v_student, p_trust,
          coalesce(nullif(ans ->> 'courseTitle', ''), 'Course'),
          nullif(ans ->> 'institution', ''),
          nullif(ans ->> 'awardingBody', ''),
          public.as_date(ans ->> 'startMonth' || '-01'),
          case when public.as_amount(ans ->> 'durationYears') < 100 then public.as_amount(ans ->> 'durationYears') end,
          nullif(ans ->> 'paymentFrequency', ''),
          coalesce(public.as_amount(ans ->> 'totalFeeLkr'), 0),
          coalesce(public.as_amount(ans ->> 'totalFeeForeign'), 0),
          v_currency,
          nullif(concat_ws(' · ',
            case when ans ->> 'institutionUndecided' = 'true' then 'They hadn’t chosen where to study when they applied.' end,
            case when coalesce(trim(ans ->> 'totalFeeLkr'), '') <> '' and public.as_amount(ans ->> 'totalFeeLkr') is null
                 then 'Please check the fee: they wrote “' || left(ans ->> 'totalFeeLkr', 80) || '”.' end), ''))
  returning id into v_course;

  for r in select * from jsonb_array_elements(coalesce(ans -> 'plan', '[]'::jsonb)) loop
    insert into public.instalments (course_id, student_id, label, due_date, amount_lkr, amount_foreign, foreign_currency,
                                    funded_by, notes)
    values (v_course, v_student,
            coalesce(nullif(r ->> 'label', ''), 'Instalment'),
            public.as_date(r ->> 'when' || '-01'),
            coalesce(public.as_amount(r ->> 'amountLkr'), 0),
            coalesce(public.as_amount(r ->> 'amountForeign'), 0),
            case when coalesce(public.as_amount(r ->> 'amountForeign'), 0) > 0 then coalesce(v_currency, 'GBP') end,
            case when r ->> 'payer' = 'self' then 'self' else 'trust' end,
            case when coalesce(trim(r ->> 'amountLkr'), '') <> '' and public.as_amount(r ->> 'amountLkr') is null
                 then 'Please check the amount: they wrote “' || left(r ->> 'amountLkr', 80) || '”.' end);
  end loop;

  for f in select * from jsonb_array_elements(a.files) loop
    v_category := case
      when f ->> 'field' = 'photo' then 'photo'
      when f ->> 'field' = 'idFile' then 'identity'
      when f ->> 'field' like 'edu:%' then 'certificate'
      when f ->> 'field' = 'feeSchedule' then 'fee_schedule'
      when f ->> 'field' = 'incomeProof' then 'income'
      else 'application' end;
    insert into public.documents (student_id, bucket, path, category, title, mime, size_bytes, uploaded_by, uploaded_by_role)
    values (v_student, 'applications', f ->> 'path', v_category,
            coalesce(nullif(f ->> 'label', ''), f ->> 'name', 'Document'),
            f ->> 'mime', nullif(f ->> 'size', '')::bigint, null, 'applicant');
  end loop;

  update public.applications set student_id = v_student, status = 'accepted' where id = a.id;
  return v_student;
end $$;

-- When a trustee deletes a document that came from the application, forget it there too, so re-enrolling can
-- never bring it back; and a deleted photo stops being the student's photo.
create or replace function public.forget_deleted_document() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.bucket = 'applications' then
    update public.applications
       set files = coalesce((select jsonb_agg(v) from jsonb_array_elements(files) v where v ->> 'path' <> old.path), '[]'::jsonb)
     where files @> jsonb_build_array(jsonb_build_object('path', old.path));
  end if;
  update public.students set photo_bucket = null, photo_path = null
   where id = old.student_id and photo_bucket = old.bucket and photo_path = old.path;
  return old;
end $$;

drop trigger if exists documents_forget on public.documents;
create trigger documents_forget after delete on public.documents
  for each row execute function public.forget_deleted_document();

-- ---------- one currency (Nov 2026) -------------------------------------------------------------------
-- The portal now works in rupees only. This folds the old foreign-currency amounts into rupees, once:
--   • payments that already have their own exchange rate use that rate;
--   • everything else uses the rate the trustee enters per currency, e.g. {"GBP": 390, "EUR": 330}.
-- Each converted row gets a note saying what it was, so nothing is lost. Returns how many rows changed.
create or replace function public.convert_to_rupees(p_rates jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
  c integer;
  cur text;
  rate numeric;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  if p_rates is null or jsonb_typeof(p_rates) <> 'object' then raise exception 'rates must be an object'; end if;

  update public.payments
     set amount_lkr = amount_lkr + round(amount_foreign * fx_rate, 2),
         notes = concat_ws(' · ', nullif(notes, ''),
                           format('Was %s %s at %s', amount_foreign, foreign_currency, fx_rate)),
         amount_foreign = 0, foreign_currency = null, fx_rate = null
   where amount_foreign > 0 and fx_rate is not null;
  get diagnostics c = row_count; n := n + c;

  for cur, rate in select key, (value #>> '{}')::numeric from jsonb_each(p_rates) loop
    if cur not in ('GBP', 'USD', 'EUR', 'AUD') then raise exception 'unknown currency %', cur; end if;
    if rate is null or rate <= 0 or rate > 100000 then raise exception 'rate for % must be a positive number', cur; end if;

    update public.courses
       set total_fee_lkr = total_fee_lkr + round(total_fee_foreign * rate, 2),
           notes = concat_ws(' · ', nullif(notes, ''), format('Fee was also %s %s, converted at %s', total_fee_foreign, cur, rate)),
           total_fee_foreign = 0, foreign_currency = null
     where total_fee_foreign > 0 and coalesce(foreign_currency, 'GBP') = cur;
    get diagnostics c = row_count; n := n + c;

    update public.instalments
       set amount_lkr = amount_lkr + round(amount_foreign * rate, 2),
           notes = concat_ws(' · ', nullif(notes, ''), format('Was also %s %s, converted at %s', amount_foreign, cur, rate)),
           amount_foreign = 0, foreign_currency = null
     where amount_foreign > 0 and coalesce(foreign_currency, 'GBP') = cur;
    get diagnostics c = row_count; n := n + c;

    update public.payments
       set amount_lkr = amount_lkr + round(amount_foreign * rate, 2),
           notes = concat_ws(' · ', nullif(notes, ''), format('Was %s %s, converted at %s', amount_foreign, cur, rate)),
           amount_foreign = 0, foreign_currency = null
     where amount_foreign > 0 and fx_rate is null and foreign_currency = cur;
    get diagnostics c = row_count; n := n + c;
  end loop;
  return n;
end $$;

-- =====================================================================================================
-- Row-level security: the rules above, enforced on every table.
-- =====================================================================================================

alter table public.trusts enable row level security;
alter table public.admin_emails enable row level security;
alter table public.trustee_invites enable row level security;
alter table public.applications enable row level security;
alter table public.students enable row level security;
alter table public.profiles enable row level security;
alter table public.courses enable row level security;
alter table public.instalments enable row level security;
alter table public.payments enable row level security;
alter table public.documents enable row level security;
alter table public.notes enable row level security;
alter table public.mailer_key enable row level security;   -- no policies: only the functions above read it
alter table public.reminders_sent enable row level security;

do $$
declare t text;
begin
  -- clear our own policies so this file can be re-run after edits
  for t in select unnest(array['trusts','applications','students','profiles','courses','instalments','payments','documents','notes']) loop
    execute format('drop policy if exists "admin all" on public.%I', t);
    execute format('drop policy if exists "student reads own" on public.%I', t);
  end loop;
end $$;
drop policy if exists "signed-in read" on public.trusts;
drop policy if exists "read own profile" on public.profiles;
drop policy if exists "student uploads own" on public.documents;
drop policy if exists "admin reads" on public.trustee_invites;
drop policy if exists "admin cancels unused" on public.trustee_invites;
drop policy if exists "admin reads" on public.reminders_sent;

-- "(select …)" around each check makes Postgres work it out once per query rather than once per row.
-- trustees: everything
create policy "admin all" on public.trusts       for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "admin all" on public.applications for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "admin all" on public.students     for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "admin all" on public.profiles     for select to authenticated using ((select public.is_admin()));
create policy "admin all" on public.courses      for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "admin all" on public.instalments  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "admin all" on public.payments     for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "admin all" on public.documents    for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "admin all" on public.notes        for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
-- trustee invites: trustees see them and may cancel unused ones; codes are only made by issue_trustee_invite
create policy "admin reads" on public.trustee_invites for select to authenticated using ((select public.is_admin()));
create policy "admin cancels unused" on public.trustee_invites for delete to authenticated using ((select public.is_admin()) and used_at is null);
create policy "admin reads" on public.reminders_sent for select to authenticated using ((select public.is_admin()));

-- everyone signed in: trust names and their own login record
create policy "signed-in read" on public.trusts for select to authenticated using (true);
create policy "read own profile" on public.profiles for select to authenticated using (id = (select auth.uid()));

-- students: read-only access to their own file
create policy "student reads own" on public.students    for select to authenticated using (id = (select public.my_student_id()));
create policy "student reads own" on public.courses     for select to authenticated using (student_id = (select public.my_student_id()));
create policy "student reads own" on public.instalments for select to authenticated using (student_id = (select public.my_student_id()));
create policy "student reads own" on public.payments    for select to authenticated using (student_id = (select public.my_student_id()));
create policy "student reads own" on public.documents   for select to authenticated using (student_id = (select public.my_student_id()));

-- students: may add invoices, results, receipts and certificates to their own file
create policy "student uploads own" on public.documents for insert to authenticated with check (
  student_id = (select public.my_student_id())
  and uploaded_by = (select auth.uid())
  and uploaded_by_role = 'student'
  and bucket = 'files'
  and path like 'students/' || (select public.my_student_id())::text || '/%'
  and category in ('invoice', 'cheque', 'results', 'receipt', 'certificate', 'other')
);

-- Newer Supabase projects give the website no access to tables until it is granted. Row-level security above still
-- decides which rows anyone sees.
grant select on public.trusts to anon;
grant select, insert, update, delete on public.trusts, public.applications, public.students, public.profiles, public.courses,
  public.instalments, public.payments, public.documents, public.notes, public.trustee_invites, public.reminders_sent to authenticated;
grant usage on sequence public.student_code_seq to authenticated;

-- Who may call which function. Everything not listed is closed to the public.
revoke execute on function public.enrol_application(uuid, uuid) from public, anon;
revoke execute on function public.issue_access_code(uuid) from public, anon;
revoke execute on function public.issue_trustee_code(text) from public, anon;
revoke execute on function public.stale_application_uploads() from public, anon;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.instalment_student() from public, anon, authenticated;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;
revoke execute on function public.forget_deleted_document() from public, anon, authenticated;
revoke execute on function public.check_document_link() from public, anon, authenticated;
revoke execute on function public.convert_to_rupees(jsonb) from public, anon;
revoke execute on function public.random_code(int) from anon, authenticated, public;
revoke execute on function public.issue_trustee_invite(text) from public, anon;
grant execute on function public.issue_trustee_invite(text) to authenticated;
grant execute on function public.trustee_code_ok(text) to anon, authenticated;
revoke execute on function public.set_mailer_key() from public, anon, authenticated;
revoke execute on function public.mailer_key_ok(text) from public, anon, authenticated;
revoke execute on function public.application_mail(public.applications) from public, anon, authenticated;
revoke execute on function public.as_amount(text) from public, anon, authenticated;
revoke execute on function public.as_date(text) from public, anon, authenticated;
grant execute on function public.mailer_digest(text, int) to anon, authenticated;
grant execute on function public.mailer_applications(text, int) to anon, authenticated;
grant execute on function public.mailer_release_application(text, text) to anon, authenticated;
grant execute on function public.submit_application(jsonb, jsonb, text) to anon, authenticated;
grant execute on function public.claim_notification(text, text) to anon, authenticated;
grant execute on function public.application_upload_ok(text) to anon, authenticated;
grant execute on function public.enrol_application(uuid, uuid) to authenticated;
grant execute on function public.issue_access_code(uuid) to authenticated;
grant execute on function public.issue_trustee_code(text) to authenticated;
grant execute on function public.stale_application_uploads() to authenticated;
grant execute on function public.convert_to_rupees(jsonb) to authenticated;

-- =====================================================================================================
-- File storage: two private buckets.
--   applications/incoming/<random>/<file>   uploaded by applicants; only trustees can open them.
--   files/students/<student id>/<file>      the student's file; trustees and that student can open them.
-- =====================================================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('applications', 'applications', false, 10485760,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf']),
       ('files', 'files', false, 15728640,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
                               allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "jvj applicants upload" on storage.objects;
drop policy if exists "jvj admins read" on storage.objects;
drop policy if exists "jvj admins manage files" on storage.objects;
drop policy if exists "jvj students read own" on storage.objects;
drop policy if exists "jvj students upload own" on storage.objects;
drop policy if exists "jvj students read own application files" on storage.objects;
drop policy if exists "jvj admins delete application files" on storage.objects;

create policy "jvj applicants upload" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'applications' and public.application_upload_ok(name));

create policy "jvj admins delete application files" on storage.objects for delete to authenticated
  using (bucket_id = 'applications' and (select public.is_admin()));

create policy "jvj admins read" on storage.objects for select to authenticated
  using (bucket_id in ('applications', 'files') and (select public.is_admin()));

create policy "jvj admins manage files" on storage.objects for all to authenticated
  using (bucket_id = 'files' and (select public.is_admin()))
  with check (bucket_id = 'files' and (select public.is_admin()));

create policy "jvj students read own" on storage.objects for select to authenticated
  using (bucket_id = 'files'
         and (storage.foldername(name))[1] = 'students'
         and (storage.foldername(name))[2] = (select public.my_student_id())::text);

create policy "jvj students upload own" on storage.objects for insert to authenticated
  with check (bucket_id = 'files'
              and (storage.foldername(name))[1] = 'students'
              and (storage.foldername(name))[2] = (select public.my_student_id())::text);

-- A student can also open the files from their original application once it is part of their file.
create policy "jvj students read own application files" on storage.objects for select to authenticated
  using (bucket_id = 'applications'
         and exists (select 1 from public.documents d
                     where d.bucket = 'applications' and d.path = storage.objects.name
                       and d.student_id = (select public.my_student_id())));
