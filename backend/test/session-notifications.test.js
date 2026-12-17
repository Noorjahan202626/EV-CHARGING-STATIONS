import test from "node:test";
import assert from "node:assert/strict";
import { notifyDemoSessionCompleted, notifyOperatorOfDemoEarlyStop } from "../utils/sessionNotifications.js";

function notificationStore() {
  const records = [];
  return {
    records,
    async query(sql, params) {
      if (sql.includes("INSERT INTO notifications")) {
        const [userId, type, message, reservationId] = params;
        if (records.some((row) => row.userId === userId && row.type === type && row.reservationId === reservationId)) {
          return { rowCount: 0, rows: [] };
        }
        const row = { notificationId: records.length + 1, userId, type, message, reservationId };
        records.push(row);
        return { rowCount: 1, rows: [{ notification_id: row.notificationId }] };
      }
      const [userId, type, reservationId] = params;
      const existing = records.find((row) => row.userId === userId && row.type === type && row.reservationId === reservationId);
      return { rowCount: existing ? 1 : 0, rows: existing ? [{ notification_id: existing.notificationId }] : [] };
    },
  };
}

test("battery-full completion notifies the user once with demo session details", async () => {
  const client = notificationStore();
  const details = {
    userId: 7, stationName: "Central Station", chargerLabel: "B2",
    reservationId: 31, sessionId: 42, endReason: "BATTERY_FULL",
    energyKwh: 38.4, finalCost: 576,
  };

  const first = await notifyDemoSessionCompleted(client, details);
  const repeatedStop = await notifyDemoSessionCompleted(client, details);

  assert.equal(first.created, true);
  assert.equal(repeatedStop.sent, true);
  assert.equal(repeatedStop.duplicate, true);
  assert.equal(client.records.length, 1);
  assert.match(client.records[0].message, /SIMULATED DEMO/);
  assert.match(client.records[0].message, /Central Station \(Bay B2\)/);
  assert.match(client.records[0].message, /Reservation 31, session 42; reason BATTERY_FULL/);
});

test("requested early-stop owner notice is idempotent and automatic stops do not notify the owner", async () => {
  const client = notificationStore();
  const details = {
    requested: true, operatorUserId: 9, stationName: "Central Station", chargerLabel: "B2",
    reservationId: 31, sessionId: 42, endReason: "USER_STOP",
  };

  const first = await notifyOperatorOfDemoEarlyStop(client, details);
  const repeatedStop = await notifyOperatorOfDemoEarlyStop(client, details);
  const automatic = await notifyOperatorOfDemoEarlyStop(client, { ...details, endReason: "BATTERY_FULL" });

  assert.equal(first.created, true);
  assert.equal(repeatedStop.sent, true);
  assert.equal(repeatedStop.duplicate, true);
  assert.equal(automatic.sent, false);
  assert.equal(client.records.length, 1);
  assert.equal(client.records[0].type, "DEMO_SESSION_STOPPED");
  assert.match(client.records[0].message, /SIMULATED DEMO early stop/);
  assert.match(client.records[0].message, /Reservation 31, session 42; stop reason USER_STOP/);
});

test("operator notice is not sent unless the user requested it", async () => {
  const client = notificationStore();
  const result = await notifyOperatorOfDemoEarlyStop(client, { requested: false, endReason: "USER_STOP" });
  assert.equal(result.sent, false);
  assert.equal(client.records.length, 0);
});
