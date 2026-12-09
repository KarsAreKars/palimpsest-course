/** Minimal ZIP container support (pure Node, no dependencies).
 *  .hpub is a renamed ZIP. We need: listing + extraction of stored and
 *  deflated entries (reading), and stored-entry archives (writing, for the
 *  synthetic test fixture). CRC-32 is implemented locally. */

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

/** List entries: [{ name, compressedSize, size, method, offset }] */
function listZip(buffer) {
  if (buffer.length < 22) throw new Error("Not a ZIP archive (too small)");
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65536); i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a ZIP archive (end of central directory not found)");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIG) throw new Error("Corrupt ZIP central directory");
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    entries.push({ name, method, compressedSize, size, offset: localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Extract one entry as a Buffer. Throws on unsupported method or bad CRC. */
function extractEntry(buffer, entry) {
  const offset = entry.offset;
  if (buffer.readUInt32LE(offset) !== LOCAL_SIG) throw new Error(`Corrupt ZIP local header for ${entry.name}`);
  const nameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + nameLength + extraLength;
  const compressed = buffer.subarray(dataStart, dataStart + entry.compressedSize);
  let data;
  if (entry.method === 0) data = Buffer.from(compressed);
  else if (entry.method === 8) {
    const zlib = require("node:zlib");
    data = zlib.inflateRawSync(compressed, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    if (data.length < entry.size) data = zlib.inflateRawSync(compressed);
  } else throw new Error(`Unsupported ZIP compression method ${entry.method} for ${entry.name}`);
  if (data.length !== entry.size) throw new Error(`Size mismatch for ${entry.name}: got ${data.length}, expected ${entry.size}`);
  if (crc32(data) !== buffer.readUInt32LE(offset + 14)) throw new Error(`CRC mismatch for ${entry.name}`);
  return data;
}

/** Read a whole ZIP archive into { name: Buffer }. */
function readZip(buffer) {
  const out = Object.create(null);
  for (const entry of listZip(buffer)) out[entry.name] = extractEntry(buffer, entry);
  return out;
}

/** Write a ZIP archive from { name: Buffer } using stored entries (no compression). */
function writeZip(files) {
  const names = Object.keys(files);
  const chunks = [];
  const central = [];
  let offset = 0;
  const dosTime = 0x6000; // fixed timestamp keeps fixture output reproducible
  const dosDate = 0x5821;
  for (const name of names) {
    const data = files[name];
    const nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_SIG, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6); // no flags
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBytes, data);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(CENTRAL_SIG, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0, 8);
    record.writeUInt16LE(0, 10);
    record.writeUInt16LE(dosTime, 12);
    record.writeUInt16LE(dosDate, 14);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(nameBytes.length, 28);
    record.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([record, nameBytes]));
    offset += 30 + nameBytes.length + data.length;
  }
  const centralStart = offset;
  const centralBlock = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(names.length, 8);
  eocd.writeUInt16LE(names.length, 10);
  eocd.writeUInt32LE(centralBlock.length, 12);
  eocd.writeUInt32LE(centralStart, 16);
  return Buffer.concat([...chunks, centralBlock, eocd]);
}

module.exports = { readZip, writeZip, listZip, crc32 };
