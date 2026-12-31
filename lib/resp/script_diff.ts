// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const RESP_FIDS_FILE = path.join(__dirname, 'resp_fids.json');

// Strings that matter to login / hello / simulation payloads. Hook names containing "::" are
// flagged automatically; this list keeps the other recurring JSON keys visible in the summary.
const NOTABLE_ATOMS = new Set([
  'LoginMessage::encode',
  'ClientHelloMessage::encode',
  'someBytesField',
  'modificationIds',
  'setLicense',
  'features',
  'timestamp',
  'detonations',
  'buildings',
]);

let _respFids = null;
function respFidSet(file = RESP_FIDS_FILE) {
  if (_respFids && file === RESP_FIDS_FILE) return _respFids;
  let fids = new Set();
  let meta = { sourceHash: null, entry: {}, root: null, init: null };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    fids = new Set((raw.fids || []).map(Number).filter(Number.isInteger));
    if (Array.isArray(raw.entry)) for (const x of raw.entry) fids.add(Number(x));
    else if (raw.entry && typeof raw.entry === 'object') for (const x of Object.values(raw.entry)) fids.add(Number(x));
    for (const key of ['root', 'init']) if (Number.isInteger(raw[key])) fids.add(raw[key]);
    meta = { sourceHash: raw.sourceHash || null, entry: raw.entry || {}, root: raw.root ?? null, init: raw.init ?? null };
  } catch {
    // Missing metadata only weakens scope classification; the diff itself still works.
  }
  const out = { fids, meta };
  if (file === RESP_FIDS_FILE) _respFids = out;
  return out;
}

function isNotableAtom(atom) {
  if (typeof atom !== 'string') return false;
  if (NOTABLE_ATOMS.has(atom)) return true;
  if (atom.includes('::')) return true;
  return /^(LoginMessage|ClientHelloMessage|ServerHelloMessage|LoginFailedMessage|SomeBytes|modificationIds|setLicense)$/.test(atom);
}

function functionFieldsChanged(oldFunc, newFunc) {
  const fields = [];
  const signatureKeys = [
    'name',
    'flags',
    'js_mode',
    'arg_count',
    'var_count',
    'defined_arg_count',
    'stack_size',
    'closure_var_count',
    'cpool_count',
    'vardefs',
    'closure_vars',
  ];
  for (const key of signatureKeys) {
    if (!isDeepStrictEqual(oldFunc[key], newFunc[key])) {
      fields.push(key === 'name' ? 'name' : 'signature');
      break;
    }
  }
  if (oldFunc.bc !== newFunc.bc) fields.push('bc');
  if (!isDeepStrictEqual(oldFunc.cpool, newFunc.cpool)) fields.push('cpool');
  return fields;
}

function diffScripts(oldData, newData, options: Record<string, any> = {}) {
  if (!oldData || !Array.isArray(oldData.funcs) || !Array.isArray(oldData.atoms)) throw new Error('old script data missing');
  if (!newData || !Array.isArray(newData.funcs) || !Array.isArray(newData.atoms)) throw new Error('new script data missing');

  const oldAtoms = oldData.atoms;
  const newAtoms = newData.atoms;
  const oldAtomSet = new Set(oldAtoms);
  const newAtomSet = new Set(newAtoms);
  const atomsAdded = newAtoms.filter((a) => !oldAtomSet.has(a));
  const atomsRemoved = oldAtoms.filter((a) => !newAtomSet.has(a));
  const notableAdded = atomsAdded.filter(isNotableAtom);
  const notableRemoved = atomsRemoved.filter(isNotableAtom);

  const oldFuncs = oldData.funcs;
  const newFuncs = newData.funcs;
  const common = Math.min(oldFuncs.length, newFuncs.length);
  const respSet = options.respFids ? new Set(options.respFids) : respFidSet().fids;

  const changed = [];
  for (let fid = 0; fid < common; fid++) {
    const fields = functionFieldsChanged(oldFuncs[fid], newFuncs[fid]);
    if (fields.length) {
      changed.push({
        fid,
        name: newFuncs[fid].name || oldFuncs[fid].name || null,
        fields,
        respRelated: respSet.has(fid),
      });
    }
  }
  const added = [];
  for (let fid = common; fid < newFuncs.length; fid++) {
    added.push({ fid, name: newFuncs[fid].name || null, respRelated: respSet.has(fid) });
  }
  const removed = [];
  for (let fid = common; fid < oldFuncs.length; fid++) {
    removed.push({ fid, name: oldFuncs[fid].name || null, respRelated: respSet.has(fid) });
  }

  const respChanges = [];
  for (const row of changed) {
    if (row.respRelated) respChanges.push({ fid: row.fid, name: row.name, kind: 'changed', fields: row.fields });
  }
  for (const row of removed) {
    if (row.respRelated) respChanges.push({ fid: row.fid, name: row.name, kind: 'removed', fields: [] });
  }
  for (const row of added) {
    if (row.respRelated) respChanges.push({ fid: row.fid, name: row.name, kind: 'added', fields: [] });
  }
  if (oldData.root !== newData.root) {
    respChanges.push({
      fid: newData.root ?? null,
      name: newFuncs[newData.root]?.name || null,
      kind: 'root-moved',
      fields: ['root'],
    });
  }
  const respChanged = respChanges.length > 0;

  const diff = {
    atoms: {
      countOld: oldAtoms.length,
      countNew: newAtoms.length,
      added: atomsAdded,
      removed: atomsRemoved,
      notableAdded,
      notableRemoved,
    },
    functions: {
      countOld: oldFuncs.length,
      countNew: newFuncs.length,
      changed,
      added,
      removed,
      respChanged: changed.filter((row) => row.respRelated),
      otherChanged: changed.filter((row) => !row.respRelated),
    },
    root: { old: oldData.root ?? null, new: newData.root ?? null },
    respChanged,
    respChanges,
  };
  diff.summary = summarizeDiff(diff);
  return diff;
}

function summarizeDiff(diff) {
  const parts = [];
  if (diff.respChanged) {
    const items = diff.respChanges
      .slice(0, 4)
      .map((row) => {
        const label = `fid ${row.fid}${row.name ? ' ' + row.name : ''}`;
        if (row.kind === 'changed') return `${label}: ${row.fields.join('+')}`;
        if (row.kind === 'removed') return `${label} removed`;
        if (row.kind === 'added') return `${label} added`;
        return `${label}: ${row.kind}`;
      });
    const more = diff.respChanges.length > 4 ? `, +${diff.respChanges.length - 4} more` : '';
    parts.push(`resp logic changed (${items.join(', ')}${more})`);
  } else {
    parts.push('resp logic unchanged');
  }

  const other = [];
  const aAdd = diff.atoms.added.length;
  const aRem = diff.atoms.removed.length;
  if (aAdd || aRem) {
    const notable = [
      ...diff.atoms.notableRemoved.map((a) => `-${a}`),
      ...diff.atoms.notableAdded.map((a) => `+${a}`),
    ];
    let text = `atoms +${aAdd}/-${aRem}`;
    if (notable.length) text += ` (notable: ${notable.slice(0, 6).join(', ')}${notable.length > 6 ? ', ...' : ''})`;
    other.push(text);
  }
  const otherChanged = diff.functions.otherChanged || [];
  if (otherChanged.length) {
    const names = otherChanged
      .slice(0, 4)
      .map((row) => `${row.fid}${row.name ? ':' + row.name : ''}:${row.fields.join('+')}`);
    other.push(`functions changed ${otherChanged.length} (${names.join(', ')}${otherChanged.length > 4 ? ', ...' : ''})`);
  }
  if (diff.functions.added.length) {
    const names = diff.functions.added
      .slice(0, 4)
      .map((row) => `${row.fid}${row.name ? ':' + row.name : ''}`);
    other.push(`functions added ${diff.functions.added.length} (${names.join(', ')}${diff.functions.added.length > 4 ? ', ...' : ''})`);
  }
  if (diff.functions.removed.length) {
    const names = diff.functions.removed
      .slice(0, 4)
      .map((row) => `${row.fid}${row.name ? ':' + row.name : ''}`);
    other.push(`functions removed ${diff.functions.removed.length} (${names.join(', ')}${diff.functions.removed.length > 4 ? ', ...' : ''})`);
  }
  if (other.length) {
    parts.push((diff.respChanged ? 'other changes: ' : 'other changes detected: ') + other.join('; '));
  } else if (!diff.respChanged) {
    parts.push('no function/atom changes detected');
  }
  return parts.join('; ');
}

function buildDiffFile(diff, { vendoredHash = null, fetchedHash = null } = {}) {
  return {
    vendoredHash,
    fetchedHash,
    generatedAt: new Date().toISOString(),
    ...diff,
  };
}

module.exports = { RESP_FIDS_FILE, NOTABLE_ATOMS, respFidSet, isNotableAtom, diffScripts, summarizeDiff, buildDiffFile };
