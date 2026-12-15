import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { countActiveReservationOverlaps, lockChargerForBooking } from "../os-engine/bookingLock.js";

const connectionString = process.env.TEST_DATABASE_URL;
const testDbIsExplicitlyNamed = (() => {
  if (!connectionString) return false;
  try {
    const database = decodeURIComponent(new URL(connectionString).pathname.slice(1));
    return /(^|[-_])test($|[-_])/i.test(database);
  } catch { return false; }
})();

test("PostgreSQL charger row lock serializes overlapping booking requests", {
  skip: !connectionString ? "Set TEST_DATABASE_URL to an explicitly named test database to run this check." : !testDbIsExplicitlyNamed ? "Refusing to use TEST_DATABASE_URL unless the database name includes a standalone 'test' component." : false,
}, async () => {
  const schema = `os_engine_test_${process.pid}_${randomBytes(4).toString("hex")}`;
  const identifier = `"${schema}"`;
  const setupClient = new pg.Client({ connectionString });
  await setupClient.connect();
  try {
    const databaseResult = await setupClient.query("SELECT current_database() AS database_name");
    assert.match(databaseResult.rows[0].database_name, /(^|[-_])test($|[-_])/i, "Connected database must have a test-only name");
    await setupClient.query(`CREATE SCHEMA ${identifier}`);
    await setupClient.query(`CREATE TABLE ${identifier}.stations (
      station_id integer PRIMARY KEY, name text NOT NULL, tariff_per_kwh numeric NOT NULL
    )`);
    await setupClient.query(`CREATE TABLE ${identifier}.chargers (
      charger_id integer PRIMARY KEY, station_id integer NOT NULL REFERENCES ${identifier}.stations(station_id),
      label text NOT NULL, status text NOT NULL, power_kw numeric NOT NULL
    )`);
    await setupClient.query(`CREATE TABLE ${identifier}.reservations (
      charger_id integer NOT NULL REFERENCES ${identifier}.chargers(charger_id),
      slot_start timestamptz NOT NULL,
      slot_end timestamptz NOT NULL
    )`);
    await setupClient.query(`INSERT INTO ${identifier}.stations VALUES (1, 'test station', 1)`);
    await setupClient.query(`INSERT INTO ${identifier}.chargers VALUES (1, 1, 'T1', 'AVAILABLE', 22)`);

    const attemptBooking = async (pauseMs) => {
      const client = new pg.Client({ connectionString });
      await client.connect();
      try {
        await client.query(`SET search_path TO ${identifier}`);
        await client.query("BEGIN");
        await client.query("SELECT set_config('lock_timeout', '3000ms', true)");
        const charger = await lockChargerForBooking(client, 1);
        assert.ok(charger, "test fixture charger should exist");
        const activeOverlaps = await countActiveReservationOverlaps(
          client, charger.charger_id, "2035-04-01T10:00:00Z", "2035-04-01T11:00:00Z"
        );
        if (activeOverlaps > 0) {
          await client.query("ROLLBACK");
          return "conflict";
        }
        if (pauseMs) await new Promise((resolve) => setTimeout(resolve, pauseMs));
        await client.query(
          `INSERT INTO ${identifier}.reservations (charger_id, slot_start, slot_end)
           VALUES (1, '2035-04-01T10:00:00Z', '2035-04-01T11:00:00Z')`
        );
        await client.query("COMMIT");
        return "booked";
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* keep the original failure */ }
        throw error;
      } finally { await client.end(); }
    };

    const results = await Promise.all([attemptBooking(200), attemptBooking(0)]);
    assert.deepEqual([...results].sort(), ["booked", "conflict"]);
    const finalCount = await setupClient.query(`SELECT COUNT(*)::int AS count FROM ${identifier}.reservations`);
    assert.equal(finalCount.rows[0].count, 1);
  } finally {
    await setupClient.query(`DROP SCHEMA IF EXISTS ${identifier} CASCADE`).catch(() => {});
    await setupClient.end();
  }
});
