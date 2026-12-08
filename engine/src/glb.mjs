// Low-level GLB container helpers: parsing, structural checks, output paths.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fail } from './events.mjs';

/** Extensions that make a GLB unreadable for tools without the matching decoder. */
export const COMPRESSION_EXTENSIONS = [
  'EXT_meshopt_compression',
  'KHR_mesh_quantization',
  'KHR_draco_mesh_compression',
];

const MAGIC_GLTF = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

/** Parses the GLB header and chunks without decoding any geometry. */
export function readGlbRaw(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20) fail('file too short to be a GLB');
  if (dv.getUint32(0, true) !== MAGIC_GLTF) fail('missing "glTF" magic: not a GLB file');
  const version = dv.getUint32(4, true);
  const total = dv.getUint32(8, true);
  if (version !== 2) fail(`unsupported GLB version ${version}`);
  if (total !== bytes.byteLength) fail(`declared length ${total} ≠ file size ${bytes.byteLength}`);
  let offset = 12;
  let json = null;
  let binLength = 0;
  while (offset < total) {
    const length = dv.getUint32(offset, true);
    const type = dv.getUint32(offset + 4, true);
    if (offset + 8 + length > total) fail('chunk extends past the end of the file');
    if (type === CHUNK_JSON) {
      json = JSON.parse(Buffer.from(bytes.subarray(offset + 8, offset + 8 + length)).toString('utf8'));
    } else if (type === CHUNK_BIN) {
      binLength = length;
    }
    offset += 8 + length;
  }
  if (!json) fail('missing JSON chunk');
  return { json, binLength };
}

/** Compression extensions declared (used or required) by a glTF JSON document. */
export function compressionExtensions(json) {
  const used = new Set([...(json.extensionsUsed || []), ...(json.extensionsRequired || [])]);
  return COMPRESSION_EXTENSIONS.filter((e) => used.has(e));
}

/** Triangle count read from the JSON only (no geometry decoding). */
export function jsonTriangleCount(json) {
  let triangles = 0;
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives || []) {
      if ((prim.mode ?? 4) !== 4) continue;
      const accessor = json.accessors?.[prim.indices ?? prim.attributes?.POSITION];
      if (accessor) triangles += Math.floor(accessor.count / 3);
    }
  }
  return triangles;
}

/**
 * Structural problems that make simple GLB readers fail, for example the meshopt "fallback" buffer
 * without data, which produces "Invalid byteLength" errors in viewers without a meshopt decoder.
 */
export function structuralCheck(bytes) {
  const { json, binLength } = readGlbRaw(bytes);
  const problems = [];
  const buffers = json.buffers || [];
  buffers.forEach((buffer, i) => {
    if (buffer.uri === undefined) {
      if (i !== 0) problems.push(`buffer ${i} has no uri (only buffer 0 may live in the BIN chunk)`);
      else if (buffer.byteLength > binLength) {
        problems.push(`buffer 0 byteLength ${buffer.byteLength} > BIN chunk ${binLength}`);
      }
    }
    if (buffer.extensions && Object.keys(buffer.extensions).length) {
      problems.push(`buffer ${i} has extensions ${Object.keys(buffer.extensions)}`);
    }
  });
  (json.bufferViews || []).forEach((view, i) => {
    const buffer = buffers[view.buffer];
    if (!buffer) problems.push(`bufferView ${i} points to a missing buffer`);
    else if ((view.byteOffset || 0) + view.byteLength > buffer.byteLength) {
      problems.push(`bufferView ${i} extends past its buffer`);
    }
    if (view.extensions && Object.keys(view.extensions).length) {
      problems.push(`bufferView ${i} has extensions ${Object.keys(view.extensions)}`);
    }
  });
  for (const ext of compressionExtensions(json)) problems.push(`still uses ${ext}`);
  return { json, problems };
}

export const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/**
 * Reserves `dir/base.glb` (or `_2`, `_3`… if taken) by creating `<name>.glb.partial` with an exclusive
 * open, so parallel engines can never pick the same name. Skips names where either the `.glb` or its
 * `.partial` exists. Returns the output path, the temporary path and the open file descriptor.
 */
export function reserveOutput(dir, base) {
  for (let n = 1; ; n++) {
    const out = path.join(dir, n === 1 ? `${base}.glb` : `${base}_${n}.glb`);
    if (fs.existsSync(out)) continue;
    const tmp = `${out}.partial`;
    let fd;
    try {
      fd = fs.openSync(tmp, 'wx');
    } catch (e) {
      if (e.code === 'EEXIST') continue;
      throw e;
    }
    // another engine may have finished `out` between the check above and the open
    if (fs.existsSync(out)) {
      fs.closeSync(fd);
      fs.rmSync(tmp, { force: true });
      continue;
    }
    return { out, tmp, fd };
  }
}

/** Input file name without extension and without suffixes added by previous runs. */
export function baseName(input) {
  return path
    .basename(input, path.extname(input))
    .replace(/_meshopt$/i, '')
    .replace(/_(reduced-\d+k|print-[\d.]+mm)(_\d+)?$/i, '');
}

// Filesystems without hard links (FAT/exFAT, some network shares): fall back to a checked rename.
const NO_HARD_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

function syncDirectory(dir) {
  try {
    const fd = fs.openSync(dir, 'r');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // not supported everywhere (e.g. Windows); the file itself is already synced
  }
}

/**
 * Atomic write with read-back verification. Reserves `dir/base.glb` (see `reserveOutput`), writes
 * `<out>.partial`, fsyncs it, re-reads it, compares the SHA-256 and only then moves it into place,
 * never overwriting an existing file. `onTemp` receives the temporary path right after the reservation
 * (for cleanup on cancel). Returns the output path. On macOS fsync does not flush the drive's own cache
 * (Node does not expose F_FULLFSYNC), so this guards against crashes, not against every power loss.
 */
export function writeVerified(dir, base, bytes, onTemp) {
  const { out, tmp, fd } = reserveOutput(dir, base);
  onTemp?.(tmp);
  const taken = () => fail(`${path.basename(out)} appeared while writing; it was not overwritten`);
  try {
    try {
      let offset = 0;
      while (offset < bytes.byteLength) offset += fs.writeSync(fd, bytes, offset, bytes.byteLength - offset);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (sha256(new Uint8Array(fs.readFileSync(tmp))) !== sha256(bytes)) {
      fail('the file written to disk does not match');
    }
    try {
      fs.linkSync(tmp, out);
    } catch (e) {
      if (e.code === 'EEXIST') taken();
      if (!NO_HARD_LINKS.has(e.code)) throw e;
      if (fs.existsSync(out)) taken();
      fs.renameSync(tmp, out);
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  syncDirectory(dir);
  return out;
}
