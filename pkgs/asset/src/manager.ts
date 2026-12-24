import { hashAssetId, type AssetId } from './id.ts';
import type { AssetKind } from './kind.ts';
import { PakReader, type PakReaderOptions } from './pak.ts';

interface MountedPak {
  name: string;
  reader: PakReader;
  priority: number;
  order: number;
}

interface DynamicAsset {
  id: AssetId;
  kind: AssetKind;
  data: Uint8Array;
}

export interface MountPakOptions extends PakReaderOptions {
  priority?: number;
}

export interface ManagedAssetMeta {
  id: AssetId;
  kind: AssetKind;
  size: number;
  source: string;
}

/**
 * Unified runtime asset registry supporting `boot.pak`, switchable language chunks
 * (`lang-ja.pak`, `lang-en.pak`), priority-ordered DLC packs, and dynamically registered assets.
 */
export class AssetManager {
  private readonly paks = new Map<string, MountedPak>();
  private readonly localePaks = new Map<string, PakReader>();
  private readonly dynamicAssets = new Map<AssetId, DynamicAsset>();
  private activeLocale: string | undefined;
  private mountCounter = 0;

  private resolveId(idOrPath: AssetId | string): AssetId {
    return typeof idOrPath === 'string' ? hashAssetId(idOrPath) : idOrPath;
  }

  mountPak(name: string, data: Uint8Array | ArrayBuffer, options?: MountPakOptions): PakReader {
    const reader = new PakReader(data, options);
    this.paks.set(name, {
      name,
      reader,
      priority: options?.priority ?? 0,
      order: this.mountCounter++,
    });
    return reader;
  }

  unmountPak(name: string): boolean {
    return this.paks.delete(name);
  }

  mountLocalePak(
    locale: string,
    data: Uint8Array | ArrayBuffer,
    options?: PakReaderOptions,
  ): PakReader {
    const reader = new PakReader(data, options);
    this.localePaks.set(locale, reader);
    if (this.activeLocale === undefined) {
      this.activeLocale = locale;
    }
    return reader;
  }

  unmountLocalePak(locale: string): boolean {
    const removed = this.localePaks.delete(locale);
    if (this.activeLocale === locale) {
      this.activeLocale = this.localePaks.keys().next().value;
    }
    return removed;
  }

  setActiveLocale(locale: string): void {
    this.activeLocale = locale;
  }

  getActiveLocale(): string | undefined {
    return this.activeLocale;
  }

  registerDynamic(idOrPath: AssetId | string, kind: AssetKind, data: Uint8Array): AssetId {
    const id = this.resolveId(idOrPath);
    this.dynamicAssets.set(id, { id, kind, data });
    return id;
  }

  unregisterDynamic(idOrPath: AssetId | string): boolean {
    const id = this.resolveId(idOrPath);
    return this.dynamicAssets.delete(id);
  }

  private getOrderedPaks(): MountedPak[] {
    return Array.from(this.paks.values()).sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.order - a.order;
    });
  }

  has(idOrPath: AssetId | string): boolean {
    const id = this.resolveId(idOrPath);
    if (this.dynamicAssets.has(id)) return true;
    if (this.activeLocale !== undefined) {
      const localeReader = this.localePaks.get(this.activeLocale);
      if (localeReader?.has(id)) return true;
    }
    for (const pak of this.paks.values()) {
      if (pak.reader.has(id)) return true;
    }
    return false;
  }

  getSlice(idOrPath: AssetId | string): Uint8Array | undefined {
    const id = this.resolveId(idOrPath);
    const dyn = this.dynamicAssets.get(id);
    if (dyn) return dyn.data;

    if (this.activeLocale !== undefined) {
      const localeReader = this.localePaks.get(this.activeLocale);
      const slice = localeReader?.getSlice(id);
      if (slice) return slice;
    }

    for (const pak of this.getOrderedPaks()) {
      const slice = pak.reader.getSlice(id);
      if (slice) return slice;
    }
    return undefined;
  }

  getView(idOrPath: AssetId | string): DataView | undefined {
    const slice = this.getSlice(idOrPath);
    if (!slice) return undefined;
    return new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
  }

  getMeta(idOrPath: AssetId | string): ManagedAssetMeta | undefined {
    const id = this.resolveId(idOrPath);
    const dyn = this.dynamicAssets.get(id);
    if (dyn) {
      return { id, kind: dyn.kind, size: dyn.data.byteLength, source: 'dynamic' };
    }

    if (this.activeLocale !== undefined) {
      const localeReader = this.localePaks.get(this.activeLocale);
      const entry = localeReader?.getEntry(id);
      if (entry) {
        return {
          id,
          kind: entry.kind,
          size: entry.size,
          source: `lang-${this.activeLocale}`,
        };
      }
    }

    for (const pak of this.getOrderedPaks()) {
      const entry = pak.reader.getEntry(id);
      if (entry) {
        return { id, kind: entry.kind, size: entry.size, source: pak.name };
      }
    }
    return undefined;
  }

  listMountedPaks(): string[] {
    return Array.from(this.paks.keys());
  }

  listMountedLocales(): string[] {
    return Array.from(this.localePaks.keys());
  }

  listEntries(): ManagedAssetMeta[] {
    const seen = new Set<AssetId>();
    const result: ManagedAssetMeta[] = [];

    for (const dyn of this.dynamicAssets.values()) {
      seen.add(dyn.id);
      result.push({ id: dyn.id, kind: dyn.kind, size: dyn.data.byteLength, source: 'dynamic' });
    }

    if (this.activeLocale !== undefined) {
      const localeReader = this.localePaks.get(this.activeLocale);
      if (localeReader) {
        for (const entry of localeReader.listEntries()) {
          if (seen.has(entry.id)) continue;
          seen.add(entry.id);
          result.push({
            id: entry.id,
            kind: entry.kind,
            size: entry.size,
            source: `lang-${this.activeLocale}`,
          });
        }
      }
    }

    for (const pak of this.getOrderedPaks()) {
      for (const entry of pak.reader.listEntries()) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        result.push({
          id: entry.id,
          kind: entry.kind,
          size: entry.size,
          source: pak.name,
        });
      }
    }

    return result;
  }
}
