import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';

/** What the module of a pipeline step is called with. Every path is absolute. */
export interface PipelineStepContext {
  projectDir: string;
  /** The files that match `inputs`, sorted. */
  inputs: string[];
  /** The files and folders of `outputs`, in the order the manifest lists them. */
  outputs: string[];
}

/** The default export of the module a pipeline step runs. */
export type PipelineStepModule = (context: PipelineStepContext) => void | Promise<void>;

interface PipelineStep {
  name: string;
  run: string;
  inputs: string[];
  outputs: string[];
  dependsOn: string[];
}

/**
 * File beside the manifest that keeps what each step last read and wrote. It belongs in version control when the outputs
 * do, so that a fresh checkout does not make them again.
 */
const LOCK_FILE = 'periberri.lock.yaml';

const RUNNER = fileURLToPath(new URL('../scripts/runPipelineStep.mjs', import.meta.url));

function stringList(value: unknown, where: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`${where} must be a list of strings`);
  }
  return value;
}

function parseStep(name: string, value: unknown): PipelineStep {
  const where = `pipeline.${name}`;
  if (typeof value !== 'object' || value === null) throw new Error(`${where} must be a mapping`);
  const { run, inputs, outputs, dependsOn, ...others } = value as Record<string, unknown>;
  const [unknown] = Object.keys(others);
  if (unknown !== undefined) throw new Error(`${where} has no field "${unknown}"`);
  if (typeof run !== 'string') throw new Error(`${where}.run must name the module to run`);
  const step = {
    name,
    run,
    inputs: stringList(inputs, `${where}.inputs`),
    outputs: stringList(outputs, `${where}.outputs`),
    dependsOn: stringList(dependsOn, `${where}.dependsOn`),
  };
  if (step.outputs.length === 0) throw new Error(`${where}.outputs must list what the step writes`);
  return step;
}

/**
 * Reads the `pipeline` field of a manifest into steps, each after the ones it depends on.
 * Throws for a field or a step it does not know, and for steps that wait for each other.
 */
export function parsePipeline(pipeline: unknown): PipelineStep[] {
  if (pipeline === undefined || pipeline === null) return [];
  if (typeof pipeline !== 'object' || Array.isArray(pipeline)) throw new Error('pipeline must be a mapping of steps');
  const steps = new Map(Object.entries(pipeline).map(([name, value]) => [name, parseStep(name, value)]));
  const ordered = new Set<PipelineStep>();
  const visit = (step: PipelineStep, waiting: readonly string[]): void => {
    if (ordered.has(step)) return;
    const chain = [...waiting, step.name];
    if (waiting.includes(step.name)) throw new Error(`Pipeline steps wait for each other: ${chain.join(' -> ')}`);
    for (const name of step.dependsOn) {
      const needed = steps.get(name);
      if (!needed) throw new Error(`pipeline.${step.name} depends on "${name}", which is not a step`);
      visit(needed, chain);
    }
    ordered.add(step);
  };
  for (const step of steps.values()) visit(step, []);
  return [...ordered];
}

function filesUnder(target: string): string[] {
  if (!fs.existsSync(target)) return [];
  if (!fs.statSync(target).isDirectory()) return [target];
  return fs
    .readdirSync(target, { recursive: true, encoding: 'utf8' })
    .map((file) => path.join(target, file))
    .filter((file) => fs.statSync(file).isFile())
    .sort();
}

function hashFiles(projectDir: string, files: readonly string[]): string {
  const hash = createHash('sha256');
  for (const file of files) {
    const data = fs.readFileSync(file);
    hash.update(`${path.relative(projectDir, file)}\0${data.byteLength}\0`).update(data);
  }
  return hash.digest('hex');
}

/** Copies `outputs` into `entry` of the cache. An interrupted copy is not mistaken for a complete entry. */
function storeOutputs(entry: string, outputs: readonly string[]): void {
  const partial = `${entry}.${process.pid}.tmp`;
  fs.rmSync(partial, { recursive: true, force: true });
  outputs.forEach((output, index) => fs.cpSync(output, path.join(partial, String(index)), { recursive: true }));
  fs.rmSync(entry, { recursive: true, force: true });
  fs.renameSync(partial, entry);
}

/**
 * Brings the outputs of every step up to date and returns the names of the steps that ran for it. A step whose
 * definition and inputs are those of an entry in `cacheDir` gets its outputs from there. `cacheDir` keeps only what the
 * steps need now. Throws when a step fails.
 */
export function runPipeline(projectDir: string, pipeline: unknown, cacheDir: string): string[] {
  const steps = parsePipeline(pipeline);
  const lockFile = path.join(projectDir, LOCK_FILE);
  const records: Record<string, { read: string; wrote: string }> = fs.existsSync(lockFile)
    ? parse(fs.readFileSync(lockFile, 'utf8'))
    : {};
  const ran: string[] = [];
  const used = new Set<string>();
  for (const step of steps) {
    const module = path.resolve(projectDir, step.run);
    if (!fs.existsSync(module)) throw new Error(`pipeline.${step.name}.run: ${step.run} does not exist`);
    const outputs = step.outputs.map((output) => path.resolve(projectDir, output));
    const inputs = step.inputs.flatMap((pattern) => {
      const files = fs
        .globSync(pattern, { cwd: projectDir })
        .map((file) => path.resolve(projectDir, file))
        .filter((file) => fs.statSync(file).isFile());
      if (files.length === 0) throw new Error(`pipeline.${step.name}.inputs: nothing matches ${pattern}`);
      return files;
    });
    const context: PipelineStepContext = { projectDir, inputs: [...new Set(inputs)].sort(), outputs };
    const hashOutputs = () => hashFiles(projectDir, outputs.flatMap(filesUnder));

    const read = createHash('sha256')
      .update(JSON.stringify(step))
      .update(hashFiles(projectDir, [module, ...context.inputs]))
      .digest('hex');
    used.add(read);
    const record = records[step.name];
    if (record?.read === read && record.wrote === hashOutputs()) continue;
    const saveRecord = () => {
      records[step.name] = { read, wrote: hashOutputs() };
      fs.writeFileSync(lockFile, stringify(records));
    };

    const entry = path.join(cacheDir, read);
    if (fs.existsSync(entry)) {
      outputs.forEach((output, index) => fs.cpSync(path.join(entry, String(index)), output, { recursive: true }));
      saveRecord();
      continue;
    }

    const { status, error } = spawnSync(process.execPath, ['--no-warnings', RUNNER, module, JSON.stringify(context)], {
      cwd: projectDir,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    if (error) throw error;
    if (status !== 0) throw new Error(`Pipeline step "${step.name}" failed`);
    const missing = step.outputs.find((_, index) => filesUnder(outputs[index]!).length === 0);
    if (missing !== undefined) throw new Error(`Pipeline step "${step.name}" did not write ${missing}`);

    storeOutputs(entry, outputs);
    saveRecord();
    ran.push(step.name);
  }
  if (fs.existsSync(cacheDir)) {
    for (const name of fs.readdirSync(cacheDir)) {
      if (!used.has(name)) fs.rmSync(path.join(cacheDir, name), { recursive: true, force: true });
    }
  }
  return ran;
}
