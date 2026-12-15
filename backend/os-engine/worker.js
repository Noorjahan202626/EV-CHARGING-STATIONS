import { parentPort } from "node:worker_threads";

parentPort.on("message", ({ id, workUnits, seed }) => {
  try {
    let checksum = seed >>> 0;
    for (let index = 0; index < workUnits; index += 1) {
      checksum = (Math.imul(checksum ^ index, 1_664_525) + 1_013_904_223) >>> 0;
    }
    parentPort.postMessage({ id, ok: true, result: { checksum, processedUnits: workUnits } });
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: error.message });
  }
});
