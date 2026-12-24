import { describe, expect, it } from 'vitest';
import { decodeScene } from './decodeScene.ts';

describe('decodeScene', () => {
  it('reads a well-formed scene without diagnostics', () => {
    const { scene, diagnostics } = decodeScene(
      {
        id: 'arena',
        ui: ['hud', { id: 'pause', zOrder: 2 }],
        onEnter: { proc: 'spawnWave', args: { wave: 1 } },
        entities: [
          { id: 'e1', name: 'Player', prefab: 'Hero', transform: { x: 1, y: 0, z: 2 } },
          { name: 'Gun', parent: 'Player', socket: 'hand_r', behaviors: { Weapon: { ammo: 30 } } },
        ],
      },
      'fallback',
    );
    expect(diagnostics).toEqual([]);
    expect(scene).toEqual({
      id: 'arena',
      ui: ['hud', { id: 'pause', zOrder: 2 }],
      onEnter: { proc: 'spawnWave', args: { wave: 1 } },
      entities: [
        { id: 'e1', name: 'Player', prefab: 'Hero', transform: { x: 1, y: 0, z: 2 } },
        { name: 'Gun', parent: 'Player', socket: 'hand_r', behaviors: { Weapon: { ammo: 30 } } },
      ],
    });
  });

  it('uses the fallback id when the file has none', () => {
    expect(decodeScene({ entities: [] }, 'title').scene?.id).toBe('title');
  });

  it('drops values of the wrong type, reports their path and keeps the rest', () => {
    const { scene, diagnostics } = decodeScene(
      { entities: [{ name: 'Crate', parent: 3, transform: { x: 'far', y: 4 } }, 'not an entity'] },
      'yard',
    );
    expect(scene?.entities).toEqual([{ name: 'Crate', transform: { y: 4 } }]);
    expect(diagnostics.map((d) => d.path)).toEqual([
      'entities[0].parent',
      'entities[0].transform.x',
      'entities[1]',
    ]);
  });

  it('returns no scene when the entities array is missing', () => {
    const { scene, diagnostics } = decodeScene({ id: 'x' }, 'x');
    expect(scene).toBeNull();
    expect(diagnostics).toEqual([
      { severity: 'error', path: 'entities', message: 'A scene needs an "entities" array.' },
    ]);
  });
});
