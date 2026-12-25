const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

// Keep the last complete value at its original path until replacement succeeds.
function writeAtomicFile(destination, content, { beforeReplace, retrySync = true } = {}) {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  const temporary = destination + "." + randomUUID() + ".tmp";
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const fd = fs.openSync(temporary, "wx", 0o600);
  let committed = false;
  try {
    try {
      fs.writeFileSync(fd, bytes);
      if (fs.fstatSync(fd).size !== bytes.length) throw new Error("Incomplete file write");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    for (let attempt = 0; ; attempt++) {
      // Recheck ownership after flushing the temporary file, just before replacement.
      beforeReplace?.();
      try {
        fs.renameSync(temporary, destination);
        committed = true;
        return;
      } catch (error) {
        if (!retrySync || attempt >= 2 || !["EACCES", "EBUSY", "EPERM"].includes(error.code)) throw error;
        // Brief antivirus contention on Windows. Bound the synchronous delay to 60 ms.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
      }
    }
  } finally {
    if (!committed) fs.rmSync(temporary, { force: true });
  }
}

module.exports = { writeAtomicFile };
