import { expect, it } from 'vitest';
import { resolveBuildSettings } from './buildSettings.ts';
import { decodeProjectManifest } from './manifest.ts';

it('takes the settings of a build from the manifest', () => {
  const manifest = decodeProjectManifest({
    name: 'My Game',
    version: '1.2.3',
    bundle: { identifier: 'com.example.game', icon: 'content/main/assets/images/icon.png', macosSignIdentity: 'Developer ID' },
    display: { mobile: { orientation: 'landscape' } },
    packaging: { nativeMode: 'external-mmap' },
    targets: { macos: true, windows: true, web: false },
    extensions: { steamworks: { enabled: true } },
  });
  expect(resolveBuildSettings(manifest, 'folder')).toEqual({
    appSlug: 'my-game',
    embedPak: false,
    steamworks: true,
    targets: ['macos', 'windows'],
    bundle: {
      appName: 'My Game',
      bundleId: 'com.example.game',
      version: '1.2.3',
      iconPath: 'content/main/assets/images/icon.png',
      macosSignIdentity: 'Developer ID',
      orientation: 'landscape',
    },
  });
});

it('fills in what the manifest leaves out', () => {
  expect(resolveBuildSettings(decodeProjectManifest({}), 'my-folder')).toEqual({
    appSlug: 'my-folder',
    embedPak: true,
    steamworks: false,
    targets: [],
    bundle: { appName: 'my-folder', bundleId: 'com.periberri.my-folder', version: '0.1.0', iconPath: null, macosSignIdentity: '-', orientation: 'any' },
  });
});
