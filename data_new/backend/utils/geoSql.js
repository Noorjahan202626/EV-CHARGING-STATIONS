export function haversineSql(latParam, lngParam, latCol = "s.latitude", lngCol = "s.longitude") {
  return `6371 * 2 * ASIN(SQRT(LEAST(1, POWER(SIN(RADIANS(${latParam} - ${latCol})/2),2) + COS(RADIANS(${latParam}))*COS(RADIANS(${latCol}))*POWER(SIN(RADIANS(${lngParam} - ${lngCol})/2),2))))`;
}
