import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcrypt";
import crypto from "node:crypto";
import { verifyPassword } from "../utils/passwords.js";

test("password verification accepts valid bcrypt hashes and rejects wrong passwords", async () => {
  const hash = await bcrypt.hash("CorrectHorse9!", 4);
  assert.equal(await verifyPassword("CorrectHorse9!", hash), true);
  assert.equal(await verifyPassword("WrongHorse9!", hash), false);
});

test("password verification preserves legacy PBKDF2 hashes during migration", async () => {
  const password = "LegacyPass9!";
  const salt = "test-salt";
  const hash = crypto.pbkdf2Sync(password, salt, 1000, 64, "sha512").toString("hex");
  assert.equal(await verifyPassword(password, `${salt}:${hash}`), true);
  assert.equal(await verifyPassword("not-the-password", `${salt}:${hash}`), false);
});
