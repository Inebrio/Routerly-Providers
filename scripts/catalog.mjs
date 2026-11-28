#!/usr/bin/env node
// catalog.mjs — the bookkeeping of a manual catalog edit (README.md, "Updating the catalog"):
// edit -> checksum -> index.json -> validate. Prices are not looked up here: read the official
// pricing page (URLs in SCHEMA.md) and pass the value together with its URL.
//
// Every change lands in each distinct file of the `stable` and `next` channels that holds the
// provider (one file when both channels name the same file). All checks run before the first write;
// if a check fails after the write, the files are restored and nothing is kept.
//
// Subcommands:
//   node scripts/catalog.mjs current-file                                              # print the file the "stable" channel resolves to
//   node scripts/catalog.mjs set-price <provider> <modelId> <field> <value> --source <https URL>   # field: input|output|cache|cacheWrite
//   node scripts/catalog.mjs add-model <provider> <model.json> --source <https URL>    # prepend a model (newest-first); model.json = one ModelEntry object
//   node scripts/catalog.mjs deprecate <provider> <modelId>                           # set deprecated:true
//   node scripts/catalog.mjs add-provider <key> <endpoint>                            # append new provider key with empty models[]
//   node scripts/catalog.mjs sync-checksum [file]                                     # recompute sha256, patch index.json (checksum + updatedAt); defaults to the stable file
//
// --source is the https URL of the official page that states the value. set-price prints it, so it
// goes into the commit message; add-model also records it in capabilities-sources.json.

import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";

const ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const INDEX = "index.json";
const SOURCES = "capabilities-sources.json";
const UNATTENDED = "Unattended or scheduled run: stop here, do not edit, commit or push.";

const abs = (rel) => path.join(ROOT, rel);
const readText = (rel) => readFileSync(abs(rel), "utf8");
const readJSON = (rel) => JSON.parse(readText(rel));
const fmt = (data) => JSON.stringify(data, null, 2) + "\n";
const sha256 = (rel) => createHash("sha256").update(readFileSync(abs(rel))).digest("hex");
const nowISO = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
const today = () => nowISO().slice(0, 10);

function fail(msg) {
  console.error(`FAIL  ${msg}`);
  process.exit(1);
}

// The distinct files of the stable and next channels.
function channelFiles(index) {
  return [...new Set([index.channels?.stable, index.channels?.next].filter(Boolean))];
}

function loadChannelFiles() {
  return channelFiles(readJSON(INDEX)).map((file) => ({ file, data: readJSON(file) }));
}

// The --source option: required for every change to a value, and it must be an https URL.
function takeSource(args) {
  const i = args.indexOf("--source");
  if (i === -1) return { rest: args, source: undefined };
  return { rest: args.filter((_, j) => j !== i && j !== i + 1), source: args[i + 1] };
}

function requireSource(cmd, source) {
  if (!source) {
    console.error(`FAIL  ${cmd} needs --source <https URL of the official page that states the value>`);
    console.error(`      ${UNATTENDED}`);
    process.exit(1);
  }
  let url;
  try {
    url = new URL(source);
  } catch {
    fail(`--source "${source}" is not a URL`);
  }
  if (url.protocol !== "https:") fail(`--source must be an https URL: "${source}"`);
  return source;
}

function setChecksum(index, file) {
  if (!index.providers?.[file]) fail(`${file} not in index.json "providers" registry — add its entry first`);
  const before = index.providers[file].checksum.sha256;
  index.providers[file].checksum.sha256 = sha256(file);
  index.providers[file].updatedAt = nowISO();
  console.log(`ok    checksum ${file}`);
  console.log(`      ${before} -> ${index.providers[file].checksum.sha256}`);
}

function run(script, args) {
  try {
    return { ok: true, out: execFileSync("node", [abs(path.join("scripts", script)), ...args], { cwd: ROOT, encoding: "utf8", stdio: "pipe" }) };
  } catch (e) {
    return { ok: false, out: `${e.stdout ?? ""}${e.stderr ?? ""}` || e.message };
  }
}

// Writes the edits (catalog files, capabilities-sources.json), then checksums, index.json and both checks.
// Any failure restores the files as they were before.
function commit(edits) {
  const originals = new Map([INDEX, ...edits.keys()].map((rel) => [rel, readText(rel)]));
  const restore = () => {
    for (const [rel, text] of originals) writeFileSync(abs(rel), text);
  };
  try {
    for (const [rel, text] of edits) writeFileSync(abs(rel), text);
    const index = JSON.parse(originals.get(INDEX));
    for (const rel of edits.keys()) if (rel !== SOURCES) setChecksum(index, rel);
    writeFileSync(abs(INDEX), fmt(index));
    const checks = [run("validate.mjs", ["validate"]), run("check-capabilities.mjs", [])];
    const failed = checks.find((c) => !c.ok);
    if (failed) {
      restore();
      fail(`checks failed after the edit, files restored:\n${failed.out}`);
    }
    for (const c of checks) console.log(c.out.trim().split("\n").slice(-1)[0]); // just the summary line
  } catch (e) {
    restore();
    throw e;
  }
}

function cmdCurrentFile() {
  console.log(readJSON(INDEX).channels?.stable);
}

function cmdSyncChecksum(file) {
  const index = readJSON(INDEX);
  file = file || index.channels?.stable;
  commit(new Map([[file, readText(file)]]));
}

// The channel files that hold the model, and the ones that do not (skipped and reported).
function targetsFor(provider, modelId) {
  const all = loadChannelFiles();
  const targets = all.filter(({ data }) => data[provider]?.models.some((m) => m.id === modelId));
  for (const { file, data } of all) {
    if (!targets.some((t) => t.file === file)) console.log(`skip  ${file}: no ${provider}.${modelId}`);
  }
  if (!targets.length) fail(`no model "${modelId}" under "${provider}" in any channel file`);
  return targets;
}

function cmdSetPrice(args) {
  const { rest, source } = takeSource(args);
  const [provider, modelId, field, value] = rest;
  const allowed = ["input", "output", "cache", "cacheWrite"];
  if (!allowed.includes(field)) fail(`field must be one of: ${allowed.join(", ")}`);
  const num = Number(value);
  if (value === undefined || Number.isNaN(num)) fail(`value "${value}" is not a number (prices are USD per 1M tokens)`);
  requireSource("set-price", source);
  const edits = new Map();
  for (const { file, data } of targetsFor(provider, modelId)) {
    const model = data[provider].models.find((m) => m.id === modelId);
    const before = model[field];
    model[field] = num;
    edits.set(file, fmt(data));
    console.log(`ok    ${file}: ${provider}.${modelId}.${field} ${before ?? "(unset)"} -> ${num}`);
  }
  console.log(`      source ${source}`);
  commit(edits);
}

function cmdDeprecate(provider, modelId) {
  const targets = targetsFor(provider, modelId);
  if (targets.every(({ data }) => data[provider].models.find((m) => m.id === modelId).deprecated === true)) {
    console.log(`ok    ${provider}.${modelId} already deprecated, nothing to do`);
    return;
  }
  const edits = new Map();
  for (const { file, data } of targets) {
    data[provider].models.find((m) => m.id === modelId).deprecated = true;
    edits.set(file, fmt(data));
    console.log(`ok    ${file}: ${provider}.${modelId}.deprecated -> true`);
  }
  commit(edits);
}

function cmdAddModel(args) {
  const { rest, source } = takeSource(args);
  const [provider, modelJsonPath] = rest;
  requireSource("add-model", source);
  const modelAbs = path.isAbsolute(modelJsonPath) ? modelJsonPath : path.join(process.cwd(), modelJsonPath);
  const model = JSON.parse(readFileSync(modelAbs, "utf8"));
  if (!model.id || typeof model.input !== "number" || typeof model.output !== "number") {
    fail(`model.json must have id (string), input (number), output (number) at minimum`);
  }
  const all = loadChannelFiles();
  const targets = all.filter(({ data }) => data[provider]);
  if (!targets.length) {
    fail(`unknown provider key "${provider}" in every channel file. To add a NEW provider key use: node scripts/catalog.mjs add-provider <key> <endpoint>`);
  }
  for (const { file, data } of targets) {
    if (data[provider].models.some((m) => m.id === model.id)) {
      fail(`model id "${model.id}" already exists under "${provider}" in ${file}. Use set-price to edit it or deprecate to retire it — never duplicate an id.`);
    }
  }
  for (const { file } of all.filter((c) => !targets.includes(c))) {
    console.log(`skip  ${file}: no provider "${provider}"`);
  }

  // Sources of the model go to capabilities-sources.json when the model enters the next file (check-capabilities reads that file).
  const nextFile = readJSON(INDEX).channels?.next;
  const entersNext = targets.some(({ file }) => file === nextFile);
  const isChat = !model.deprecated && !model.capabilities?.embedding && !/embed/i.test(model.id);
  const sources = readJSON(SOURCES);
  const prior = sources[provider]?.[model.id]?.contextWindow;
  if (isChat && model.contextWindow === undefined && prior?.unavailable === undefined) {
    fail(`chat model "${model.id}" has no contextWindow: add it with --source, or record an "unavailable" reason in ${SOURCES} first`);
  }
  if (entersNext) {
    const date = today();
    const entry = {};
    if (model.contextWindow !== undefined) entry.contextWindow = { value: model.contextWindow, source, checked: date };
    else entry.contextWindow = prior;
    for (const [flag, value] of Object.entries(model.capabilities ?? {})) {
      if (typeof value === "boolean") entry[flag] = { value, source, checked: date };
    }
    sources[provider] = { ...sources[provider], [model.id]: entry };
  }

  const edits = new Map();
  for (const { file, data } of targets) {
    data[provider].models.unshift(structuredClone(model)); // newest-first convention
    edits.set(file, fmt(data));
    console.log(`ok    ${file}: prepended ${provider}.${model.id}`);
  }
  if (entersNext) edits.set(SOURCES, fmt(sources));
  console.log(`      source ${source}`);
  commit(edits);
}

function cmdAddProvider(key, endpoint) {
  const all = loadChannelFiles();
  for (const { file, data } of all) {
    if (data[key]) fail(`provider key "${key}" already exists in ${file}`);
  }
  const edits = new Map();
  for (const { file, data } of all) {
    data[key] = { endpoint, models: [] };
    edits.set(file, fmt(data));
    console.log(`ok    ${file}: added provider key "${key}" (endpoint=${endpoint || "(empty)"})`);
  }
  console.log(`      remember: this only affects the Routerly UI dropdown. The Routerly service`);
  console.log(`      must also implement the adapter for "${key}", and the Provider keys table`);
  console.log(`      in README.md must list it.`);
  commit(edits);
}

const [, , cmd, ...rest] = process.argv;
switch (cmd) {
  case "current-file":
    cmdCurrentFile();
    break;
  case "set-price":
    cmdSetPrice(rest);
    break;
  case "add-model":
    cmdAddModel(rest);
    break;
  case "deprecate":
    cmdDeprecate(...rest);
    break;
  case "add-provider":
    cmdAddProvider(...rest);
    break;
  case "sync-checksum":
    cmdSyncChecksum(rest[0]);
    break;
  default:
    console.error(
      "usage: node scripts/catalog.mjs <current-file|set-price|add-model|deprecate|add-provider|sync-checksum> ..."
    );
    process.exit(2);
}
