/**
 * Prints a scrypt hash for ADMIN_PASSWORD_HASH (serverless hosting).
 * Usage: npm run admin:hash-password -- "<new-password>"
 */
import { hashPassword } from "../core/auth.js";

const password = process.argv[2];
if (!password || password.length < 8) {
  console.error('Usage: npm run admin:hash-password -- "<new-password>"  (at least 8 characters)');
  process.exit(1);
}
console.log(hashPassword(password));
