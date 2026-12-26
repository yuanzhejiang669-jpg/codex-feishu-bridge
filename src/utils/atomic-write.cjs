const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const delays = [25, 50, 100, 200, 300, 400, 500, 750];
const transient = new Set(["EACCES", "EBUSY", "EPERM"]);
const pause = new Int32Array(new SharedArrayBuffer(4));

// Retry only replacement of a flushed, same-directory temporary file.
// Never unlink the destination or resubmit an operation to the CLI.
function renameWithRetrySync(source, destination, beforeReplace) {
  for (let index = 0; ; index++) {
    try {
      beforeReplace?.();
      fs.renameSync(source, destination);
      return;
    } catch (error) {
      if (!transient.has(error.code) || index >= delays.length) throw error;
      Atomics.wait(pause, 0, 0, delays[index]);
    }
  }
}

function writeAtomic(file, text, mode = 0o600, beforeReplace) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, "." + path.basename(file) + "." + process.pid + "." + randomUUID() + ".tmp");
  const fd = fs.openSync(tmp, "wx", mode);
  let installed = false;
  try {
    try {
      fs.writeFileSync(fd, text, "utf8");
      if (fs.fstatSync(fd).size !== Buffer.byteLength(text)) throw new Error("Incomplete file write");
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    renameWithRetrySync(tmp, file, beforeReplace);
    installed = true;
  } finally {
    if (!installed) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
  }
}
module.exports = { writeAtomic, renameWithRetrySync };
