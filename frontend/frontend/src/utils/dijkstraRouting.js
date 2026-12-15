/** Request a road-network Dijkstra route from the backend's OpenStreetMap graph. */
export async function calculateDijkstraRoute(origin, destination, headers = {}) {
  const response = await fetch("/api/routing/dijkstra", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ origin, destination }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok || !data.route) {
    throw new Error(data.error || `Road routing failed (${response.status}).`);
  }
  return data.route;
}
