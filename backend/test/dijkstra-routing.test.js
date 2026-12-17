import test from "node:test";
import assert from "node:assert/strict";
import { calculateDijkstraRoute } from "../utils/dijkstraRouting.js";

function response(status, payload = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => name.toLowerCase() === "retry-after" ? "0" : null },
    json: async () => payload,
  };
}

test("provider HTTP 429 retries are bounded and return the local fallback", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return response(429); };
  try {
    const route = await calculateDijkstraRoute([12.9716, 77.5946], [13.0827, 80.2707]);
    assert.equal(route.fallback, true);
    assert.equal(route.algorithm, "Haversine estimate");
    assert.match(route.source, /not a road route/);
    assert.ok(route.distanceKm > 0);
    assert.equal(calls, 6); // OSRM plus two Overpass providers, each attempted at most twice.
  } finally { globalThis.fetch = originalFetch; }
});

test("identical simultaneous provider requests are coalesced", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return response(429); };
  try {
    const coordinates = [[19.076, 72.8777], [18.5204, 73.8567]];
    const [first, second] = await Promise.all([
      calculateDijkstraRoute(...coordinates), calculateDijkstraRoute(...coordinates),
    ]);
    assert.deepEqual(first, second);
    assert.equal(calls, 6);
    const cached = await calculateDijkstraRoute(...coordinates);
    assert.deepEqual(cached, first);
    assert.equal(calls, 6);
  } finally { globalThis.fetch = originalFetch; }
});

test("invalid station coordinates fail before calling a provider", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("unexpected provider call"); };
  try {
    await assert.rejects(calculateDijkstraRoute([91, 0], [0, 0]), /valid latitude and longitude/);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = originalFetch; }
});
