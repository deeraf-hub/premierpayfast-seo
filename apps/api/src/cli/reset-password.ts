/**
 * Reset a user's password from the server's command line (for a locked-out admin).
 *   npm run admin:reset-password -- <email> <new-password>
 * Only someone with access to the server and its database can run this.
 */
import { closeDb, getDb } from "../db/index.js";
import { nowIso } from "../db/helpers.js";
import { hashPassword } from "../core/auth.js";

async function main() {
  const [email, password] = process.argv.slice(2);
  if (!email || !password) {
    console.error('Usage: npm run admin:reset-password -- <email> "<new-password>"');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error("The new password must be at least 8 characters.");
    process.exit(1);
  }
  const db = await getDb();
  const user = await db.get<{ id: number }>("SELECT id FROM users WHERE lower(email) = lower(?)", [email]);
  if (!user) {
    console.error(`No user with email ${email}.`);
    process.exit(1);
  }
  await db.run("UPDATE users SET password_hash = ?, is_active = 1, must_change_password = 0, updated_at = ? WHERE id = ?", [
    hashPassword(password),
    nowIso(),
    user.id,
  ]);
  console.log(`Password updated for ${email}. You can sign in now.`);
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
