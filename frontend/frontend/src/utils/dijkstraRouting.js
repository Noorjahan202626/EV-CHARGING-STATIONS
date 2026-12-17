const inFlightRoutes = new Map();

/** Request a road-network route; concurrent identical requests share one fetch. */
export async function calculateDijkstraRoute(origin, destination, headers = {}) {
  const coordinate = (value) => Array.isArray(value)
    ? [Number(value[0]), Number(value[1])]
    : [Number(value?.lat ?? value?.latitude), Number(value?.lng ?? value?.longitude)];
  const key = [...coordinate(origin), ...coordinate(destination)].map((part) => part.toFixed(5)).join(":");
  const pending = inFlightRoutes.get(key);
  if (pending) return pending;
  const request = fetch("/api/routing/dijkstra", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ origin, destination }),
  }).then(async (response) => {
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok || !data.route) {
      throw new Error(data.error || `Road routing failed (${response.status}).`);
    }
    return data.route;
  }).finally(() => inFlightRoutes.delete(key));
  inFlightRoutes.set(key, request);
  return request;
}
