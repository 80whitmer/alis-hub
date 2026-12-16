#!/usr/bin/env node
/**
 * Helper for the job-payload skill. Reads server/automation/templates.json (the single source of truth
 * the New Job page also uses), so it never goes stale.
 *
 *   node payload.js list                      one line per job type
 *   node payload.js describe <id>             fields: required?, type, default, enum, hint
 *   node payload.js skeleton <id> [k=v ...]   payload JSON with defaults + examples; k=v prefills (JSON values ok)
 *                                             prints MISSING required fields on stderr
 *   node payload.js validate <id> <file|->    checks required / type / enum / nested required; exit 1 on problems
 */
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', '..', '..', 'server', 'automation', 'templates.json');
const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const templates = raw.templates || raw;

function get(id) {
  const t = templates.find((x) => x.id === id);
  if (!t) { console.error(`Unknown job type "${id}". Try: ${templates.map((x) => x.id).join(', ')}`); process.exit(2); }
  return t;
}

const isEmpty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

function sample(schema) {
  if (!schema) return '';
  if (schema.default !== undefined) return schema.default;
  if (schema.type === 'object') {
    // Optional fields with no default are omitted so blank placeholders never reach the job.
    const o = {}, req = new Set(schema.required || []);
    for (const [k, s] of Object.entries(schema.properties || {})) if (req.has(k) || s.default !== undefined) o[k] = sample(s);
    return o;
  }
  if (schema.type === 'array') return [sample(schema.items)];
  if (schema.type === 'boolean') return false;
  if (schema.type === 'number' || schema.type === 'integer') return schema.minimum ?? 0;
  if (schema.enum) return schema.enum[0];
  return '';
}

// Returns a list of problem strings ('' placeholders and missing required fields count).
function check(schema, value, where = '') {
  const out = [];
  if (!schema) return out;
  const at = where || '(root)';
  if (schema.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return [`${at}: expected an object`];
    for (const r of schema.required || []) if (isEmpty(value[r])) out.push(`${where ? where + '.' : ''}${r}: required, missing`);
    for (const [k, s] of Object.entries(schema.properties || {})) if (!isEmpty(value[k])) out.push(...check(s, value[k], `${where ? where + '.' : ''}${k}`));
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) return [`${at}: expected an array`];
    if (schema.minItems && value.length < schema.minItems) out.push(`${at}: needs at least ${schema.minItems} item(s)`);
    value.forEach((v, i) => out.push(...check(schema.items, v, `${where}[${i}]`)));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string') out.push(`${at}: expected a string`);
    else if (schema.enum && !schema.enum.includes(value)) out.push(`${at}: "${value}" not one of ${schema.enum.join(' | ')}`);
    else if (schema.pattern && !new RegExp(schema.pattern).test(value)) out.push(`${at}: "${value}" does not match ${schema.pattern}`);
  } else if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') out.push(`${at}: expected true/false`);
  } else if (schema.type === 'number' || schema.type === 'integer') {
    if (typeof value !== 'number') out.push(`${at}: expected a number`);
    else if (schema.minimum !== undefined && value < schema.minimum) out.push(`${at}: below minimum ${schema.minimum}`);
    else if (schema.maximum !== undefined && value > schema.maximum) out.push(`${at}: above maximum ${schema.maximum}`);
  }
  return out;
}

const [, , cmd, id, ...rest] = process.argv;

if (cmd === 'list') {
  for (const t of templates) console.log(`${t.id.padEnd(30)} ${t.name}  [${t.category || ''}]`);
} else if (cmd === 'describe') {
  const t = get(id), s = t.inputSchema || {}, req = new Set(s.required || []);
  console.log(`${t.id} — ${t.name}\n${t.description || ''}\n`);
  for (const [k, p] of Object.entries(s.properties || {})) {
    const bits = [req.has(k) ? 'REQUIRED' : 'optional', p.type + (p.type === 'array' ? ` of ${p.items?.type || '?'}` : '')];
    if (p.default !== undefined) bits.push(`default ${JSON.stringify(p.default)}`);
    if (p.enum) bits.push(p.enum.join('|'));
    console.log(`- ${k} (${bits.join(', ')}): ${p.title || ''}${p.description ? ' — ' + p.description : ''}${p.examples ? ' e.g. ' + JSON.stringify(p.examples[0]) : ''}`);
    if (p.type === 'array' && p.items?.type === 'object') {
      const ir = new Set(p.items.required || []);
      for (const [ik, ip] of Object.entries(p.items.properties || {})) console.log(`    · ${ik} (${ir.has(ik) ? 'REQUIRED' : 'optional'}, ${ip.type}): ${ip.title || ''}`);
    }
  }
} else if (cmd === 'skeleton') {
  const t = get(id), s = t.inputSchema || {};
  const payload = sample(s);
  for (const kv of rest) {
    const i = kv.indexOf('=');
    if (i < 1) continue;
    const k = kv.slice(0, i), v = kv.slice(i + 1);
    let val = v; try { val = JSON.parse(v); } catch { /* plain string */ }
    payload[k] = val;
  }
  // Examples make better placeholders than empty strings for text fields the user hasn't given yet.
  const missing = check(s, payload).filter((m) => /required, missing/.test(m));
  console.log(JSON.stringify(payload, null, 2));
  if (missing.length) console.error(`\nMISSING required: ${missing.map((m) => m.split(':')[0]).join(', ')}`);
} else if (cmd === 'validate') {
  const t = get(id), file = rest[0];
  let payload;
  try { payload = JSON.parse(fs.readFileSync(file === '-' ? 0 : file, 'utf8')); } catch (e) { console.error(`Not valid JSON: ${e.message}`); process.exit(1); }
  const problems = check(t.inputSchema, payload);
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  console.log(`OK — payload fits "${t.id}"`);
} else {
  console.error('Usage: payload.js list | describe <id> | skeleton <id> [k=v ...] | validate <id> <file|->');
  process.exit(2);
}
