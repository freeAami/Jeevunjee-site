import type { SupabaseClient } from '@supabase/supabase-js';
import { finalName, safeFileName, shrinkImage, shrinkPhoto } from '../lib/files';
import { getSupabase } from '../lib/supabase';
import { authReturnUrl, isAuthCallbackHash } from '../lib/authLink';
import type {
  Application, Course, DocCategory, DocLink, DocumentRec, Instalment, Note, Overview, Payment, Profile, Student, StudentBundle,
  Trust, TrusteesPage,
} from './types';

export type Session = { userId: string; email: string };

type New<T> = Partial<T> & { id?: string };

/** What the button in one of our emails is for. */
export type EmailLinkType = 'email' | 'recovery';

export interface PortalApi {
  mode: 'live' | 'demo';
  getSession(): Promise<Session | null>;
  onAuthChange(cb: (event: string) => void): () => void;
  signIn(email: string, password: string): Promise<void>;
  /** 'check-email' when the email must be confirmed before the first sign-in; 'exists' when it already has a login. */
  signUp(email: string, password: string, accessCode: string, fullName?: string): Promise<'signed-in' | 'check-email' | 'exists'>;
  /** Sends the confirmation link again to a login that hasn't been confirmed yet. */
  resendConfirmation(email: string): Promise<void>;
  /** Uses the one-time token from an email button: confirms the email, or signs in to choose a new password. */
  useEmailLink(tokenHash: string, type: EmailLinkType): Promise<void>;
  /** Whether a trustee invite code is valid and unused, before asking for an email and password. */
  checkTrusteeCode(code: string): Promise<boolean>;
  signOut(): Promise<void>;
  sendPasswordReset(email: string): Promise<void>;
  updatePassword(password: string): Promise<void>;
  getProfile(): Promise<Profile | null>;

  loadOverview(): Promise<Overview>;
  loadStudent(id: string): Promise<StudentBundle>;
  saveStudent(s: New<Student>): Promise<Student>;
  setStudentPhoto(studentId: string, file: File): Promise<void>;
  saveCourse(c: New<Course>): Promise<Course>;
  deleteCourse(id: string): Promise<void>;
  saveInstalment(i: New<Instalment>): Promise<Instalment>;
  deleteInstalment(id: string): Promise<void>;
  savePayment(p: New<Payment>, settleInstalment: boolean): Promise<void>;
  deletePayment(id: string): Promise<void>;
  uploadDocument(studentId: string, file: File, category: DocCategory, title: string, asRole: 'admin' | 'student', link?: DocLink): Promise<void>;
  /** One-off: fold old foreign-currency amounts into rupees. Rates are rupees per 1 unit. Returns rows changed. */
  convertToRupees(rates: Record<string, number>): Promise<number>;
  deleteDocument(doc: DocumentRec): Promise<void>;
  fileUrl(bucket: string, path: string): Promise<string>;
  /** Invoice, cheque and receipt photos from every student, newest first. */
  loadPaymentProof(): Promise<DocumentRec[]>;
  addNote(studentId: string, body: string, authorName: string): Promise<void>;
  deleteNote(id: string): Promise<void>;
  issueAccessCode(studentId: string): Promise<string>;
  loadTrustees(): Promise<TrusteesPage>;
  /** One-time code (48 hours, portal owner only) that lets whoever holds it link their own email as a trustee. */
  createTrusteeInvite(label: string): Promise<string>;
  cancelTrusteeInvite(id: string): Promise<void>;
  loadApplications(): Promise<Application[]>;
  updateApplication(id: string, patch: Partial<Pick<Application, 'status' | 'review_notes'>>): Promise<void>;
  enrolApplication(id: string, trustId: string): Promise<string>;
  /** Deletes an application that was not enrolled, with every file it uploaded. */
  deleteApplication(app: Application): Promise<void>;
  /** Applicant uploads that never became an application (older than a day). */
  countUnusedUploads(): Promise<number>;
  removeUnusedUploads(): Promise<number>;
}

const LINK_SPENT = 'It has already been used or has expired. Each link works once. If you were confirming your email, it’s probably done: just sign in.';

/** The plain-English message for an email link that came back with an error (e.g. already used or expired). */
export function authLinkError(hash = location.hash): string {
  if (!isAuthCallbackHash(hash)) return '';
  const p = new URLSearchParams(hash.replace(/^#(\/portal)?[&?]?/, ''));
  const code = p.get('error_code') ?? '';
  const desc = p.get('error_description') ?? '';
  if (!code && !desc) return '';
  if (code === 'otp_expired' || /expired|invalid/i.test(desc))
    return LINK_SPENT;
  return friendlyError(new Error(desc || code));
}

/** Once Supabase has read an email link's tokens, tidy them out of the address bar. */
export function clearAuthHash() {
  if (isAuthCallbackHash()) history.replaceState(history.state, '', `${location.pathname}${location.search}#/portal`);
}

/** Turn database errors into sentences a trustee or student can act on. */
export function friendlyError(e: unknown): string {
  const msg = (e as { message?: string })?.message ?? String(e);
  if (/Database error saving new user|JVJ_SIGNUP_NOT_ALLOWED/i.test(msg))
    return 'That code doesn’t work with this email. It may have expired or already been used, or it was made for a different email address. Ask for a new code.';
  if (/(link|token).*(expired|invalid)|otp_expired/i.test(msg)) return LINK_SPENT;
  if (/Invalid login credentials/i.test(msg)) return 'That email and password don’t match. Check them and try again.';
  if (/already registered|already been registered/i.test(msg)) return 'An account with this email already exists — sign in instead.';
  if (/Password should be at least/i.test(msg)) return 'Please choose a password of at least 8 characters.';
  if (/Email not confirmed/i.test(msg)) return 'Your login is made but your email isn’t confirmed yet. Open the confirmation link we emailed you (check spam too), then sign in.';
  if (/email rate limit/i.test(msg)) return 'We’ve sent as many emails as we can for now. Please try again in an hour.';
  if (/Error sending .*(email|mail)|not authorized.*email|email address .*not authorized/i.test(msg))
    return 'We couldn’t send the email. Please tell a trustee, so they can check the site’s email settings.';
  if (/rate limit|For security purposes|only request this after/i.test(msg)) return 'Too many attempts — please wait a minute and try again.';
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return 'Couldn’t reach the server. Check your internet connection and try again.';
  if (/JVJ_LINK_MISMATCH/i.test(msg)) return 'That document can only be attached to this student’s own payments.';
  if (/row-level security|permission denied|not allowed/i.test(msg)) return 'You don’t have permission to do that.';
  return msg;
}

function check<T>(res: { data: T; error: unknown }): T {
  if (res.error) throw new Error((res.error as { message?: string }).message ?? 'Something went wrong');
  return res.data;
}

/** For calls whose result we don't need: just surface the error. */
function ensure(res: { error: unknown }) {
  if (res.error) throw new Error((res.error as { message?: string }).message ?? 'Something went wrong');
}

const num = <T extends Record<string, unknown>>(row: T, keys: (keyof T)[]): T => {
  const out = { ...row };
  for (const k of keys) if (out[k] != null) (out as Record<keyof T, unknown>)[k] = Number(out[k]);
  return out;
};
const courseNums: (keyof Course)[] = ['total_fee_lkr', 'total_fee_foreign', 'duration_years'];
const instNums: (keyof Instalment)[] = ['amount_lkr', 'amount_foreign'];
const payNums: (keyof Payment)[] = ['amount_lkr', 'amount_foreign', 'fx_rate', 'total_lkr'];

/** Drop read-only columns and turn empty strings into nulls before writing. */
function clean<T extends Record<string, unknown>>(row: T, readOnly: string[] = []) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (['created_at', 'updated_at', 'total_lkr', 'code', ...readOnly].includes(k)) continue;
    out[k] = v === '' ? null : v;
  }
  if (!out.id) delete out.id;
  return out;
}

export function createLiveApi(): PortalApi {
  const sb = () => getSupabase();
  const withSb = async <T>(fn: (c: SupabaseClient) => Promise<T>) => fn(await sb());

  const uploadTo = async (c: SupabaseClient, studentId: string, file: File, photo = false) => {
    const blob = photo ? await shrinkPhoto(file) : await shrinkImage(file);
    const name = finalName(file, blob);
    const path = `students/${studentId}/${crypto.randomUUID()}-${safeFileName(name)}`;
    check(await c.storage.from('files').upload(path, blob, { contentType: blob.type || file.type, upsert: false }));
    return { path, name, mime: blob.type || file.type, size: blob.size };
  };

  return {
    mode: 'live',

    getSession: () =>
      withSb(async (c) => {
        const { data } = await c.auth.getSession();
        const u = data.session?.user;
        return u ? { userId: u.id, email: u.email ?? '' } : null;
      }),

    onAuthChange(cb) {
      let unsub = () => {};
      sb().then((c) => {
        const { data } = c.auth.onAuthStateChange((event) => cb(event));
        unsub = () => data.subscription.unsubscribe();
      });
      return () => unsub();
    },

    signIn: (email, password) =>
      withSb(async (c) => {
        ensure(await c.auth.signInWithPassword({ email: email.trim(), password }));
      }),

    signUp: (email, password, accessCode, fullName) =>
      withSb(async (c) => {
        const res = await c.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: authReturnUrl(), data: { access_code: accessCode.trim(), ...(fullName?.trim() ? { full_name: fullName.trim() } : {}) } },
        });
        ensure(res);
        if (res.data.session) return 'signed-in';
        // For an email that already has a login, Supabase reports success but creates nothing and sends nothing. The
        // only sign is an empty identities list. Without this check people wait for an email that never comes.
        if (res.data.user?.identities?.length === 0) return 'exists';
        return 'check-email';
      }),

    resendConfirmation: (email) =>
      withSb(async (c) => {
        ensure(await c.auth.resend({ type: 'signup', email: email.trim(), options: { emailRedirectTo: authReturnUrl() } }));
      }),

    useEmailLink: (tokenHash, type) =>
      withSb(async (c) => ensure(await c.auth.verifyOtp({ token_hash: tokenHash, type }))),

    checkTrusteeCode: (code) =>
      withSb(async (c) => check(await c.rpc('trustee_code_ok', { p_code: code })) as boolean),

    signOut: () => withSb(async (c) => void (await c.auth.signOut())),

    sendPasswordReset: (email) =>
      withSb(async (c) => {
        const redirectTo = authReturnUrl();
        ensure(await c.auth.resetPasswordForEmail(email.trim(), { redirectTo }));
      }),

    updatePassword: (password) => withSb(async (c) => ensure(await c.auth.updateUser({ password }))),

    getProfile: () =>
      withSb(async (c) => {
        const { data: u } = await c.auth.getUser();
        if (!u.user) return null;
        return check(await c.from('profiles').select('*').eq('id', u.user.id).maybeSingle()) as Profile | null;
      }),

    loadOverview: () =>
      withSb(async (c) => {
        const [trusts, students, courses, instalments, payments, applications] = await Promise.all([
          c.from('trusts').select('id, name').order('name'),
          c.from('students').select('*').order('full_name'),
          c.from('courses').select('*'),
          c.from('instalments').select('*').order('due_date', { nullsFirst: false }),
          c.from('payments').select('*').order('paid_on', { ascending: false }),
          c.from('applications').select('*').order('created_at', { ascending: false }).limit(500),
        ]);
        return {
          trusts: check(trusts) as Trust[],
          students: check(students) as Student[],
          courses: (check(courses) as Course[]).map((r) => num(r, courseNums)),
          instalments: (check(instalments) as Instalment[]).map((r) => num(r, instNums)),
          payments: (check(payments) as Payment[]).map((r) => num(r, payNums)),
          applications: check(applications) as Application[],
        };
      }),

    loadStudent: (id) =>
      withSb(async (c) => {
        const [student, courses, instalments, payments, documents, notes, logins, trusts] = await Promise.all([
          c.from('students').select('*').eq('id', id).single(),
          c.from('courses').select('*').eq('student_id', id).order('start_date', { nullsFirst: false }),
          c.from('instalments').select('*').eq('student_id', id).order('due_date', { nullsFirst: false }),
          c.from('payments').select('*').eq('student_id', id).order('paid_on', { ascending: false }),
          c.from('documents').select('*').eq('student_id', id).order('created_at', { ascending: false }),
          c.from('notes').select('*').eq('student_id', id).order('created_at', { ascending: false }),
          c.from('profiles').select('*').eq('student_id', id),
          c.from('trusts').select('id, name').order('name'),
        ]);
        return {
          student: check(student) as Student,
          courses: (check(courses) as Course[]).map((r) => num(r, courseNums)),
          instalments: (check(instalments) as Instalment[]).map((r) => num(r, instNums)),
          payments: (check(payments) as Payment[]).map((r) => num(r, payNums)),
          documents: check(documents) as DocumentRec[],
          // Students can't read notes or other logins; those queries simply return nothing for them.
          notes: (notes.data ?? []) as Note[],
          logins: (logins.data ?? []) as Profile[],
          trusts: check(trusts) as Trust[],
        };
      }),

    saveStudent: (s) =>
      withSb(async (c) => {
        const row = clean(s, ['access_code', 'access_code_expires']);
        const q = s.id ? c.from('students').update(row).eq('id', s.id) : c.from('students').insert(row);
        return check(await q.select().single()) as Student;
      }),

    setStudentPhoto: (studentId, file) =>
      withSb(async (c) => {
        const old = check(await c.from('students').select('photo_bucket, photo_path').eq('id', studentId).single()) as Pick<Student, 'photo_bucket' | 'photo_path'>;
        const up = await uploadTo(c, studentId, file, true);
        const res = await c.from('students').update({ photo_bucket: 'files', photo_path: up.path }).eq('id', studentId);
        if (res.error) {
          await c.storage.from('files').remove([up.path]);
          throw new Error(res.error.message);
        }
        // The replaced photo isn't listed anywhere, so don't leave it behind. (One from the application is a document: keep it.)
        if (old.photo_bucket === 'files' && old.photo_path) await c.storage.from('files').remove([old.photo_path]);
      }),

    saveCourse: (course) =>
      withSb(async (c) => {
        const row = clean(course);
        const q = course.id ? c.from('courses').update(row).eq('id', course.id) : c.from('courses').insert(row);
        return num(check(await q.select().single()) as Course, courseNums);
      }),

    deleteCourse: (id) => withSb(async (c) => void check(await c.from('courses').delete().eq('id', id))),

    saveInstalment: (i) =>
      withSb(async (c) => {
        const row = clean(i);
        const q = i.id ? c.from('instalments').update(row).eq('id', i.id) : c.from('instalments').insert(row);
        return num(check(await q.select().single()) as Instalment, instNums);
      }),

    deleteInstalment: (id) => withSb(async (c) => void check(await c.from('instalments').delete().eq('id', id))),

    savePayment: (p, settle) =>
      withSb(async (c) => {
        const row = clean(p);
        if (p.id) check(await c.from('payments').update(row).eq('id', p.id));
        else check(await c.from('payments').insert(row));
        if (settle && p.instalment_id) check(await c.from('instalments').update({ status: 'paid' }).eq('id', p.instalment_id));
      }),

    deletePayment: (id) => withSb(async (c) => void check(await c.from('payments').delete().eq('id', id))),

    uploadDocument: (studentId, file, category, title, asRole, link) =>
      withSb(async (c) => {
        const up = await uploadTo(c, studentId, file);
        const { data: u } = await c.auth.getUser();
        const res = await c.from('documents').insert({
          student_id: studentId, bucket: 'files', path: up.path, category, title: title.trim() || up.name,
          mime: up.mime, size_bytes: up.size, uploaded_by: u.user?.id, uploaded_by_role: asRole,
          instalment_id: link?.instalment_id ?? null, payment_id: link?.payment_id ?? null,
        });
        if (res.error) {
          await c.storage.from('files').remove([up.path]);
          throw new Error(res.error.message);
        }
      }),

    convertToRupees: (rates) =>
      withSb(async (c) => check(await c.rpc('convert_to_rupees', { p_rates: rates })) as number),

    deleteDocument: (doc) =>
      withSb(async (c) => {
        // File first: if that fails, nothing is half-deleted and the trustee can try again.
        const rm = await c.storage.from(doc.bucket).remove([doc.path]);
        if (rm.error) throw new Error(rm.error.message);
        check(await c.from('documents').delete().eq('id', doc.id));
      }),

    fileUrl: (bucket, path) =>
      withSb(async (c) => check(await c.storage.from(bucket).createSignedUrl(path, 60 * 30))!.signedUrl),

    loadPaymentProof: () =>
      withSb(async (c) => check(await c.from('documents').select('*').in('category', ['invoice', 'cheque', 'receipt'])
        .order('created_at', { ascending: false }).limit(2000)) as DocumentRec[]),

    addNote: (studentId, body, authorName) =>
      withSb(async (c) => void check(await c.from('notes').insert({ student_id: studentId, body, author_name: authorName }))),

    deleteNote: (id) => withSb(async (c) => void check(await c.from('notes').delete().eq('id', id))),

    issueAccessCode: (studentId) =>
      withSb(async (c) => check(await c.rpc('issue_access_code', { p_student: studentId })) as string),

    loadTrustees: () =>
      withSb(async (c) => {
        const [t, i] = await Promise.all([
          c.from('profiles').select('id, role, student_id, email, full_name, created_at').eq('role', 'admin').order('created_at'),
          c.from('trustee_invites').select('id, code, label, created_at, expires_at, used_at, used_email').order('created_at', { ascending: false }).limit(200),
        ]);
        return { trustees: check(t) as Profile[], invites: check(i) as TrusteesPage['invites'] };
      }),

    createTrusteeInvite: (label) =>
      withSb(async (c) => check(await c.rpc('issue_trustee_invite', { p_label: label })) as string),

    cancelTrusteeInvite: (id) =>
      withSb(async (c) => {
        const gone = check(await c.from('trustee_invites').delete().eq('id', id).is('used_at', null).select('id')) as unknown[];
        if (!gone.length) throw new Error('That code has already been used, so it can’t be cancelled.');
      }),

    loadApplications: () =>
      withSb(async (c) => check(await c.from('applications').select('*').order('created_at', { ascending: false }).limit(500)) as Application[]),

    updateApplication: (id, patch) =>
      withSb(async (c) => void check(await c.from('applications').update(patch).eq('id', id))),

    enrolApplication: (id, trustId) =>
      withSb(async (c) => check(await c.rpc('enrol_application', { p_application: id, p_trust: trustId })) as string),

    deleteApplication: (app) =>
      withSb(async (c) => {
        if (app.student_id) throw new Error('This application is part of a student file. Delete documents from the student file instead.');
        const paths = (app.files ?? []).map((f) => f.path).filter(Boolean);
        if (paths.length) {
          const rm = await c.storage.from('applications').remove(paths);
          if (rm.error) throw new Error(rm.error.message);
        }
        check(await c.from('applications').delete().eq('id', app.id));
      }),

    countUnusedUploads: () =>
      withSb(async (c) => (check(await c.rpc('stale_application_uploads')) as string[]).length),

    removeUnusedUploads: () =>
      withSb(async (c) => {
        const names = check(await c.rpc('stale_application_uploads')) as string[];
        for (let i = 0; i < names.length; i += 100) {
          const rm = await c.storage.from('applications').remove(names.slice(i, i + 100));
          if (rm.error) throw new Error(rm.error.message);
        }
        return names.length;
      }),
  };
}
