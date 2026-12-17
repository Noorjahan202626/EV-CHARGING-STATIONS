export function rankStationsByCompatibilityAndDistance(stations, vehicleConnectorIds = [], vehicleConnectorCodes = [], prioritizeCompatibility = false) {
  const ids = new Set(vehicleConnectorIds.map(Number));
  const codes = new Set(vehicleConnectorCodes.map((value) => String(value).toUpperCase().replace(/[^A-Z0-9]/g, "")));
  return [...stations].map((station) => {
    const connectors = station.connectors || station.connectorTypes || [];
    const compatible = [...ids, ...codes].length > 0 && connectors.some((connector) => {
      const values = typeof connector === "object" && connector !== null
        ? [connector.id, connector.connector_type_id, connector.type_id, connector.code]
        : [connector];
      return values.some((value) => ids.has(Number(value)) || codes.has(String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")));
    });
    const hasVehicleDetails = ids.size > 0 || codes.size > 0;
    const compatibilityReason = !hasVehicleDetails
      ? "Vehicle connector details unavailable"
      : compatible
        ? "Matching connector available"
        : connectors.length ? "No matching connector" : "Station connector details unavailable";
    return { ...station, vehicleCompatible: compatible, vehicleCompatibilityReason: compatibilityReason };
  }).sort((a, b) => {
    if (prioritizeCompatibility && a.vehicleCompatible !== b.vehicleCompatible) return a.vehicleCompatible ? -1 : 1;
    const distanceA = Number(a.distanceKm ?? a.distance_km ?? a.distance ?? Infinity);
    const distanceB = Number(b.distanceKm ?? b.distance_km ?? b.distance ?? Infinity);
    return distanceA - distanceB;
  });
}
