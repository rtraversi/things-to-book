// Reports (#/reports). The app already has every trip, entry and booking (GET /api/trips) and
// builds the reports in the browser; this adds what that payload doesn't carry: the people,
// United accruals per flight per person (filled from forwarded receipts), and status targets.

export async function reportExtras(env) {
  const [users, accruals, targets] = await env.DB.batch([
    env.DB.prepare('SELECT id, name FROM users ORDER BY id'),
    env.DB.prepare('SELECT entry_id, user_id, pqp, pqf, miles FROM flight_accruals'),
    env.DB.prepare('SELECT user_id, label, pqp, pqf, pqp_only FROM status_targets'),
  ]);
  return { users: users.results, accruals: accruals.results, targets: targets.results };
}

const count = (v, max) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[,\s]/g, ''));
  return Number.isInteger(n) && n >= 0 && n <= max ? n : undefined;
};

/** PUT /api/status-targets { user_id, label, pqp, pqf, pqp_only } — one person's target; all empty clears it. */
export async function saveStatusTarget(env, body) {
  const userId = Number(body?.user_id);
  const user = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first();
  if (!user) return { status: 404, data: { error: 'Unknown person.' } };
  const label = String(body?.label ?? '').trim().slice(0, 30) || 'Status';
  const pqp = count(body?.pqp, 200000);
  const pqf = count(body?.pqf, 1000);
  const pqpOnly = count(body?.pqp_only, 200000);
  if ([pqp, pqf, pqpOnly].includes(undefined)) return { status: 400, data: { error: 'Targets are whole numbers.' } };
  if (pqp === null && pqf === null && pqpOnly === null) {
    await env.DB.prepare('DELETE FROM status_targets WHERE user_id = ?').bind(userId).run();
    return { status: 200, data: { ok: true } };
  }
  await env.DB.prepare(
    `INSERT INTO status_targets (user_id, label, pqp, pqf, pqp_only) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (user_id) DO UPDATE SET label = ?2, pqp = ?3, pqf = ?4, pqp_only = ?5, updated_at = datetime('now')`,
  )
    .bind(userId, label, pqp, pqf, pqpOnly)
    .run();
  return { status: 200, data: { ok: true } };
}
