/**
 * Asset (.pak) and Save (.psav) Storage HAL + MemoryAssetStorage for tests.
 */

export interface AssetStorage {
  /** Reads an entire `.pak` archive into memory. */
  readPak(path: string): Promise<Uint8Array>;
  /** Reads a byte range `[offset, offset + length)` from a `.pak` archive. */
  readPakRange(path: string, offset: number, length: number): Promise<Uint8Array>;

  /** Persists a `.psav` save slot atomically. */
  writeSave(slot: string, data: Uint8Array): Promise<void>;
  /** Reads a `.psav` save slot, or returns `null` if it does not exist. */
  readSave(slot: string): Promise<Uint8Array | null>;
  /** Deletes a `.psav` save slot if it exists. */
  deleteSave(slot: string): Promise<void>;
  /** Lists all existing save slot names in sorted order. */
  listSaves(): Promise<string[]>;
}

/**
 * In-memory `AssetStorage` for unit tests and headless simulations.
 */
export class MemoryAssetStorage implements AssetStorage {
  private readonly paks = new Map<string, Uint8Array>();
  private readonly saves = new Map<string, Uint8Array>();

  registerPak(path: string, data: Uint8Array): void {
    this.paks.set(path, data.slice());
  }

  async readPak(path: string): Promise<Uint8Array> {
    const data = this.paks.get(path);
    if (!data) throw new Error(`Asset pak not found: "${path}"`);
    return data.slice();
  }

  async readPakRange(path: string, offset: number, length: number): Promise<Uint8Array> {
    const data = this.paks.get(path);
    if (!data) throw new Error(`Asset pak not found: "${path}"`);
    if (offset < 0 || length < 0 || offset + length > data.byteLength) {
      throw new RangeError(
        `Pak range [${offset}, ${offset + length}) out of bounds for "${path}" (${data.byteLength} bytes)`,
      );
    }
    return data.slice(offset, offset + length);
  }

  async writeSave(slot: string, data: Uint8Array): Promise<void> {
    this.saves.set(slot, data.slice());
  }

  async readSave(slot: string): Promise<Uint8Array | null> {
    const data = this.saves.get(slot);
    return data ? data.slice() : null;
  }

  async deleteSave(slot: string): Promise<void> {
    this.saves.delete(slot);
  }

  async listSaves(): Promise<string[]> {
    return Array.from(this.saves.keys()).sort();
  }
}
