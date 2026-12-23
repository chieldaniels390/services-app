import { randomInt, timingSafeEqual } from 'node:crypto';
import { hashPassword, sign } from './auth.js';
import { config } from './config.js';
import { transaction } from './db.js';
import { HttpError, badRequest } from './errors.js';
import { toE164 } from './phone.js';

const MINUTE = 60_000;
export const CODE_TTL_MINUTES = 10;
export const MAX_ATTEMPTS = 5;
// Per account: stops someone running up SMS costs, flooding a phone, or guessing across many codes.
export const MAX_CODES_PER_HOUR = 3;
export const MAX_CODES_PER_DAY = 10;

/**
 * Password reset with a 6-digit code sent by SMS to the number on the account.
 * Never reveals whether an email has an account or a phone number. Admins are left out on purpose:
 * a stolen SIM must not be enough to get into the admin panel.
 */
export function createPasswordResetService({ db, notifier, smsEnabled, now = () => new Date() }) {
  const codeHash = (userId, code) => sign(`password-reset:${userId}:${code}`);
  const findAccount = (email) => db.prepare("SELECT id, phone FROM users WHERE email = ? AND role <> 'admin'").get(String(email ?? '').trim());

  function request(email) {
    if (!smsEnabled) throw new HttpError(503, 'Password reset by SMS is not available right now. Please contact support.');
    const user = findAccount(email);
    if (!user || !toE164(user.phone, config.sms.defaultCountryCode)) return;

    const time = now().getTime();
    const sentSince = (ms) => db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND created_ms > ?').get(user.id, time - ms).n;
    if (sentSince(60 * MINUTE) >= MAX_CODES_PER_HOUR || sentSince(24 * 60 * MINUTE) >= MAX_CODES_PER_DAY) return;

    const code = String(randomInt(1_000_000)).padStart(6, '0');
    transaction(db, () => {
      db.prepare('DELETE FROM password_resets WHERE user_id = ? AND created_ms <= ?').run(user.id, time - 24 * 60 * MINUTE);
      db.prepare('INSERT INTO password_resets (user_id, code_hash, created_ms) VALUES (?, ?, ?)').run(user.id, codeHash(user.id, code), time);
    });
    const text = (shown) => `ProNow: your password reset code is ${shown}. It expires in ${CODE_TTL_MINUTES} minutes. Never share it with anyone.`;
    notifier.sendSecuritySms(user.id, 'password_reset', { body: text(code), logBody: text('[hidden]') });
  }

  /** Checks the code, changes the password and ends every existing session. Returns the user's id. */
  function reset(email, code, password) {
    if (typeof password !== 'string' || password.length < 8) throw badRequest('Password must be at least 8 characters');
    const wrong = () => badRequest('That code is wrong or has expired. Check it, or request a new one.');
    const user = findAccount(email);
    // Only the newest code counts, so asking for another cancels the one before.
    const row = user && db.prepare('SELECT * FROM password_resets WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(user.id);
    if (!row || row.used || row.attempts >= MAX_ATTEMPTS || row.created_ms <= now().getTime() - CODE_TTL_MINUTES * MINUTE) throw wrong();

    db.prepare('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?').run(row.id);
    const actual = Buffer.from(codeHash(user.id, String(code ?? '').replace(/\s/g, '')));
    if (!timingSafeEqual(Buffer.from(row.code_hash), actual)) throw wrong();

    const passwordHash = hashPassword(password);
    transaction(db, () => {
      db.prepare('UPDATE password_resets SET used = 1 WHERE id = ?').run(row.id);
      db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?').run(passwordHash, user.id);
      // Signed-out devices must stop getting this account's pushes; they link up again at the next sign-in.
      db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(user.id);
    });
    return user.id;
  }

  return { request, reset };
}
