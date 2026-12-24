/**
 * Reads and writes `periberri.yaml`. Studio and the build both go through `decodeProjectManifest`, so they agree on
 * what an absent or malformed field means.
 */

import { parse, stringify } from 'yaml';
import { decodeDisplaySettings, type DisplaySettings } from './displaySettings.ts';
import { setYamlValue } from './yamlText.ts';

/** Name of the file at the root of a project that describes it. */
export const MANIFEST_FILE = 'periberri.yaml';

/** Reads the text of a `periberri.yaml`. Throws when it is not a YAML mapping. */
export function parseManifestYaml(source: string): Record<string, unknown> {
  const manifest: unknown = parse(source);
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    throw new Error(`${MANIFEST_FILE} must contain a YAML mapping`);
  }
  return manifest as Record<string, unknown>;
}

/** Writes the text of a new `periberri.yaml`. */
export function createManifestYaml(manifest: object): string {
  return stringify(manifest);
}

/** Sets the value at `path` in the text of a `periberri.yaml`, and keeps its comments and every other key. */
export function setManifestYamlValue(source: string, path: readonly string[], value: string | boolean | readonly string[]): string {
  parseManifestYaml(source);
  return setYamlValue(source, path, value);
}

const PROJECT_TEMPLATE_IDS = ['novel-adv', '2d-action', '3d-arena', 'blank'] as const;
export type ProjectTemplateId = (typeof PROJECT_TEMPLATE_IDS)[number];

const TARGET_PLATFORM_IDS = ['macos', 'windows', 'linux', 'ios', 'android', 'web'] as const;
export type TargetPlatformId = (typeof TARGET_PLATFORM_IDS)[number];

export const NATIVE_PACKAGING_MODES = ['embedded', 'external-mmap'] as const;

interface ProjectBundleConfig {
  identifier: string;
  icon: string;
  macosSignIdentity: string;
}

export interface ProjectManifest {
  /** Empty when the file has no name. Callers fall back to the folder name. */
  name: string;
  version: string;
  template?: ProjectTemplateId;
  /** Empty when the file names no entry scene. */
  entryScene: string;
  entryScript?: string;
  defaultLocale: string;
  locales: string[];
  speakerAliases: Record<string, string>;
  /** The steps under `pipeline`, as written. `runPipeline` checks them. */
  pipeline?: unknown;
  display: DisplaySettings;
  bundle?: ProjectBundleConfig;
  encryption: {
    enabled: boolean;
    keyHex: string;
  };
  build: {
    /** Where builds keep the compiled objects for the next one, from the project folder. */
    cacheDir: string;
    /** The folder with the Perry compiler, from the project folder. Empty for the one of the Studio. */
    perryDir: string;
  };
  packaging: {
    nativeMode: (typeof NATIVE_PACKAGING_MODES)[number];
    splitLocalePaks: boolean;
  };
  targets: Record<TargetPlatformId, boolean>;
  extensions: {
    steamworks: {
      enabled: boolean;
      appId: string;
      overlayPreGraphicsInit: boolean;
      cloudSaves: boolean;
    };
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function asRecord(v: unknown): Record<string, unknown> {
  return isRecord(v) ? v : {};
}

function isTemplateId(v: unknown): v is ProjectTemplateId {
  return PROJECT_TEMPLATE_IDS.some((id) => id === v);
}

/**
 * Reads the parsed contents of `periberri.yaml`, as `parseManifestYaml` returns them. Absent options are treated as disabled, never as enabled.
 * Without `locales` the project has only its default locale.
 * Throws when the file does not hold a mapping.
 */
export function decodeProjectManifest(json: unknown): ProjectManifest {
  if (!isRecord(json)) throw new Error(`${MANIFEST_FILE} must contain a YAML mapping`);

  const declaredLocales = Array.isArray(json['locales'])
    ? json['locales'].filter((l): l is string => typeof l === 'string')
    : undefined;
  const defaultLocale = asString(json['defaultLocale'], declaredLocales?.[0] ?? 'en');
  const encryption = asRecord(json['encryption']);
  const packaging = asRecord(json['packaging']);
  const targets = asRecord(json['targets']);
  const extensions = asRecord(json['extensions']);
  const steamworks = asRecord(extensions['steamworks']);
  const build = asRecord(json['build']);
  const bundle = json['bundle'];
  const template = json['template'];

  return {
    name: asString(json['name']),
    version: asString(json['version']),
    ...(isTemplateId(template) ? { template } : {}),
    entryScene: asString(json['entryScene']),
    ...(typeof json['entryScript'] === 'string' ? { entryScript: json['entryScript'] } : {}),
    defaultLocale,
    locales: declaredLocales ?? [defaultLocale],
    speakerAliases: Object.fromEntries(
      Object.entries(asRecord(json['speakerAliases'])).filter(
        (pair): pair is [string, string] => typeof pair[1] === 'string',
      ),
    ),
    ...(json['pipeline'] !== undefined ? { pipeline: json['pipeline'] } : {}),
    display: decodeDisplaySettings(json['display']),
    ...(isRecord(bundle)
      ? {
          bundle: {
            identifier: asString(bundle['identifier']),
            icon: asString(bundle['icon']),
            macosSignIdentity: asString(bundle['macosSignIdentity'], '-'),
          },
        }
      : {}),
    encryption: {
      enabled: encryption['enabled'] === true,
      keyHex: asString(encryption['keyHex']),
    },
    build: {
      cacheDir: asString(build['cacheDir']) || '.periberri/cache',
      perryDir: asString(build['perryDir']),
    },
    packaging: {
      nativeMode: packaging['nativeMode'] === 'external-mmap' ? 'external-mmap' : 'embedded',
      splitLocalePaks: packaging['splitLocalePaks'] === true,
    },
    targets: Object.fromEntries(TARGET_PLATFORM_IDS.map((id) => [id, targets[id] === true])) as Record<
      TargetPlatformId,
      boolean
    >,
    extensions: {
      steamworks: {
        enabled: steamworks['enabled'] === true,
        appId: asString(steamworks['appId']),
        overlayPreGraphicsInit: steamworks['overlayPreGraphicsInit'] === true,
        cloudSaves: steamworks['cloudSaves'] === true,
      },
    },
  };
}

/** Lists the languages of a project as `GameApp.setLocales` takes them, the default one first. */
export function listManifestLocales({ defaultLocale, locales }: Pick<ProjectManifest, 'defaultLocale' | 'locales'>): string[] {
  return [...new Set([defaultLocale, ...locales])];
}

/** Source of a statement that tells the game in variable `game` its languages. */
export function setLocalesStatement(manifest: Pick<ProjectManifest, 'defaultLocale' | 'locales'>): string {
  return `game.setLocales(${JSON.stringify(listManifestLocales(manifest))});`;
}
