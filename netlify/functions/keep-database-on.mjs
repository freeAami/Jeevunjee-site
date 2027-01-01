/**
 * Keeps the portal database on. Runs every hour on Netlify.
 *
 *   1. Makes a small request, which counts as activity so the free database isn't paused.
 *   2. If the database doesn't answer and Supabase says it is paused, switches it back on. This needs
 *      SUPABASE_ACCESS_TOKEN in Netlify (see supabase/SETUP.md, "Keep the database on"). A request alone can't wake a
 *      paused database: its address stops existing.
 *
 * To pause the database on purpose, remove the token first, or this switches it on again within the hour.
 */
const REF = 'qtigkjwqqkdtikqkvlgc';
const API = `https://api.supabase.com/v1/projects/${REF}`;
// Public by design, the same key the website uses.
const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InF0aWdrandxcWtkdGlrcWt2bGdjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTEyMTg4MTYsImV4cCI6MjEwNjc5NDgxNn0.fVnhXr0qgRROb2xu8WGMYY4Ew0bA2ZVFIjuaNFI4kqE';

async function answers() {
  try {
    const r = await fetch(`https://${REF}.supabase.co/rest/v1/trusts?select=id&limit=1`, {
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
      signal: AbortSignal.timeout(8000),
    });
    return r.ok;
  } catch {
    return false;
  }
}

export default async function keepDatabaseOn() {
  if (await answers()) return console.log('The database is on.');

  const token = process.env.SUPABASE_ACCESS_TOKEN;
  if (!token) throw new Error('The database is not answering, and SUPABASE_ACCESS_TOKEN is not set, so it cannot be switched on from here.');
  const headers = { Authorization: `Bearer ${token}` };

  const info = await fetch(API, { headers, signal: AbortSignal.timeout(8000) });
  if (!info.ok) throw new Error(`The database is not answering, and Supabase refused the token (HTTP ${info.status}). It may have expired.`);
  const { status } = await info.json();
  // Anything else (starting up, a brief outage) sorts itself out; the next run looks again.
  if (status !== 'INACTIVE') return console.log(`The database is not answering. Supabase says: ${status}.`);

  const restore = await fetch(`${API}/restore`, { method: 'POST', headers, signal: AbortSignal.timeout(10000) });
  if (!restore.ok) throw new Error(`The database is paused and could not be switched on (HTTP ${restore.status}).`);
  console.log('The database was paused. Switching it back on: it takes a few minutes.');
}

export const config = { schedule: '37 * * * *' };
