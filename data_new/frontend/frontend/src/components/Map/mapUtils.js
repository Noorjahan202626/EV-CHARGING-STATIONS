// src/components/Map/mapUtils.js
import { haversineKmPoints } from "../../utils/geo";

export function haversineKm(from, to) {
    return haversineKmPoints(from, to);
}

/**
 * Simple formatter for UI display.
 * @param {number} km
 * @returns {string}
 */
export function fmtDistance(km) {
    if (km < 1) return `${(km * 1000).toFixed(0)} m`;
    return `${km.toFixed(2)} km`;
}