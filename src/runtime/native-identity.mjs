import crypto from "node:crypto";
import fs from "node:fs";

// Ephemeral discriminator for live processes only. Never put these hashes,
// file names, input values or credentials in a persistent provider catalogue.
const salt = crypto.randomBytes(32);
export function processBinding(values, files = []) {
  const key = crypto.createHmac("sha256", salt);
  key.update(JSON.stringify(values));
  for (const file of new Set(files.filter(Boolean))) {
    key.update("\0" + file + "\0");
    try {
      const st = fs.statSync(file, { bigint: true });
      key.update([st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join("/"));
    } catch (error) {
      // Never reuse an unverifiable protected file. A missing optional
      // config has a stable identity until the user creates it.
      key.update(error.code === "ENOENT" ? "absent" : crypto.randomBytes(16));
    }
  }
  return key.digest("hex");
}
