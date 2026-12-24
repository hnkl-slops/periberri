const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_VERSION_2 = 2;
const GLB_CHUNK_JSON = 0x4e4f534a; // "JSON"
const GLB_HEADER_SIZE = 12;
const GLB_CHUNK_HEADER_SIZE = 8;

const textDecoder = new TextDecoder();

export interface Vrm1MetaRaw {
  name?: string;
  authors?: string[];
  avatarPermission?: 'onlyAuthor' | 'onlySeparatelyLicensedPerson' | 'everyone' | null;
  allowExcessivelyViolentUsage?: boolean | null;
  allowExcessivelySexualUsage?: boolean | null;
  allowPoliticalOrReligiousUsage?: boolean | null;
  allowAntisocialOrHateUsage?: boolean | null;
  commercialUsage?: 'personalNonProfit' | 'personalProfit' | 'corporation' | null;
  allowRedistribution?: boolean | null;
  modification?: 'prohibited' | 'allowModification' | 'allowModificationRedistribution' | null;
  creditNotation?: 'required' | 'unnecessary' | null;
  otherLicenseUrl?: string;
}

export interface Vrm0MetaRaw {
  title?: string;
  author?: string;
  allowedUserName?: 'OnlyAuthor' | 'ExplicitlyLicensedPerson' | 'Everyone' | string;
  violentUssageName?: 'Disallow' | 'Allow' | string;
  sexualUssageName?: 'Disallow' | 'Allow' | string;
  commercialUssageName?: 'Disallow' | 'Allow' | string;
  licenseName?: string;
  otherLicenseUrl?: string;
  otherPermissionUrl?: string;
}

interface GltfJsonRoot {
  extensions?: {
    VRM?: { meta?: Vrm0MetaRaw };
    VRMC_vrm?: { meta?: Vrm1MetaRaw };
  };
}

export interface VrmLicenseReport {
  format: 'vrm1' | 'vrm0' | 'glb-non-vrm';
  title?: string;
  authors: string[];
  allowRedistribution: boolean;
  commercialUsage: 'none' | 'personalProfit' | 'corporation' | 'unknown';
  allowViolent: boolean;
  allowSexual: boolean;
  creditRequired: boolean;
  rawLicenseName?: string;
}

export interface VrmReleasePolicy {
  /** Block builds if model forbids redistribution (default: true in release builds) */
  requireRedistribution?: boolean;
  /** Minimum commercial license required for the project */
  requireCommercial?: 'none' | 'personalProfit' | 'corporation';
  /** Reject models that disallow violent usage */
  requireViolentUsage?: boolean;
  /** Reject models that disallow sexual usage */
  requireSexualUsage?: boolean;
}

export interface VrmCheckResult {
  allowed: boolean;
  format: VrmLicenseReport['format'];
  violations: string[];
  warnings: string[];
  report: VrmLicenseReport;
}

/**
 * Extracts and parses the JSON chunk of a GLB 2.0 / VRM binary file in pure TypeScript.
 */
export function parseGlbJsonChunk(data: Uint8Array | ArrayBuffer): GltfJsonRoot {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < GLB_HEADER_SIZE + GLB_CHUNK_HEADER_SIZE) {
    throw new Error(`Invalid GLB/VRM: buffer too small (${bytes.byteLength} bytes)`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    throw new Error(`Invalid GLB/VRM magic: expected "glTF", got 0x${magic.toString(16)}`);
  }
  const version = view.getUint32(4, true);
  if (version !== GLB_VERSION_2) {
    throw new Error(`Unsupported GLB version: ${version}`);
  }
  const totalLength = view.getUint32(8, true);
  if (totalLength > bytes.byteLength) {
    throw new Error(`Truncated GLB: header declares ${totalLength} bytes, got ${bytes.byteLength}`);
  }

  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== GLB_CHUNK_JSON) {
    throw new Error(`Expected GLB JSON chunk first, got 0x${chunkType.toString(16)}`);
  }
  if (20 + chunkLength > bytes.byteLength) {
    throw new Error('GLB JSON chunk exceeds buffer bounds');
  }

  const jsonText = textDecoder.decode(bytes.subarray(20, 20 + chunkLength));
  return JSON.parse(jsonText) as GltfJsonRoot;
}

/**
 * Helper to construct a minimal valid GLB buffer from a glTF/VRM JSON object (handy for tests/tools).
 */
export function buildGlbFromJson(root: unknown): Uint8Array {
  const rawJson = new TextEncoder().encode(JSON.stringify(root));
  const paddedLen = (rawJson.byteLength + 3) & ~3;
  const totalLen = GLB_HEADER_SIZE + GLB_CHUNK_HEADER_SIZE + paddedLen;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, GLB_VERSION_2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, paddedLen, true);
  view.setUint32(16, GLB_CHUNK_JSON, true);
  out.set(rawJson, 20);
  for (let i = rawJson.byteLength; i < paddedLen; i++) {
    out[20 + i] = 0x20; // JSON chunk padding must be ASCII spaces per glTF 2.0 spec
  }
  return out;
}

function vrm0AllowsRedistribution(meta: Vrm0MetaRaw): boolean {
  const license = meta.licenseName;
  if (!license) return false;
  if (license === 'Redistribution_Prohibited') return false;
  if (license === 'Other') {
    const urls = [meta.otherLicenseUrl, meta.otherPermissionUrl];
    const terms: string[] = [];
    for (const u of urls) {
      if (!u) continue;
      try {
        const parsed = new URL(u);
        const term = parsed.searchParams.get('redistribution');
        if (term !== null) terms.push(term);
      } catch {
        // Ignore unparseable URL
      }
    }
    return terms.length > 0 && terms.every((t) => t === 'allow');
  }
  // Standard Creative Commons / permissive VRM 0.x licenses allow redistribution
  return true;
}

/**
 * Inspects embedded VRM 1.0 (`VRMC_vrm`) or VRM 0.x (`VRM`) license metadata from a GLB binary.
 */
export function inspectVrmLicense(data: Uint8Array | ArrayBuffer): VrmLicenseReport {
  const gltf = parseGlbJsonChunk(data);
  const vrm1 = gltf.extensions?.VRMC_vrm?.meta;
  if (vrm1) {
    let commercialUsage: VrmLicenseReport['commercialUsage'] = 'none';
    if (vrm1.commercialUsage === 'corporation') commercialUsage = 'corporation';
    else if (vrm1.commercialUsage === 'personalProfit') commercialUsage = 'personalProfit';

    return {
      format: 'vrm1',
      ...(vrm1.name !== undefined ? { title: vrm1.name } : {}),
      authors: vrm1.authors ?? [],
      allowRedistribution: vrm1.allowRedistribution === true,
      commercialUsage,
      allowViolent: vrm1.allowExcessivelyViolentUsage === true,
      allowSexual: vrm1.allowExcessivelySexualUsage === true,
      creditRequired: vrm1.creditNotation !== 'unnecessary',
    };
  }

  const vrm0 = gltf.extensions?.VRM?.meta;
  if (vrm0) {
    const allowCommercial = vrm0.commercialUssageName === 'Allow';
    return {
      format: 'vrm0',
      ...(vrm0.title !== undefined ? { title: vrm0.title } : {}),
      authors: vrm0.author ? [vrm0.author] : [],
      allowRedistribution: vrm0AllowsRedistribution(vrm0),
      commercialUsage: allowCommercial ? 'corporation' : 'none',
      allowViolent: vrm0.violentUssageName === 'Allow',
      allowSexual: vrm0.sexualUssageName === 'Allow',
      creditRequired: true,
      ...(vrm0.licenseName !== undefined ? { rawLicenseName: vrm0.licenseName } : {}),
    };
  }

  return {
    format: 'glb-non-vrm',
    authors: [],
    allowRedistribution: true,
    commercialUsage: 'unknown',
    allowViolent: true,
    allowSexual: true,
    creditRequired: false,
  };
}

/**
 * Verifies a VRM/GLB asset against release build licensing policies (blocking forbidden
 * redistribution and commercial/content violations at build time).
 */
export function checkVrmReleasePolicy(
  data: Uint8Array | ArrayBuffer,
  policy?: VrmReleasePolicy,
): VrmCheckResult {
  const report = inspectVrmLicense(data);
  const violations: string[] = [];
  const warnings: string[] = [];

  if (report.format === 'glb-non-vrm') {
    return { allowed: true, format: report.format, violations, warnings, report };
  }

  const requireRedist = policy?.requireRedistribution !== false;
  if (requireRedist && !report.allowRedistribution) {
    violations.push(
      `VRM asset "${report.title ?? '(untitled)'}" forbids redistribution (${report.format}) and cannot be bundled in a release build`,
    );
  }

  const reqComm = policy?.requireCommercial ?? 'none';
  if (reqComm === 'personalProfit' && report.commercialUsage === 'none') {
    violations.push(
      `VRM asset "${report.title ?? '(untitled)'}" disallows personal commercial usage`,
    );
  } else if (reqComm === 'corporation' && report.commercialUsage !== 'corporation') {
    violations.push(
      `VRM asset "${report.title ?? '(untitled)'}" disallows corporate commercial usage`,
    );
  }

  if (policy?.requireViolentUsage && !report.allowViolent) {
    violations.push(`VRM asset "${report.title ?? '(untitled)'}" disallows violent usage`);
  }
  if (policy?.requireSexualUsage && !report.allowSexual) {
    violations.push(`VRM asset "${report.title ?? '(untitled)'}" disallows sexual usage`);
  }

  if (report.creditRequired) {
    warnings.push(
      `VRM asset "${report.title ?? '(untitled)'}" requires author credit attribution (${report.authors.join(', ') || 'author unspecified'})`,
    );
  }

  return {
    allowed: violations.length === 0,
    format: report.format,
    violations,
    warnings,
    report,
  };
}
