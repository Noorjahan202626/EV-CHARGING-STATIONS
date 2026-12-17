import test from "node:test";
import assert from "node:assert/strict";
import {
  createKolkataSlotWindow,
  generateKolkataSlotWindows,
  getKolkataDateString,
  isCheckinGraceExpired,
  isKolkataBookingSlot,
  isKolkataSlotNotStarted,
  isSlotInCheckinGrace,
  isSlotTimeAvailable,
  overlapsReservation,
} from "../utils/reservationTime.js";

const slotStart = new Date("2035-04-01T09:00:00.000Z");
const slotEnd = new Date("2035-04-01T10:00:00.000Z");

test("the 15-minute check-in boundary is inclusive", () => {
  const exactDeadline = new Date("2035-04-01T09:15:00.000Z");
  assert.equal(isCheckinGraceExpired(exactDeadline, slotStart), false);
  assert.equal(isSlotTimeAvailable(exactDeadline, slotStart, slotEnd), true);
  assert.equal(isSlotInCheckinGrace(exactDeadline, slotStart, slotEnd), true);
});

test("a slot is unavailable immediately after its check-in grace period", () => {
  const justAfterDeadline = new Date("2035-04-01T09:15:00.001Z");
  assert.equal(isCheckinGraceExpired(justAfterDeadline, slotStart), true);
  assert.equal(isSlotTimeAvailable(justAfterDeadline, slotStart, slotEnd), false);
  assert.equal(isSlotInCheckinGrace(justAfterDeadline, slotStart, slotEnd), false);
});

test("an elapsed slot remains unavailable even within its grace period", () => {
  assert.equal(isSlotTimeAvailable(new Date("2035-04-01T10:00:00.000Z"), slotStart, slotEnd), false);
});

test("operating hours generate fourteen consecutive one-hour Kolkata slots from 08:00 to 22:00", () => {
  const windows = generateKolkataSlotWindows("2035-04-01");
  assert.equal(windows.length, 14);
  assert.equal(windows[0].slotStart.toISOString(), "2035-04-01T02:30:00.000Z");
  assert.equal(windows.at(-1).slotStart.toISOString(), "2035-04-01T15:30:00.000Z");
  assert.equal(windows.at(-1).slotEnd.toISOString(), "2035-04-01T16:30:00.000Z");
  for (const [index, slot] of windows.entries()) {
    assert.equal(slot.slotEnd.getTime() - slot.slotStart.getTime(), 60 * 60 * 1000);
    if (index > 0) assert.equal(slot.slotStart.getTime(), windows[index - 1].slotEnd.getTime());
  }
});

test("Kolkata calendar date follows the Asia/Kolkata timezone", () => {
  assert.equal(getKolkataDateString("2035-03-31T20:00:00.000Z"), "2035-04-01");
  const window = createKolkataSlotWindow("2035-04-01", 9);
  assert.equal(window.slotStart.toISOString(), "2035-04-01T03:30:00.000Z");
  assert.equal(window.slotEnd.toISOString(), "2035-04-01T04:30:00.000Z");
});

test("at 08:00 Kolkata time the 08:00 slot is still offered", () => {
  const now = "2035-04-01T02:30:00.000Z";
  const upcoming = generateKolkataSlotWindows("2035-04-01").filter((slot) => isKolkataSlotNotStarted(now, slot.slotStart));
  assert.equal(upcoming.length, 14);
  assert.equal(upcoming[0].hour, 8);
});

test("at 14:30 Kolkata time only slots starting 15:00 or later are offered", () => {
  const now = "2035-04-01T09:00:00.000Z";
  const upcoming = generateKolkataSlotWindows("2035-04-01").filter((slot) => isKolkataSlotNotStarted(now, slot.slotStart));
  assert.deepEqual(upcoming.map((slot) => slot.hour), [15, 16, 17, 18, 19, 20, 21]);
});

test("at 17:15 Kolkata time only slots starting 18:00 or later are offered", () => {
  const now = "2035-04-01T11:45:00.000Z";
  const upcoming = generateKolkataSlotWindows("2035-04-01").filter((slot) => isKolkataSlotNotStarted(now, slot.slotStart));
  assert.deepEqual(upcoming.map((slot) => slot.hour), [18, 19, 20, 21]);
});

test("at 21:30 or 22:00 Kolkata time no slot that has started is offered", () => {
  const windows = generateKolkataSlotWindows("2035-04-01");
  const afterStart = windows.filter((slot) => isKolkataSlotNotStarted("2035-04-01T16:00:00.000Z", slot.slotStart));
  const atClosing = windows.filter((slot) => isKolkataSlotNotStarted("2035-04-01T16:30:00.000Z", slot.slotStart));
  assert.deepEqual(afterStart, []);
  assert.deepEqual(atClosing, []);
});

test("booking accepts only one-hour Kolkata operating slots", () => {
  const valid = createKolkataSlotWindow("2035-04-01", 8);
  const lastOperatingHour = createKolkataSlotWindow("2035-04-01", 21);
  assert.equal(isKolkataBookingSlot("2035-04-01", valid.slotStart, valid.slotEnd), true);
  assert.equal(isKolkataBookingSlot("2035-04-01", lastOperatingHour.slotStart, lastOperatingHour.slotEnd), true);
  assert.equal(isKolkataBookingSlot("2035-04-01", new Date("2035-04-01T02:00:00.000Z"), new Date("2035-04-01T03:00:00.000Z")), false);
  assert.equal(isKolkataBookingSlot("2035-04-01", new Date("2035-04-01T16:30:00.000Z"), new Date("2035-04-01T17:30:00.000Z")), false);
  assert.equal(isKolkataBookingSlot("bad-date", valid.slotStart, valid.slotEnd), false);
});

test("reservation interval parsing remains timezone independent", () => {
  const window = createKolkataSlotWindow("2035-04-01", 9);
  assert.equal(isCheckinGraceExpired("2035-04-01T03:45:00.001-05:30", window.slotStart), true);
});

test("reservation overlap uses half-open intervals and detects occupied time", () => {
  const adjacent = { slot_start: "2035-04-01T10:00:00Z", slot_end: "2035-04-01T11:00:00Z" };
  const overlapping = { slot_start: "2035-04-01T09:30:00Z", slot_end: "2035-04-01T10:30:00Z" };
  assert.equal(overlapsReservation(slotStart, slotEnd, adjacent), false);
  assert.equal(overlapsReservation(slotStart, slotEnd, overlapping), true);
});
