export const CHECKIN_GRACE_PERIOD_MS = 15 * 60 * 1000;
export const BOOKING_TIME_ZONE = "Asia/Kolkata";
export const BOOKING_START_HOUR = 8;
export const BOOKING_END_HOUR = 22;

function parseCalendarDate(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date));
  if (!match) throw new Error("Date must use YYYY-MM-DD format.");
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new Error("Invalid calendar date.");
  }
  return { year, month, day };
}

function kolkataLocalDateTime(date, hour, minute = 0) {
  const { year, month, day } = parseCalendarDate(date);
  // Asia/Kolkata is UTC+05:30 and does not observe seasonal clock changes.
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - (5 * 60 + 30) * 60_000);
}

export function getKolkataDateString(value = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BOOKING_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const part = Object.fromEntries(parts.map(({ type, value: partValue }) => [type, partValue]));
  return `${part.year}-${part.month}-${part.day}`;
}

export function createKolkataSlotWindow(date, startHour) {
  if (!Number.isInteger(startHour) || startHour < BOOKING_START_HOUR || startHour >= BOOKING_END_HOUR) {
    throw new Error(`Slot start hour must be between ${BOOKING_START_HOUR}:00 and ${BOOKING_END_HOUR - 1}:00 Asia/Kolkata.`);
  }
  return {
    slotStart: kolkataLocalDateTime(date, startHour),
    slotEnd: kolkataLocalDateTime(date, startHour + 1),
  };
}

export function generateKolkataSlotWindows(date) {
  return Array.from({ length: BOOKING_END_HOUR - BOOKING_START_HOUR }, (_, index) => {
    const hour = BOOKING_START_HOUR + index;
    return { hour, ...createKolkataSlotWindow(date, hour) };
  });
}

export function createKolkataDayWindow(date) {
  const { year, month, day } = parseCalendarDate(date);
  const nextDate = new Date(Date.UTC(year, month - 1, day + 1));
  const nextDateString = [
    nextDate.getUTCFullYear(),
    String(nextDate.getUTCMonth() + 1).padStart(2, "0"),
    String(nextDate.getUTCDate()).padStart(2, "0"),
  ].join("-");
  return {
    dayStart: kolkataLocalDateTime(date, 0),
    dayEnd: kolkataLocalDateTime(nextDateString, 0),
  };
}

export function isKolkataBookingSlot(date, slotStart, slotEnd) {
  const startMs = new Date(slotStart).getTime();
  const endMs = new Date(slotEnd).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return false;
  if (endMs - startMs !== 60 * 60 * 1000) return false;
  try {
    for (let hour = BOOKING_START_HOUR; hour < BOOKING_END_HOUR; hour++) {
      const expected = createKolkataSlotWindow(date, hour);
      if (expected.slotStart.getTime() === startMs && expected.slotEnd.getTime() === endMs) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isKolkataSlotNotStarted(now, slotStart) {
  const nowMs = new Date(now).getTime();
  const startMs = new Date(slotStart).getTime();
  return Number.isFinite(nowMs) && Number.isFinite(startMs) && startMs >= nowMs;
}

export function isCheckinCodeWindowOpen(now, slotStart, slotEnd) {
  const nowMs = new Date(now).getTime();
  const startMs = new Date(slotStart).getTime();
  return nowMs >= startMs
    && nowMs <= startMs + CHECKIN_GRACE_PERIOD_MS
    && nowMs < new Date(slotEnd).getTime();
}

export function isReservationCheckinCodeMatch(reservationCode, submittedCode) {
  return typeof reservationCode === "string"
    && /^\d{6}$/.test(reservationCode)
    && typeof submittedCode === "string"
    && reservationCode === submittedCode;
}

export function isCancellationAllowed(now, slotStart) {
  return new Date(now).getTime() < new Date(slotStart).getTime() - 30 * 60 * 1000;
}

// The grace period is inclusive: check-in is valid at exactly slot start + 15m.
export function isCheckinGraceExpired(now, slotStart) {
  return new Date(now).getTime() > new Date(slotStart).getTime() + CHECKIN_GRACE_PERIOD_MS;
}

export function isSlotTimeAvailable(now, slotStart, slotEnd) {
  return new Date(slotEnd).getTime() > new Date(now).getTime() && !isCheckinGraceExpired(now, slotStart);
}

export function isSlotInCheckinGrace(now, slotStart, slotEnd) {
  const nowMs = new Date(now).getTime();
  const startMs = new Date(slotStart).getTime();
  return nowMs >= startMs
    && nowMs <= startMs + CHECKIN_GRACE_PERIOD_MS
    && new Date(slotEnd).getTime() > nowMs;
}

export function overlapsReservation(slotStart, slotEnd, reservation) {
  return new Date(slotStart).getTime() < new Date(reservation.slot_end).getTime()
    && new Date(slotEnd).getTime() > new Date(reservation.slot_start).getTime();
}
