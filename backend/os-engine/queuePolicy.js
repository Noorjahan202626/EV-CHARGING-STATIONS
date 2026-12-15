/**
 * E3 queue policy: fault-displaced reservations first, then earliest join,
 * then 2W before 3W before 4W. Other category ranks follow those groups.
 */
export function queueDisplacementOrderSql(alias = "wq") {
  return `CASE WHEN ${alias}.reservation_id IS NOT NULL THEN 0 ELSE 1 END`;
}

export function queueCategoryOrderSql(alias = "vc") {
  return `CASE UPPER(${alias}.code)
    WHEN '2W' THEN 1
    WHEN '3W' THEN 2
    WHEN '4W' THEN 3
    ELSE 4
  END`;
}

export function queueCategoryOrder(code) {
  switch (String(code || "").toUpperCase()) {
    case "2W": return 1;
    case "3W": return 2;
    case "4W": return 3;
    default: return 4;
  }
}
