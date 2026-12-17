import bcrypt from "bcrypt";
import crypto from "node:crypto";

export async function verifyPassword(password, storedHash) {
  if (!storedHash) return false;
  if (storedHash.includes(":")) {
    const [salt, originalHash] = storedHash.split(":");
    const actualHash = crypto.pbkdf2Sync(password, salt, 1000, 64, "sha512").toString("hex");
    const actual = Buffer.from(actualHash, "hex");
    const expected = Buffer.from(originalHash || "", "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }
  return bcrypt.compare(password, storedHash);
}
