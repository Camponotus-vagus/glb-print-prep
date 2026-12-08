// Content equivalence between the original (decoded) document and the repaired one.

import { fail, tick } from './events.mjs';
import { sha256 } from './glb.mjs';

function primitiveList(doc) {
  const out = [];
  doc
    .getRoot()
    .listMeshes()
    .forEach((mesh, mi) => {
      mesh.listPrimitives().forEach((p, pi) => {
        out.push({ id: `mesh ${mi} "${mesh.getName()}" primitive ${pi}`, p });
      });
    });
  return out;
}

function counts(root) {
  return {
    nodes: root.listNodes().length,
    meshes: root.listMeshes().length,
    materials: root.listMaterials().length,
    textures: root.listTextures().length,
    animations: root.listAnimations().length,
    skins: root.listSkins().length,
  };
}

const sameNumbers = (a, b, tol = 1e-6) =>
  a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol * Math.max(1, Math.abs(v)));

function materialParameters(m) {
  return {
    baseColorFactor: m.getBaseColorFactor(),
    emissiveFactor: m.getEmissiveFactor(),
    metallicFactor: [m.getMetallicFactor()],
    roughnessFactor: [m.getRoughnessFactor()],
    alphaCutoff: [m.getAlphaCutoff()],
    normalScale: [m.getNormalScale()],
    occlusionStrength: [m.getOcclusionStrength()],
  };
}

/** Material parameters, skins and animation structure; returns accessor pairs to compare by value. */
function compareStructure(ro, rf) {
  const pairs = [];
  const materialsFixed = rf.listMaterials();
  ro.listMaterials().forEach((m, i) => {
    const n = materialsFixed[i];
    const id = `material ${i} "${m.getName()}"`;
    if (m.getName() !== n.getName()) fail(`${id}: name differs`);
    if (m.getAlphaMode() !== n.getAlphaMode()) fail(`${id}: alpha mode ${m.getAlphaMode()} ≠ ${n.getAlphaMode()}`);
    if (m.getDoubleSided() !== n.getDoubleSided()) fail(`${id}: double sided differs`);
    const pf = materialParameters(n);
    for (const [key, value] of Object.entries(materialParameters(m))) {
      if (!sameNumbers(value, pf[key])) fail(`${id}: ${key} ${value} ≠ ${pf[key]}`);
    }
  });

  const nodeIndex = (root) => {
    const map = new Map(root.listNodes().map((n, i) => [n, i]));
    return (n) => (n ? map.get(n) : -1);
  };
  const io = nodeIndex(ro);
  const iff = nodeIndex(rf);

  const skinsFixed = rf.listSkins();
  ro.listSkins().forEach((s, i) => {
    const t = skinsFixed[i];
    const id = `skin ${i} "${s.getName()}"`;
    const ja = s.listJoints().map(io).join(',');
    const jb = t.listJoints().map(iff).join(',');
    if (ja !== jb) fail(`${id}: joints ${ja} ≠ ${jb}`);
    if (io(s.getSkeleton()) !== iff(t.getSkeleton())) fail(`${id}: skeleton root differs`);
    const a = s.getInverseBindMatrices();
    const b = t.getInverseBindMatrices();
    if (a || b) pairs.push([a, b, `${id} inverse bind matrices`, 1e-5]);
  });

  const animationsFixed = rf.listAnimations();
  ro.listAnimations().forEach((anim, i) => {
    const other = animationsFixed[i];
    const id = `animation ${i} "${anim.getName()}"`;
    const ca = anim.listChannels();
    const cb = other.listChannels();
    if (ca.length !== cb.length) fail(`${id}: channels ${ca.length} ≠ ${cb.length}`);
    const sa = anim.listSamplers();
    const sb = other.listSamplers();
    if (sa.length !== sb.length) fail(`${id}: samplers ${sa.length} ≠ ${sb.length}`);
    ca.forEach((c, k) => {
      const d = cb[k];
      if (c.getTargetPath() !== d.getTargetPath() || io(c.getTargetNode()) !== iff(d.getTargetNode())) {
        fail(`${id} channel ${k}: target differs`);
      }
      if (sa.indexOf(c.getSampler()) !== sb.indexOf(d.getSampler())) fail(`${id} channel ${k}: sampler differs`);
    });
    sa.forEach((s, k) => {
      const t = sb[k];
      if (s.getInterpolation() !== t.getInterpolation()) fail(`${id} sampler ${k}: interpolation differs`);
      pairs.push([s.getInput(), t.getInput(), `${id} sampler ${k} input`, 1e-5]);
      pairs.push([s.getOutput(), t.getOutput(), `${id} sampler ${k} output`, 1e-5]);
    });
  });
  return pairs;
}

/**
 * Verifies that `fixed` holds the same content as `orig`: object counts, node world matrices,
 * every vertex attribute and morph target element by element (tolerance 1e-5, indices exact),
 * material assignment and parameters, skins, animations and texture bytes (SHA-256).
 * Throws on the first difference; returns statistics otherwise.
 */
export async function compareDocuments(orig, fixed, onProgress) {
  const ro = orig.getRoot();
  const rf = fixed.getRoot();
  const co = counts(ro);
  const cf = counts(rf);
  for (const key of Object.keys(co)) if (co[key] !== cf[key]) fail(`${key} count: ${co[key]} ≠ ${cf[key]}`);

  const worldFixed = rf.listNodes().map((n) => n.getWorldMatrix());
  ro.listNodes().forEach((node, i) => {
    node.getWorldMatrix().forEach((v, k) => {
      if (Math.abs(v - worldFixed[i][k]) > 1e-5 * Math.max(1, Math.abs(v))) fail(`node ${i} matrix differs`);
    });
  });

  const po = primitiveList(orig);
  const pf = primitiveList(fixed);
  if (po.length !== pf.length) fail(`primitives: ${po.length} ≠ ${pf.length}`);

  const meshesFixed = rf.listMeshes();
  ro.listMeshes().forEach((m, i) => {
    if (!sameNumbers(m.getWeights(), meshesFixed[i].getWeights())) fail(`mesh ${i} "${m.getName()}": weights differ`);
  });
  rf.listNodes().forEach((n, i) => {
    if (!sameNumbers(ro.listNodes()[i].getWeights(), n.getWeights())) fail(`node ${i}: morph weights differ`);
  });

  const pairs = compareStructure(ro, rf);
  po.forEach(({ id, p }, i) => {
    const q = pf[i].p;
    if (p.getMode() !== q.getMode()) fail(`${id}: draw mode differs`);
    const sa = p.listSemantics().sort().join(',');
    const sb = q.listSemantics().sort().join(',');
    if (sa !== sb) fail(`${id}: attributes ${sa} ≠ ${sb}`);
    if (ro.listMaterials().indexOf(p.getMaterial()) !== rf.listMaterials().indexOf(q.getMaterial())) {
      fail(`${id}: material differs`);
    }
    for (const s of p.listSemantics()) pairs.push([p.getAttribute(s), q.getAttribute(s), `${id} ${s}`, 1e-5]);
    if (p.getIndices() || q.getIndices()) pairs.push([p.getIndices(), q.getIndices(), `${id} indices`, 0]);
    const ta = p.listTargets();
    const tb = q.listTargets();
    if (ta.length !== tb.length) fail(`${id}: morph targets ${ta.length} ≠ ${tb.length}`);
    ta.forEach((t, k) => {
      const u = tb[k];
      const ma = t.listSemantics().sort().join(',');
      const mb = u.listSemantics().sort().join(',');
      if (ma !== mb) fail(`${id} morph target ${k}: attributes ${ma} ≠ ${mb}`);
      for (const s of t.listSemantics()) {
        pairs.push([t.getAttribute(s), u.getAttribute(s), `${id} morph target ${k} ${s}`, 1e-5]);
      }
    });
  });

  const totalWork = pairs.reduce((s, [a]) => s + (a?.getCount() || 0), 0) || 1;
  let done = 0;
  let maxErr = 0;
  let lastYield = performance.now();
  for (const [a, b, label, tol] of pairs) {
    if (!a || !b) fail(`${label}: present in only one of the two files`);
    if (a.getCount() !== b.getCount()) fail(`${label}: count ${a.getCount()} ≠ ${b.getCount()}`);
    if (a.getElementSize() !== b.getElementSize()) fail(`${label}: type ${a.getType()} ≠ ${b.getType()}`);
    const ea = [];
    const eb = [];
    let err = 0;
    for (let i = 0, n = a.getCount(); i < n; i++) {
      a.getElement(i, ea);
      b.getElement(i, eb);
      for (let k = 0; k < ea.length; k++) {
        const d = Math.abs(ea[k] - eb[k]);
        if (d > err) err = d;
      }
      if ((i & 0x3fff) === 0 && performance.now() - lastYield > 100) {
        onProgress?.((done + i) / totalWork);
        await tick();
        lastYield = performance.now();
      }
    }
    if (err > tol) fail(`${label}: max difference ${err} exceeds tolerance ${tol}`);
    if (err > maxErr) maxErr = err;
    done += a.getCount();
  }

  ro.listTextures().forEach((t, i) => {
    const a = t.getImage();
    const b = rf.listTextures()[i].getImage();
    if (!a || !b || sha256(a) !== sha256(b)) fail(`texture ${i} "${t.getName()}" differs`);
  });

  let verts = 0;
  let tris = 0;
  let points = 0;
  for (const { p } of po) {
    verts += p.getAttribute('POSITION')?.getCount() || 0;
    const n = p.getIndices()?.getCount() ?? p.getAttribute('POSITION')?.getCount() ?? 0;
    if (p.getMode() === 4) tris += n / 3;
    else if (p.getMode() === 0) points += n;
  }
  return { ...co, primitives: po.length, verts, tris: Math.round(tris), points, maxErr };
}
