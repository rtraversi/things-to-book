#!/usr/bin/env node
// Create a user, or reset an existing user's password (which also signs them out everywhere).
//
//   node scripts/add-user.mjs --email you@example.com --name Alex --remote
//   node scripts/add-user.mjs --email test@example.com --name Test --local
//
// Prompts for the password (hidden). For non-interactive use, set TRAVELAPP_PASSWORD instead.

import { spawnSync } from 'node:child_process';
import { writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { hashPassword } from '../src/password.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}
const has = (flag) => process.argv.includes(`--${flag}`);

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    rl._writeToOutput = (s) => rl.output.write(muted ? '' : s);
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
    muted = true;
  });
}

const email = (arg('email') || '').trim().toLowerCase();
const name = (arg('name') || '').trim();
const target = has('remote') ? '--remote' : has('local') ? '--local' : null;

if (!email || !name || !target) {
  console.error('Usage: node scripts/add-user.mjs --email <email> --name <name> (--local | --remote)');
  process.exit(1);
}

let password = process.env.TRAVELAPP_PASSWORD;
if (!password) {
  password = await promptHidden(`Password for ${email}: `);
  const again = await promptHidden('Repeat password: ');
  if (password !== again) {
    console.error('Passwords did not match.');
    process.exit(1);
  }
}
if (password.length < 8) {
  console.error('Password must be at least 8 characters.');
  process.exit(1);
}

const q = (s) => `'${s.replace(/'/g, "''")}'`;
const hash = await hashPassword(password);
const sql = `
INSERT INTO users (email, name, password_hash) VALUES (${q(email)}, ${q(name)}, ${q(hash)})
  ON CONFLICT(email) DO UPDATE SET name = excluded.name, password_hash = excluded.password_hash;
DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ${q(email)});
`;

const file = join(tmpdir(), `travelapp-add-user-${Date.now()}.sql`);
writeFileSync(file, sql);
try {
  // One command string (not an args array) because shell: true is needed for npx on Windows.
  const r = spawnSync(`npx wrangler d1 execute travelapp ${target} --yes --file="${file}"`, {
    cwd: root,
    stdio: 'inherit',
    shell: true,
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
  console.log(`\nSaved ${name} <${email}> (${target.slice(2)}).`);
} finally {
  unlinkSync(file);
}
