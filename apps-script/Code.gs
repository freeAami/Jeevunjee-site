/**
 * Jeevunjee Scholarship — application inbox.
 *
 * Lives inside the committee's Google Sheet (Extensions → Apps Script). When someone sends an application on the
 * website, the website saves it in the portal database and then pings this script with the application's reference
 * and a one-time secret. This script then:
 *   1. asks the database for that application (the database answers only once, only within an hour, and only with
 *      the right secret — so nobody can use this script to send emails or fake applications),
 *   2. adds one row to the "Applications" tab,
 *   3. emails every address in ADMIN_EMAILS,
 *   4. optionally sends the applicant a short confirmation.
 * Documents stay in the portal; nothing is saved to Drive. Daily email limits stop it ever using up the mail quota.
 *
 * Every hour (once setupMailer has been run) it also asks the database for
 *   - any new application whose instant ping never arrived, so none can be missed;
 *   - payment reminders: each student is emailed a week before a payment is due, the day before, and if it is overdue;
 *   - new trustees: when someone joins as a trustee, the other trustees are emailed so nobody joins unnoticed.
 *
 * Setup steps are in SETUP.md next to this file.
 */

// ---------------------------------------------------------------------------------------------------------------
// Settings — edit these.
// ---------------------------------------------------------------------------------------------------------------

/** Shown when you open the web-app address in a browser, so you can tell which version is live. */
const VERSION = '2027-01-01';

/**
 * Who is told about each new application. Best set in Project Settings → Script properties: name ADMIN_EMAILS, value
 * the addresses separated by commas. Then pasting a newer copy of this file never loses them. (Or type them here.)
 */
const ADMIN_EMAILS = ['admin-one@example.com', 'admin-two@example.com'];

/** Send the applicant a short "we received it" email with their reference number (only if they gave an email). */
const SEND_APPLICANT_CONFIRMATION = true;

/** The trustee portal. Each email links straight to the application there. */
const PORTAL_URL = 'https://jeevunjee.com/#/portal/applications';

/** The portal database (public address and public key — the same ones the website uses). */
const SUPABASE_URL = 'https://qtigkjwqqkdtikqkvlgc.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InF0aWdrandxcWtkdGlrcWt2bGdjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTEyMTg4MTYsImV4cCI6MjEwNjc5NDgxNn0.fVnhXr0qgRROb2xu8WGMYY4Ew0bA2ZVFIjuaNFI4kqE';

/** Safety limits per day. A small trust gets a handful of applications a week. */
const MAX_TRUSTEE_EMAILS_PER_DAY = 25;
const MAX_APPLICANT_EMAILS_PER_DAY = 20;
const MAX_REMINDER_EMAILS_PER_DAY = 40;
const MAX_NEW_TRUSTEE_EMAILS_PER_DAY = 10;

/** Email students before their payments are due. Needs MAILER_KEY in Project Settings → Script properties. */
const SEND_PAYMENT_REMINDERS = true;

/** Where students sign in. */
const STUDENT_PORTAL_URL = 'https://jeevunjee.com/#/portal';

const SHEET_NAME = 'Applications';

// ---------------------------------------------------------------------------------------------------------------

const COLUMNS = [
  'Received', 'Reference', 'Status', 'Name', 'Email', 'Phone / WhatsApp', 'City / district', 'Situation',
  'School / programme', 'Course / discipline', 'People in household', 'Monthly income (LKR)', 'Money is for',
  'Amount that would help (LKR)', 'Their story', 'Documents', 'Committee notes',
];
const STATUSES = ['New', 'Reading', 'Asked a question', 'Approved', 'Not this time'];

/** Run this once from the editor (select "setup" → Run). It formats the sheet and asks for permissions. */
function setup() {
  const sheet = getSheet_();
  adminEmails_(); // stops here with a clear message if nobody would be told
  SpreadsheetApp.getActive().toast('Ready. Now deploy as a web app (see SETUP.md).', 'Jeevunjee', 8);
  return sheet.getName();
}

/** The website POSTs { reference, token } here as text/plain (so browsers don't need a CORS preflight). */
function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const reference = str_(body.reference);
    const token = str_(body.token);
    if (!/^JVJ-\d{4}-[A-HJ-NP-Z2-9]{5}$/.test(reference) || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
      return json_({ ok: false });
    }

    // The database hands the application over once, and only to whoever holds its secret.
    const app = claim_(reference, token);
    if (!app) return json_({ ok: false });
    record_(app);
    return json_({ ok: true });
  } catch (err) {
    console.error(err);
    return json_({ ok: false });
  }
}

/** Put an application in the sheet, then email the trustees and the applicant. */
function record_(app) {
  const reference = str_(app.reference);
  const a = summary_(app);
  let row = 0;
  try {
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) throw new Error('busy');
    try {
      const sheet = getSheet_();
      row = rowOf_(sheet, reference); // already there when an earlier email failed and this is the retry
      if (!row) {
        sheet.appendRow([
          new Date(app.created_at || Date.now()), reference, 'New', cell_(a.fullName), cell_(a.email), cell_(a.phone),
          cell_(a.location), cell_(a.situation), cell_(a.institution), cell_(a.course), '', '', cell_(a.fundingFor),
          cell_(a.amountNeeded), cell_(a.story), cell_(a.documents), '',
        ]);
        row = sheet.getLastRow();
      }
    } finally {
      lock.releaseLock();
    }
  } catch (err) { console.error('sheet row failed', err); } // the email matters more than the row

  // The application is safely in the database; an email hiccup must not fail anything.
  let told = false;
  try {
    if (allow_('trustee', MAX_TRUSTEE_EMAILS_PER_DAY)) {
      notifyAdmins_(reference, a, row);
      told = true;
    } else console.warn('trustee email limit reached for today; ' + reference + ' is in the portal');
  } catch (err) { console.error('admin email failed', err); }
  // Hand it back, so the hourly run tries again and the portal shows that nobody has been emailed yet.
  if (!told && release_(reference)) return;

  try {
    if (SEND_APPLICANT_CONFIRMATION && isEmail_(a.email) && allow_('applicant', MAX_APPLICANT_EMAILS_PER_DAY)) {
      confirmApplicant_(reference, a);
    }
  } catch (err) { console.error('applicant email failed', err); }
}

/** The sheet row that already holds this reference, or 0. */
function rowOf_(sheet, reference) {
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const refs = sheet.getRange(2, 2, last - 1, 1).getValues();
  for (let i = 0; i < refs.length; i++) if (refs[i][0] === reference) return i + 2;
  return 0;
}

/** Tell the database the trustees were not emailed about this one. False when the mailer key isn't set up. */
function release_(reference) {
  try {
    const key = mailerKey_();
    return key ? rpc_('mailer_release_application', { p_key: key, p_reference: reference }) === true : false;
  } catch (err) {
    console.error('could not hand back ' + reference, err);
    return false;
  }
}

/** Open the web-app address in a browser to check what is live and what is still to set up. Shows no addresses or keys. */
function doGet() {
  const yes = function (fn) { try { return fn() ? 'yes' : 'NO'; } catch (err) { return 'NO'; } };
  return ContentService.createTextOutput([
    'Jeevunjee application inbox is running.',
    'Version: ' + VERSION,
    'Trustee email addresses set: ' + yes(function () { return adminEmails_(); }),
    'Mailer key set: ' + yes(mailerKey_),
    'Hourly check on: ' + yes(function () {
      return ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'hourlyMail'; });
    }),
  ].join('\n'));
}

/** The trustees' addresses, comma-separated. Throws while only the example addresses are there. */
function adminEmails_() {
  const saved = PropertiesService.getScriptProperties().getProperty('ADMIN_EMAILS') || '';
  const list = (saved ? saved.split(/[,;\s]+/) : ADMIN_EMAILS).filter(function (e) {
    return isEmail_(e) && !/@example\.com$/i.test(e);
  });
  if (!list.length) throw new Error('Nobody would be emailed: add ADMIN_EMAILS in Project Settings → Script properties (see SETUP.md)');
  return list.join(',');
}

function mailerKey_() {
  const key = str_(PropertiesService.getScriptProperties().getProperty('MAILER_KEY'));
  return /^[0-9a-f]{64}$/.test(key) ? key : '';
}

/**
 * Run this once from the editor after saving MAILER_KEY (from `select public.set_mailer_key();` in Supabase) in
 * Project Settings → Script properties. It makes the hourly job and runs it once.
 */
function setupMailer() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'hourlyMail') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('hourlyMail').timeBased().everyHours(1).create();
  hourlyMail();
}

/**
 * Missed applications, payment reminders for students and "a new trustee joined" emails. The database hands each one
 * over once.
 */
function hourlyMail() {
  const key = mailerKey_();
  if (!key) {
    console.warn('MAILER_KEY is missing or wrong — see SETUP.md');
    return;
  }
  // Applications first: these matter most, and a problem here must not stop the rest.
  try {
    const room = left_('trustee', MAX_TRUSTEE_EMAILS_PER_DAY);
    const missed = room ? rpc_('mailer_applications', { p_key: key, p_max: Math.min(room, 10) }) : [];
    (Array.isArray(missed) ? missed : []).forEach(function (app) {
      try { record_(app); } catch (err) { console.error('missed application failed', err); }
    });
  } catch (err) { console.error('checking for missed applications failed', err); }

  const room = SEND_PAYMENT_REMINDERS ? left_('reminder', MAX_REMINDER_EMAILS_PER_DAY) : 0;
  const d = rpc_('mailer_digest', { p_key: key, p_max: room });
  if (!d) return;
  (Array.isArray(d.reminders) ? d.reminders : []).forEach(function (r) {
    try {
      if (isEmail_(r.email) && allow_('reminder', MAX_REMINDER_EMAILS_PER_DAY)) remindStudent_(r);
    } catch (err) { console.error('reminder email failed', err); }
  });
  const joined = Array.isArray(d.new_trustees) ? d.new_trustees : [];
  const to = (Array.isArray(d.trustee_emails) ? d.trustee_emails : []).filter(isEmail_);
  if (joined.length && to.length) {
    try {
      if (allow_('joined', MAX_NEW_TRUSTEE_EMAILS_PER_DAY)) announceTrustees_(joined, to);
    } catch (err) { console.error('new trustee email failed', err); }
  }
}

/** Call a database function with the public key. Returns null on any error. */
function rpc_(name, args) {
  const res = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/rpc/' + name, {
    method: 'post',
    contentType: 'application/json',
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + SUPABASE_ANON_KEY },
    payload: JSON.stringify(args),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) {
    console.error(name + ' ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
    return null;
  }
  return JSON.parse(res.getContentText() || 'null');
}

/** Ask the portal database for the application. Returns null for anything that isn't a fresh, real application. */
function claim_(reference, token) {
  const app = rpc_('claim_notification', { p_reference: reference, p_token: token });
  return app && app.reference === reference ? app : null;
}

/** Counts emails per day so nothing can ever use up the account's mail quota. */
function allow_(kind, max) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return false;
  try {
    const props = PropertiesService.getScriptProperties();
    const key = 'sent_' + kind + '_' + Utilities.formatDate(new Date(), 'GMT', 'yyyy-MM-dd');
    const n = Number(props.getProperty(key) || 0);
    if (n >= max) return false;
    props.setProperty(key, String(n + 1));
    return true;
  } finally {
    lock.releaseLock();
  }
}

/** How many more emails of this kind may go today. */
function left_(kind, max) {
  const key = 'sent_' + kind + '_' + Utilities.formatDate(new Date(), 'GMT', 'yyyy-MM-dd');
  return Math.max(0, max - Number(PropertiesService.getScriptProperties().getProperty(key) || 0));
}

/** The fields the sheet and the emails show, built from what the database returned. */
function summary_(app) {
  const a = app.answers || {};
  const cur = str_(a.foreignCurrency) || 'GBP';
  const n = function (v) { return Number(String(v == null ? '' : v).replace(/,/g, '')) || 0; };
  const reqLkr = Math.max(0, n(a.totalFeeLkr) - n(a.selfFinancedLkr));
  const reqForeign = Math.max(0, n(a.totalFeeForeign) - n(a.selfFinancedForeign));
  const plan = (Array.isArray(a.plan) ? a.plan : []).map(function (p) {
    p = p || {};
    return (str_(p.label) || 'Payment') + (str_(p.when) ? ' (' + str_(p.when) + ')' : '') + ': Rs ' + (str_(p.amountLkr) || 0) +
      (str_(p.amountForeign) ? ' + ' + str_(p.amountForeign) + ' ' + cur : '') + ' — ' + (p.payer === 'self' ? 'family' : 'trust');
  }).join('\n');
  const edu = (Array.isArray(a.education) ? a.education : []).map(function (e) {
    e = e || {};
    return (str_(e.level) + ' ' + str_(e.year) + ': ' + str_(e.results)).trim();
  }).filter(function (x) { return x && x !== ':'; }).join('\n');
  return {
    fullName: str_(app.full_name), email: str_(app.email), phone: str_(app.phone), location: str_(a.city),
    situation: str_(a.durationYears) ? str_(a.durationYears) + '-year programme' : '',
    institution: str_(a.institution), course: str_(a.courseTitle),
    fundingFor: [str_(a.assistanceKind) && 'Kind: ' + str_(a.assistanceKind), plan].filter(Boolean).join('\n'),
    amountNeeded: 'Rs ' + reqLkr.toLocaleString('en-US') + (reqForeign ? ' + ' + reqForeign + ' ' + cur : ''),
    story: [
      str_(a.dateOfBirth) && 'Born: ' + str_(a.dateOfBirth),
      str_(a.school) && 'School: ' + str_(a.school),
      edu,
      a.hasWork === true && 'Work: ' + [str_(a.workRole), str_(a.workCompany)].filter(Boolean).join(' at '),
      str_(a.achievements) && 'Achievements: ' + str_(a.achievements),
      str_(a.ambition) && 'Ambition: ' + str_(a.ambition),
      str_(a.goals) && 'Goals: ' + str_(a.goals),
      str_(a.familySituation) && 'Family: ' + str_(a.familySituation),
      str_(a.signatureName) && 'Signed: ' + str_(a.signatureName),
    ].filter(Boolean).join('\n\n'),
    documents: (Number(app.file_count) || 0) + ' file(s) — open them in the trustee portal',
  };
}

// ---------------------------------------------------------------------------------------------------------------

function getSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (sheet) return sheet;

  sheet = ss.insertSheet(SHEET_NAME, 0);
  sheet.getRange(1, 1, 1, COLUMNS.length).setValues([COLUMNS])
    .setFontWeight('bold').setBackground('#F1EDE1').setFontColor('#111111');
  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(4);
  sheet.getRange('A:A').setNumberFormat('d mmm yyyy, h:mm');
  sheet.getRange('M:O').setWrap(true);
  [150, 130, 130, 170, 200, 140, 130, 220, 200, 180, 90, 110, 260, 110, 420, 180, 260]
    .forEach(function (w, i) { sheet.setColumnWidth(i + 1, w); });

  const status = sheet.getRange(2, 3, sheet.getMaxRows() - 1, 1);
  status.setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).build());
  const colour = function (text, bg) {
    return SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(text).setBackground(bg).setRanges([status]).build();
  };
  sheet.setConditionalFormatRules([
    colour('New', '#FCE8B2'), colour('Reading', '#E8EEF7'), colour('Asked a question', '#F3E5F5'),
    colour('Approved', '#DDEBD5'), colour('Not this time', '#EEEEEE'),
  ]);

  const blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0) ss.deleteSheet(blank);
  return sheet;
}

function notifyAdmins_(reference, a, row) {
  const ss = SpreadsheetApp.getActive();
  const rowUrl = row ? ss.getUrl() + '#gid=' + getSheet_().getSheetId() + '&range=A' + row : '';
  const line = function (label, value) {
    return value ? '<tr><td style="padding:6px 16px 6px 0;color:#6F6F6F;vertical-align:top;white-space:nowrap">' + label +
      '</td><td style="padding:6px 0;color:#111">' + esc_(value).replace(/\n/g, '<br>') + '</td></tr>' : '';
  };
  const button = function (href, text, dark) {
    return '<a href="' + href + '" style="display:inline-block;padding:12px 22px;margin:0 8px 8px 0;border-radius:999px;' +
      'text-decoration:none;font-size:14px;' + (dark ? 'background:#111;color:#FDFCF8' : 'border:1px solid #B08D3A;color:#8A6A22') +
      '">' + text + '</a>';
  };
  const html =
    '<div style="font-family:Georgia,serif;font-size:26px;color:#111;margin-bottom:4px">New application — ' + esc_(a.fullName) + '</div>' +
    '<div style="font-family:Arial,sans-serif;font-size:13px;color:#6F6F6F;margin-bottom:20px">Reference ' + reference + '</div>' +
    '<div style="margin-bottom:20px">' + button(PORTAL_URL, 'Open in the trustee portal', true) +
    (rowUrl ? button(rowUrl, 'Open in the sheet', false) : '') + '</div>' +
    '<table style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;border-collapse:collapse">' +
    line('Situation', a.situation) +
    line('Email', a.email) + line('Phone / WhatsApp', a.phone) + line('City / district', a.location) +
    line('School / programme', a.institution) + line('Course / discipline', a.course) +
    line('Money is for', a.fundingFor) + line('Amount that would help', a.amountNeeded) +
    line('Their story', a.story) +
    '</table>' +
    '<p style="font-family:Arial,sans-serif;font-size:12px;color:#948C7C;margin-top:24px">Documents are not attached to this email on purpose — they stay in the trustee portal.</p>';

  MailApp.sendEmail({
    to: adminEmails_(),
    subject: 'New scholarship application — ' + line_(a.fullName).slice(0, 80) + ' (' + reference + ')',
    htmlBody: html,
    replyTo: isEmail_(a.email) ? str_(a.email) : adminEmails_(),
    name: 'Jeevunjee Scholarship',
  });
}

function confirmApplicant_(reference, a) {
  const first = str_(a.fullName).split(/\s+/)[0];
  MailApp.sendEmail({
    to: str_(a.email),
    subject: 'We received your application — ' + reference,
    name: 'Jeevunjee Scholarship',
    replyTo: adminEmails_(),
    htmlBody:
      '<div style="font-family:Georgia,serif;font-size:24px;color:#111;margin-bottom:16px">Thank you, ' + esc_(first) + '.</div>' +
      '<p style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#3A362D">Your application has come through. ' +
      'The Committee will read what you shared carefully and write to you — whether it is a yes, a no, or a question.</p>' +
      '<p style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#3A362D">Your reference number is ' +
      '<strong style="letter-spacing:0.06em">' + reference + '</strong>. Keep it — it is how you write to us, and how we find your file quickly.</p>' +
      '<p style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#3A362D">You can reply to this email if you need to tell us anything else.</p>' +
      '<p style="font-family:Georgia,serif;font-size:18px;color:#111;margin-top:24px">— The Jeevunjee family</p>',
  });
}

const P_ = 'font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#3A362D';

function portalButton_(href, text) {
  return '<p style="margin:24px 0"><a href="' + href + '" style="display:inline-block;padding:12px 22px;border-radius:999px;' +
    'text-decoration:none;font-size:14px;background:#111;color:#FDFCF8">' + text + '</a></p>';
}

function remindStudent_(r) {
  const first = str_(r.name).split(/\s+/)[0];
  const when = Utilities.formatDate(new Date(str_(r.due_date) + 'T00:00:00Z'), 'GMT', 'EEEE d MMMM yyyy');
  const amount = Number(r.amount_lkr) > 0 ? ' (Rs ' + Number(r.amount_lkr).toLocaleString('en-US') + ')' : '';
  const what = esc_(r.label) + (str_(r.course) ? ' for ' + esc_(r.course) : '') + (str_(r.institution) ? ' at ' + esc_(r.institution) : '');
  const subject = {
    week: 'Coming up: ' + line_(r.label) + ' is due on ' + when,
    day: 'Due very soon: ' + line_(r.label) + ' on ' + when,
    overdue: 'Overdue: ' + line_(r.label) + ' was due on ' + when,
  }[r.kind] || ('Payment reminder: ' + line_(r.label));
  const lead = r.kind === 'overdue'
    ? 'Your payment ' + what + amount + ' was due on <strong>' + when + '</strong> and isn’t marked as paid yet.'
    : 'Your payment ' + what + amount + ' is due on <strong>' + when + '</strong>.';
  const ask = r.funded_by === 'self'
    ? 'Your family covers this payment. Once it is paid, please add the receipt in the student portal.'
    : 'The trust pays this one. If you haven’t yet, please add the invoice from your institution in the student portal so the trustees can pay it on time, and the receipt once it is paid.';
  MailApp.sendEmail({
    to: str_(r.email),
    subject: subject.slice(0, 120),
    name: 'Jeevunjee Scholarship',
    replyTo: adminEmails_(),
    htmlBody:
      '<div style="font-family:Georgia,serif;font-size:24px;color:#111;margin-bottom:16px">Hello ' + esc_(first) + ',</div>' +
      '<p style="' + P_ + '">' + lead + '</p>' +
      '<p style="' + P_ + '">' + ask + '</p>' +
      portalButton_(STUDENT_PORTAL_URL, 'Open the student portal') +
      '<p style="' + P_ + '">If it has already been sorted, or something here is wrong, just reply to this email.</p>' +
      '<p style="font-family:Arial,sans-serif;font-size:12px;color:#948C7C;margin-top:24px">Student ' + esc_(r.code) +
      '. You get these emails because you have a scholarship with the Jeevunjee family.</p>',
  });
}

function announceTrustees_(joined, to) {
  const names = joined.map(function (t) { return line_(t.name) || line_(t.email); }).join(', ');
  const list = joined.map(function (t) {
    return '<li>' + esc_(t.name || 'No name given') + ' — ' + esc_(t.email) + '</li>';
  }).join('');
  MailApp.sendEmail({
    to: to.join(','),
    subject: ('New trustee login: ' + names).slice(0, 120),
    name: 'Jeevunjee Scholarship',
    htmlBody:
      '<div style="font-family:Georgia,serif;font-size:24px;color:#111;margin-bottom:16px">Someone new joined as a trustee</div>' +
      '<ul style="' + P_ + '">' + list + '</ul>' +
      '<p style="' + P_ + '">Trustees can see every student and application in both trusts, including ID documents.</p>' +
      '<p style="' + P_ + '">If you don’t know about this, delete their login in Supabase → Authentication → Users straight away, ' +
      'and cancel any open codes on the Trustees page.</p>' +
      portalButton_(PORTAL_URL.replace(/applications$/, 'trustees'), 'Open the Trustees page'),
  });
}

function isEmail_(v) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(str_(v)); }

/** Text from outside: no control characters except new lines and tabs, trimmed, capped. */
function str_(v) { return v == null || typeof v === 'object' ? '' : String(v).replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim().slice(0, 20000); }
/** One line (for email subjects). */
function line_(v) { return str_(v).replace(/\s+/g, ' '); }
/** Text for a sheet cell. A leading = + - @ (even after invisible characters) would otherwise be run as a formula. */
function cell_(v) { const t = str_(v).replace(/^[\s\u200B-\u200F\u2060\uFEFF]+/, ''); return /^[=+\-@]/.test(t) ? "'" + t : t; }
function esc_(v) { return str_(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function json_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
