const EARTH_RADIUS_KM = 6371;
const ROAD_FILTER = "motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link";
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const routeCache = new Map();
const inFlightRoutes = new Map();
const ROUTING_RETRY_LIMIT = 2;
const ROUTING_BACKOFF_BASE_MS = 150;

function toCoordinate(value, name) {
  const lat = Number(Array.isArray(value) ? value[0] : value?.lat ?? value?.latitude);
  const lng = Number(Array.isArray(value) ? value[1] : value?.lng ?? value?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new Error(`${name} must contain valid latitude and longitude.`);
  }
  return [lat, lng];
}

function haversineKm([lat1, lng1], [lat2, lng2]) {
  const toRad = (degrees) => degrees * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function retryDelay(response, retryIndex) {
  const retryAfter = response?.headers?.get?.("retry-after");
  const retryAfterSeconds = Number(retryAfter);
  if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0) return Math.min(2000, retryAfterSeconds * 1000);
  const retryAfterDate = retryAfter ? Date.parse(retryAfter) : NaN;
  if (Number.isFinite(retryAfterDate)) return Math.min(2000, Math.max(0, retryAfterDate - Date.now()));
  return ROUTING_BACKOFF_BASE_MS * (2 ** retryIndex);
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 9000) {
  let lastError;
  for (let attempt = 0; attempt < ROUTING_RETRY_LIMIT; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetch(url, { ...options, signal: controller.signal });
      if (!response.ok) {
        const error = new Error(`Routing data service returned HTTP ${response.status}.`);
        error.status = response.status;
        throw error;
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      const retryable = !error.status || error.status === 429 || error.status >= 500;
      if (!retryable || attempt + 1 >= ROUTING_RETRY_LIMIT) break;
      await new Promise((resolve) => setTimeout(resolve, retryDelay(response, attempt)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error("Routing data service request failed.");
}

function sampleLine(coords, maxPoints = 24) {
  if (!coords.length) return [];
  const cumulative = [0];
  for (let index = 1; index < coords.length; index++) {
    cumulative[index] = cumulative[index - 1] + haversineKm(coords[index - 1], coords[index]);
  }
  const totalKm = cumulative.at(-1) || 0;
  const sampleCount = Math.min(maxPoints, Math.max(2, Math.ceil(totalKm / 2.5) + 1));
  if (coords.length <= sampleCount) return coords;
  const sampled = [];
  let cursor = 0;
  for (let index = 0; index < sampleCount; index++) {
    const targetDistance = totalKm * index / (sampleCount - 1);
    while (cursor < cumulative.length - 1 && cumulative[cursor] < targetDistance) cursor++;
    sampled.push(coords[cursor]);
  }
  return sampled;
}

function interpolateLine(start, end) {
  const distance = haversineKm(start, end);
  const points = Math.min(32, Math.max(2, Math.ceil(distance / 0.8) + 1));
  return Array.from({ length: points }, (_, index) => {
    const t = index / (points - 1);
    return [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t];
  });
}

async function getCorridorSamples(origin, destination) {
  const url = `https://router.project-osrm.org/route/v1/driving/${origin[1]},${origin[0]};${destination[1]},${destination[0]}?overview=full&geometries=geojson&steps=false`;
  try {
    const data = await fetchJsonWithTimeout(url, {}, 6500);
    const route = data.routes?.[0];
    const coordinates = route?.geometry?.coordinates;
    if (data.code === "Ok" && Array.isArray(coordinates) && coordinates.length > 1
        && Number.isFinite(route.distance) && Number.isFinite(route.duration)) {
      const roadCoordinates = coordinates.map(([lng, lat]) => [Number(lat), Number(lng)]);
      return {
        coordinates: roadCoordinates,
        osrmRoute: {
          coordinates: roadCoordinates,
          distanceKm: route.distance / 1000,
          durationMinutes: route.duration / 60,
        },
      };
    }
  } catch {
    // The graph query below can still find a road route from a direct corridor.
  }
  return { coordinates: interpolateLine(origin, destination), osrmRoute: null };
}

function makeOverpassQuery(samples) {
  const clauses = samples.map(([lat, lng]) =>
    `way(around:600,${lat.toFixed(6)},${lng.toFixed(6)})[highway~"^(${ROAD_FILTER})$"];`
  );
  return `[out:json][timeout:20];(${clauses.join("")} );out body geom;`;
}

async function fetchRoadWays(samples) {
  const query = makeOverpassQuery(samples);
  let lastError = null;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const payload = await fetchJsonWithTimeout(endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: `data=${encodeURIComponent(query)}`,
      }, 12000);
      const ways = (payload.elements || []).filter((element) => element.type === "way" && element.geometry?.length > 1);
      if (!ways.length) throw new Error("OpenStreetMap returned no drivable roads near this route.");
      return ways;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(lastError?.message || "Could not load OpenStreetMap road data.");
}

class MinHeap {
  constructor() { this.items = []; }
  push(item) {
    this.items.push(item);
    let index = this.items.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.items[parent].priority <= item.priority) break;
      this.items[index] = this.items[parent];
      index = parent;
    }
    this.items[index] = item;
  }
  pop() {
    if (!this.items.length) return null;
    const min = this.items[0];
    const tail = this.items.pop();
    if (this.items.length) {
      let index = 0;
      while (true) {
        const left = index * 2 + 1;
        const right = left + 1;
        if (left >= this.items.length) break;
        const child = right < this.items.length && this.items[right].priority < this.items[left].priority ? right : left;
        if (this.items[child].priority >= tail.priority) break;
        this.items[index] = this.items[child];
        index = child;
      }
      this.items[index] = tail;
    }
    return min;
  }
  get size() { return this.items.length; }
}

class RoadGraph {
  constructor() { this.nodes = new Map(); }
  addNode(id, coordinate, tags = {}) {
    if (!this.nodes.has(id)) this.nodes.set(id, { coordinate, tags, edges: [] });
  }
  addEdge(from, to, way, bidirectional = true) {
    const a = this.nodes.get(from)?.coordinate;
    const b = this.nodes.get(to)?.coordinate;
    if (!a || !b || from === to) return;
    const distanceKm = haversineKm(a, b);
    const speedText = String(way.tags?.maxspeed || "");
    const speedMatch = speedText.match(/[0-9.]+/);
    let maxSpeed = speedMatch ? Number.parseFloat(speedMatch[0]) : NaN;
    if (/mph/i.test(speedText)) maxSpeed *= 1.60934;
    const defaultSpeed = ({ motorway: 90, trunk: 75, primary: 55, secondary: 45, tertiary: 35, residential: 25, service: 15 })[way.tags?.highway] || 30;
    const speedKmh = Number.isFinite(maxSpeed) && maxSpeed > 0 && maxSpeed < 160 ? maxSpeed : defaultSpeed;
    const edge = { to, distanceKm, durationMinutes: distanceKm / speedKmh * 60, roadName: way.tags?.name || way.tags?.ref || way.tags?.highway || "Road" };
    this.nodes.get(from).edges.push(edge);
    if (bidirectional) this.nodes.get(to).edges.push({ ...edge, to: from });
  }
}

function buildRoadGraph(ways) {
  const graph = new RoadGraph();
  for (const way of ways) {
    const restrictedAccess = [way.tags?.access, way.tags?.motor_vehicle, way.tags?.motorcar]
      .some((value) => ["no", "private"].includes(String(value || "").toLowerCase()));
    if (restrictedAccess) continue;
    const points = way.geometry || [];
    const ids = way.nodes || [];
    const nodeIds = points.map((point, index) => {
      const id = ids[index] != null ? `osm:${ids[index]}` : `coord:${Number(point.lat).toFixed(6)},${Number(point.lon).toFixed(6)}`;
      graph.addNode(id, [Number(point.lat), Number(point.lon)], way.tags || {});
      return id;
    });
    const direction = String(way.tags?.oneway || "").toLowerCase();
    const forwardOnly = ["yes", "1", "true"].includes(direction) || way.tags?.junction === "roundabout";
    const reverseOnly = direction === "-1";
    for (let index = 0; index < nodeIds.length - 1; index++) {
      if (reverseOnly) graph.addEdge(nodeIds[index + 1], nodeIds[index], way, false);
      else graph.addEdge(nodeIds[index], nodeIds[index + 1], way, !forwardOnly);
    }
  }
  return graph;
}

function nearestNode(graph, coordinate) {
  let nearest = null;
  let bestDistance = Infinity;
  for (const [id, node] of graph.nodes) {
    const distance = haversineKm(coordinate, node.coordinate);
    if (distance < bestDistance) {
      bestDistance = distance;
      nearest = id;
    }
  }
  return nearest ? { id: nearest, distanceKm: bestDistance } : null;
}

function shortestPath(graph, startId, targetId) {
  const distances = new Map([[startId, 0]]);
  const durations = new Map([[startId, 0]]);
  const previous = new Map();
  const visited = new Set();
  const heap = new MinHeap();
  heap.push({ id: startId, priority: 0 });

  while (heap.size) {
    const { id } = heap.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    if (id === targetId) break;
    const distance = distances.get(id);
    for (const edge of graph.nodes.get(id)?.edges || []) {
      if (visited.has(edge.to)) continue;
      const candidate = distance + edge.distanceKm;
      if (candidate < (distances.get(edge.to) ?? Infinity)) {
        distances.set(edge.to, candidate);
        durations.set(edge.to, (durations.get(id) || 0) + edge.durationMinutes);
        previous.set(edge.to, { from: id, edge });
        heap.push({ id: edge.to, priority: candidate });
      }
    }
  }

  if (!distances.has(targetId)) return null;
  const path = [];
  const roads = [];
  let current = targetId;
  while (current !== startId) {
    path.unshift(current);
    const step = previous.get(current);
    if (!step) return null;
    roads.unshift({ name: step.edge.roadName, distanceKm: step.edge.distanceKm, durationMinutes: step.edge.durationMinutes });
    current = step.from;
  }
  path.unshift(startId);
  return { distanceKm: distances.get(targetId), durationMinutes: durations.get(targetId) || 0, path, roads };
}

async function calculateRoadRoute(origin, destination) {
  const corridor = await getCorridorSamples(origin, destination);
  try {
    const samples = sampleLine(corridor.coordinates);
    const ways = await fetchRoadWays(samples);
    const graph = buildRoadGraph(ways);
    const startSnap = nearestNode(graph, origin);
    const targetSnap = nearestNode(graph, destination);
    if (!startSnap || !targetSnap || startSnap.distanceKm > 1 || targetSnap.distanceKm > 1) {
      throw new Error("Could not connect the origin and station to nearby drivable OSM roads.");
    }

    const result = shortestPath(graph, startSnap.id, targetSnap.id);
    if (!result) throw new Error("No connected road path was found between your location and this station.");
    const coordinates = [origin, ...result.path.map((id) => graph.nodes.get(id).coordinate), destination]
      .filter((coordinate, index, all) => index === 0 || coordinate[0] !== all[index - 1][0] || coordinate[1] !== all[index - 1][1]);
    const accessDistance = startSnap.distanceKm + targetSnap.distanceKm;
    const distanceKm = result.distanceKm + accessDistance;
    const durationMinutes = result.durationMinutes + accessDistance / 25 * 60;
    const roads = result.roads.reduce((segments, road) => {
      const previous = segments[segments.length - 1];
      if (previous?.name === road.name) {
        previous.distanceKm += road.distanceKm;
        previous.durationMinutes += road.durationMinutes;
      } else {
        segments.push({ ...road });
      }
      return segments;
    }, []).map((road) => ({
      ...road,
      distanceKm: Math.round(road.distanceKm * 100) / 100,
      durationMinutes: Math.round(road.durationMinutes),
    }));

    return {
      reachable: true,
      algorithm: "Dijkstra",
      source: "OpenStreetMap road graph",
      distanceKm: Math.round(distanceKm * 100) / 100,
      durationMinutes: Math.round(durationMinutes),
      coordinates,
      pathNodes: result.path,
      roads,
    };
  } catch (error) {
    if (!corridor.osrmRoute) throw error;
    return {
      reachable: true,
      fallback: true,
      roadFallback: true,
      algorithm: "OSRM driving route",
      source: "OSRM road geometry",
      warning: `The Dijkstra road graph was unavailable (${error.message}); showing the OSRM driving route.`,
      ...corridor.osrmRoute,
      pathNodes: [],
      roads: [],
    };
  }
}

function createHaversineFallback(origin, destination, reason) {
  const distanceKm = haversineKm(origin, destination);
  return {
    reachable: true,
    fallback: true,
    algorithm: "Haversine estimate",
    source: "Local straight-line fallback (not a road route)",
    warning: `Road routing is unavailable: ${reason}`,
    distanceKm: Math.round(distanceKm * 100) / 100,
    durationMinutes: Math.round(distanceKm / 25 * 60),
    coordinates: interpolateLine(origin, destination),
    pathNodes: [],
    roads: [],
  };
}

export async function calculateDijkstraRoute(originValue, destinationValue) {
  const origin = toCoordinate(originValue, "origin");
  const destination = toCoordinate(destinationValue, "destination");
  const cacheKey = [...origin, ...destination].map((coordinate) => coordinate.toFixed(5)).join(":");
  const now = Date.now();
  const cached = routeCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.route;
  if (cached) routeCache.delete(cacheKey);
  const pending = inFlightRoutes.get(cacheKey);
  if (pending) return pending;

  const routePromise = (async () => {
    let route;
    try {
      route = await calculateRoadRoute(origin, destination);
    } catch (error) {
      route = createHaversineFallback(origin, destination, error.message);
    }
    routeCache.set(cacheKey, {
      route,
      expiresAt: Date.now() + (route.fallback ? 60_000 : 5 * 60_000),
    });
    if (routeCache.size > 100) routeCache.delete(routeCache.keys().next().value);
    return route;
  })();
  inFlightRoutes.set(cacheKey, routePromise);
  try {
    return await routePromise;
  } finally {
    if (inFlightRoutes.get(cacheKey) === routePromise) inFlightRoutes.delete(cacheKey);
  }
}

export async function calculateDijkstraRoutes(origin, destinations = []) {
  if (!Array.isArray(destinations)) throw new Error("destinations must be an array.");
  const results = [];
  for (const station of destinations) {
    try {
      const route = await calculateDijkstraRoute(origin, station);
      results.push({ station, reachable: true, ...route });
    } catch (error) {
      results.push({ station, reachable: false, distanceKm: null, durationMinutes: null, coordinates: [], error: error.message });
    }
  }
  return results;
}
