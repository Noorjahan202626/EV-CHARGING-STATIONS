import { pool } from "../db.js";
import { createOsEngineRouter } from "../os-engine/apiRouter.js";

export default createOsEngineRouter({ pool });
