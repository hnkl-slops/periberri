import type { ScreenOrientation } from './displaySettings.ts';
import type { ProjectManifest, TargetPlatformId } from './manifest.ts';

/** What a native build takes from `periberri.yaml`, with every default filled in. */
export interface BuildSettings {
  /** Name of the executable. */
  appSlug: string;
  embedPak: boolean;
  steamworks: boolean;
  /** The platforms that `targets` enables. */
  targets: TargetPlatformId[];
  bundle: {
    appName: string;
    bundleId: string;
    version: string;
    /** `null` for the icon of the engine. */
    iconPath: string | null;
    macosSignIdentity: string;
    /** How a phone or a tablet may be turned. */
    orientation: ScreenOrientation;
  };
}

/** Turns the name of a project into one for files and identifiers. */
export function slugifyProjectName(projectName: string): string {
  return (
    projectName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'periberri-game'
  );
}

/** Reads the settings of a native build, the same for the Studio and the command line. `folderName` names a project without a `name`. */
export function resolveBuildSettings(manifest: ProjectManifest, folderName: string): BuildSettings {
  const { bundle, display, packaging, extensions, targets } = manifest;
  const appName = manifest.name || folderName;
  const appSlug = slugifyProjectName(appName);
  return {
    appSlug,
    embedPak: packaging.nativeMode === 'embedded',
    steamworks: extensions.steamworks.enabled,
    targets: (Object.keys(targets) as TargetPlatformId[]).filter((id) => targets[id]),
    bundle: {
      appName,
      bundleId: bundle?.identifier || `com.periberri.${appSlug}`,
      version: manifest.version || '0.1.0',
      iconPath: bundle?.icon.trim() || null,
      macosSignIdentity: bundle?.macosSignIdentity.trim() || '-',
      orientation: display.mobile.orientation,
    },
  };
}
