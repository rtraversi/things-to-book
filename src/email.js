// Email to the app's users through Resend. Secret RESEND_API_KEY (send-only key); skipped when it
// isn't set, as in local dev. Vars (wrangler.jsonc): MAIL_FROM, a sender on a domain verified in
// Resend, e.g. "Things to Book <alerts@example.com>"; APP_URL, the app's address for links in emails.
const fromAddress = (env) => env.MAIL_FROM || 'Things to Book <onboarding@resend.dev>';
export const appUrl = (env) => String(env.APP_URL || '').replace(/\/+$/, '');

export const escHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Sends one email to every user. Returns how many addresses it went to (0 if skipped or failed). */
export async function emailUsers(env, { subject, text, html }) {
  const { results: users } = await env.DB.prepare('SELECT email FROM users').all();
  return sendEmail(env, { to: users.map((u) => u.email), subject, text, html });
}

/** Sends one email to the given addresses. Returns how many it went to (0 if skipped or failed). */
export async function sendEmail(env, { to: list, subject, text, html }) {
  if (!env.RESEND_API_KEY) {
    console.log('email skipped (RESEND_API_KEY not set):', subject);
    return 0;
  }
  const to = (list || []).filter(Boolean);
  if (!to.length) return 0;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: fromAddress(env), to, subject, text, html }),
  });
  if (!res.ok) {
    console.error('email failed', res.status, (await res.text().catch(() => '')).slice(0, 300));
    return 0;
  }
  return to.length;
}
