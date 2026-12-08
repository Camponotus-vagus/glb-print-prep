import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { EngineError } from '../src/events.mjs';
import {
  baseName,
  compressionExtensions,
  jsonTriangleCount,
  readGlbRaw,
  reserveOutput,
  structuralCheck,
  writeVerified,
} from '../src/glb.mjs';
import { repairedBaseFor } from '../src/repair.mjs';
import { sphere, tempDir, writeMeshopt, writePlain } from './fixtures.mjs';

let dir;
let plain;
let compressed;
before(async () => {
  dir = tempDir();
  plain = await writePlain(path.join(dir, 'ball.glb'), sphere({ rings: 16, segments: 32 }));
  compressed = await writeMeshopt(path.join(dir, 'ball_meshopt.glb'), sphere({ rings: 16, segments: 32 }));
});

test('readGlbRaw parses the JSON chunk', () => {
  const { json } = readGlbRaw(new Uint8Array(fs.readFileSync(plain)));
  assert.equal(json.asset.version, '2.0');
  assert.equal(jsonTriangleCount(json), 2 * 32 * 15);
});

test('compression extensions are detected; a plain file has none', () => {
  const plainJson = readGlbRaw(new Uint8Array(fs.readFileSync(plain))).json;
  const meshoptJson = readGlbRaw(new Uint8Array(fs.readFileSync(compressed))).json;
  assert.deepEqual(compressionExtensions(plainJson), []);
  assert.ok(compressionExtensions(meshoptJson).includes('EXT_meshopt_compression'));
});

test('structuralCheck reports no problems for a plain GLB', () => {
  assert.deepEqual(structuralCheck(new Uint8Array(fs.readFileSync(plain))).problems, []);
});

test('garbage is rejected with an EngineError', () => {
  assert.throws(() => readGlbRaw(new TextEncoder().encode('definitely not a glb file')), EngineError);
});

test('baseName strips suffixes added by previous runs', () => {
  assert.equal(baseName('/x/model_meshopt.glb'), 'model');
  assert.equal(baseName('/x/model_print-32mm.glb'), 'model');
  assert.equal(baseName('/x/model_print-18.9mm_2.glb'), 'model');
  assert.equal(baseName('/x/model_reduced-300k.glb'), 'model');
  assert.equal(baseName('/x/model.glb'), 'model');
});

test('output names never overwrite existing files', () => {
  const reserve = (base) => {
    const r = reserveOutput(dir, base);
    fs.closeSync(r.fd);
    fs.rmSync(r.tmp);
    return r.out;
  };
  assert.equal(reserve('ball'), path.join(dir, 'ball_2.glb'));
  assert.equal(reserve('fresh'), path.join(dir, 'fresh.glb'));
  assert.equal(repairedBaseFor(path.join(dir, 'ball_meshopt.glb')), 'ball');
  assert.equal(repairedBaseFor(path.join(dir, 'other.glb')), 'other_fixed');
});

test('reserveOutput skips names whose .partial exists and reserves names exclusively', () => {
  fs.writeFileSync(path.join(dir, 'busy.glb.partial'), '');
  const first = reserveOutput(dir, 'busy');
  const second = reserveOutput(dir, 'busy');
  assert.equal(first.out, path.join(dir, 'busy_2.glb'));
  assert.equal(second.out, path.join(dir, 'busy_3.glb'));
  assert.ok(fs.existsSync(first.tmp) && fs.existsSync(second.tmp));
  for (const r of [first, second]) {
    fs.closeSync(r.fd);
    fs.rmSync(r.tmp);
  }
});

test('parallel engines writing the same name get distinct outputs', async () => {
  const glb = new URL('../src/glb.mjs', import.meta.url).href;
  const writers = Array.from({ length: 6 }, (_, i) => {
    const script = `import { writeVerified } from ${JSON.stringify(glb)};
      const bytes = new Uint8Array(1 << 20).fill(${i});
      process.stdout.write(writeVerified(process.argv[1], 'twin', bytes));`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, dir]);
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    return new Promise((resolve) => child.on('close', (code) => resolve({ code, out, i })));
  });
  const results = await Promise.all(writers);
  assert.ok(results.every((r) => r.code === 0));
  assert.equal(new Set(results.map((r) => r.out)).size, results.length);
  for (const { out, i } of results) assert.ok(new Uint8Array(fs.readFileSync(out)).every((b) => b === i));
});

test('writeVerified writes atomically and leaves no partial file', () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  let temp;
  const out = writeVerified(dir, 'written', bytes, (t) => {
    temp = t;
    assert.ok(fs.existsSync(t), 'the temporary file is reserved before it is announced');
  });
  assert.equal(out, path.join(dir, 'written.glb'));
  assert.equal(temp, `${out}.partial`);
  assert.deepEqual(new Uint8Array(fs.readFileSync(out)), bytes);
  assert.equal(fs.existsSync(temp), false);
});

test('writeVerified refuses to overwrite a file that appears while writing', () => {
  let out;
  assert.throws(
    () =>
      writeVerified(dir, 'race', new Uint8Array([9]), (t) => {
        out = t.slice(0, -'.partial'.length);
        fs.writeFileSync(out, 'someone else');
      }),
    /not overwritten/,
  );
  assert.equal(fs.readFileSync(out, 'utf8'), 'someone else');
  assert.equal(fs.existsSync(`${out}.partial`), false);
});
