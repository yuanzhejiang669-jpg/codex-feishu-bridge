import { constants } from "node:buffer";

// The extension sends masked UTF-8 JSON messages. Network chunks, WebSocket
// fragments and Unicode character boundaries are independent.
export function extensionFrames(socket, close) {
  const header = Buffer.alloc(14);
  let used = 0, need = 2, frame = null;
  let open = false, total = 0, chunks = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });

  function readHeader() {
    const fin = Boolean(header[0] & 128);
    const opcode = header[0] & 15;
    const tag = header[1] & 127;
    if ((header[0] & 112) || !(header[1] & 128)) throw Error("Invalid client frame flags");
    if (![0, 1, 8, 9, 10].includes(opcode)) throw Error("Expected a text message or control frame");
    if (opcode >= 8 && (!fin || tag > 125)) throw Error("Invalid WebSocket control frame");
    if (opcode === 0 && !open) throw Error("Unexpected continuation frame");
    if (opcode === 1 && open) throw Error("Missing final continuation frame");
    const length = tag === 127 ? Number(header.readBigUInt64BE(2)) : tag === 126 ? header.readUInt16BE(2) : tag;
    if ((tag === 127 && length < 65536) || (tag === 126 && length < 126)) throw Error("Invalid frame length");
    if (opcode < 8 && total + length > constants.MAX_STRING_LENGTH) throw Error("JSON result exceeds the Node string limit");
    if (opcode === 1) open = true;
    return { opcode, fin, length, received: 0, mask: header.subarray(need - 4, need), control: [] };
  }

  return function* read(chunk) {
    let offset = 0;
    while (offset < chunk.length) {
      if (!frame) {
        const count = Math.min(need - used, chunk.length - offset);
        chunk.copy(header, used, offset, offset + count);
        used += count;
        offset += count;
        if (used < need) break;
        if (need === 2) {
          const size = header[1] & 127;
          need = 6 + (size === 126 ? 2 : size === 127 ? 8 : 0);
          continue;
        }
        frame = readHeader();
      }
      const count = Math.min(frame.length - frame.received, chunk.length - offset);
      if (count) {
        const data = Buffer.from(chunk.subarray(offset, offset + count));
        for (let i = 0; i < count; i++) data[i] ^= frame.mask[(frame.received + i) % 4];
        if (frame.opcode < 8) { chunks.push(data); total += count; }
        else frame.control.push(data);
        offset += count;
        frame.received += count;
      }
      if (frame.received < frame.length) break;
      const { opcode, fin, control, length } = frame;
      frame = null;
      used = 0;
      need = 2;
      if (opcode === 8) { close(socket); return; }
      if (opcode === 9) socket.write(Buffer.concat([Buffer.from([138, length]), ...control]));
      if (opcode < 8 && fin) {
        const message = decoder.decode(Buffer.concat(chunks, total));
        chunks = [];
        total = 0;
        open = false;
        yield message;
      }
    }
  };
}
