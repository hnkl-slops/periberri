import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineGame, type GameApp, type GameConfig } from '@periberri/core';
import { MemoryAssetStorage } from '@periberri/hal';
import { createHeadlessHal, loadProject, startGame } from './index.ts';

describe('createHeadlessHal', () => {
  it('keeps the size of the GPU at that of the window in pixels', () => {
    const { gpu, window } = createHeadlessHal({ width: 400, height: 300, dpr: 2 });
    expect([gpu.width, gpu.height]).toEqual([800, 600]);
    window.simulateResize(200, 100);
    expect([gpu.width, gpu.height]).toEqual([400, 200]);
  });

  it('fails requests the test does not answer, and passes on the others', async () => {
    const silent = createHeadlessHal();
    await expect(silent.net.fetch('https://example.com/')).rejects.toThrow('net.fetch');
    expect(() => silent.net.connectWebSocket('wss://example.com/')).toThrow('net.connectWebSocket');

    const asked: unknown[] = [];
    const answering = createHeadlessHal({
      net: {
        fetch: async (input) => {
          asked.push(input);
          throw new Error('offline');
        },
      },
    });
    await expect(answering.net.fetch('https://example.com/')).rejects.toThrow('offline');
    expect(asked).toEqual(['https://example.com/']);
    expect(() => answering.net.connectWebSocket('wss://example.com/')).toThrow('net.connectWebSocket');
  });

  it('finds the saves of the storage it is given', async () => {
    const storage = new MemoryAssetStorage();
    await createHeadlessHal({ storage }).storage.writeSave('slot', new Uint8Array([7]));
    expect(await createHeadlessHal({ storage }).storage.readSave('slot')).toEqual(new Uint8Array([7]));
  });
});

describe('startGame', () => {
  /** A game that writes down the time of each frame and the input it saw. */
  function startRecorder(config: GameConfig = {}, frameSeconds?: number) {
    const frames: number[] = [];
    const heard: string[] = [];
    const game = defineGame({
      ...config,
      onRender: ({ hal }, _alpha, dt) => {
        frames.push(dt);
        for (const event of hal!.input.getFrameEvents()) {
          const what = 'x' in event ? `@${event.x},${event.y}` : ` ${'code' in event ? event.code : event.text}`;
          heard.push(`${frames.length}:${event.type}${what}`);
        }
      },
    });
    return { frames, heard, driver: startGame(game, { frameSeconds }) };
  }

  it('runs onInit with the HAL and one frame in which no time passes', () => {
    let hal: GameApp['hal'] = null;
    const { frames, driver } = startRecorder({ onInit: (app) => void (hal = app.hal) });
    expect(hal).toBe(driver.hal);
    expect(frames).toEqual([0]);
  });

  it('counts the frames of a duration without one too many', () => {
    const { frames, driver } = startRecorder({}, 0.05);
    driver.wait(0.15);
    expect(frames).toHaveLength(1 + 3);
    driver.wait(0.16);
    expect(frames).toHaveLength(1 + 3 + 4);
    driver.wait(0);
    expect(frames).toHaveLength(1 + 3 + 4);
  });

  it('waits no longer than it has to, and gives up in the end', () => {
    const { frames, driver } = startRecorder({}, 0.1);
    driver.waitUntil(() => frames.length === 4);
    expect(frames).toHaveLength(4);
    expect(() => driver.waitUntil(() => false, 1)).toThrow('1 seconds');
    expect(frames).toHaveLength(4 + 10);
  });

  it('gives the game a press and a release in frames of their own', () => {
    const { heard, driver } = startRecorder();
    driver.press('Space');
    driver.click({ x: 30, y: 40 });
    expect(heard).toEqual(['2:keyDown Space', '3:keyUp Space', '4:mouseDown@30,40', '5:mouseUp@30,40']);
  });

  it('holds the keys of a combination together', () => {
    const { heard, driver } = startRecorder();
    driver.press(['ControlLeft', 'KeyS']);
    expect(heard).toEqual(['2:keyDown ControlLeft', '2:keyDown KeyS', '3:keyUp KeyS', '3:keyUp ControlLeft']);
  });

  it('takes only the names of keys', () => {
    const { driver } = startRecorder();
    // @ts-expect-error A misspelled key would never be heard.
    driver.press('Spcae');
    // @ts-expect-error
    driver.input.setKey('w', true);
  });

  it('refuses a game that has started already', () => {
    const { driver } = startRecorder();
    expect(() => startGame(driver.game)).toThrow('already started');
  });
});

describe('a project', () => {
  let projectDir: string;
  const write = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(projectDir, file)), { recursive: true });
    fs.writeFileSync(path.join(projectDir, file), text);
  };
  beforeEach(() => {
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'periberri-testing-'));
    write('periberri.yaml', 'entryScene: content/main/scenes/town.scene.yaml\ndefaultLocale: ja\nlocales: [en, ja]\n');
    write('content/main/scenes/cave.scene.yaml', 'id: cave\nentities: []\n');
    write('content/main/scenes/town.scene.yaml', 'id: town\nentities:\n  - name: elder\n    transform: { x: 3 }\n');
  });
  afterEach(() => fs.rmSync(projectDir, { recursive: true }));

  it('starts in the entry scene of periberri.yaml, with every language and scene', () => {
    const { game, findEntity } = startGame(defineGame({}), { projectDir: pathToFileURL(`${projectDir}/`) });
    expect(game.scene?.sceneId).toBe('town');
    expect(game.scenes.map(({ id }) => id)).toEqual(['town', 'cave']);
    expect(game.locales).toEqual(['ja', 'en']);
    expect(findEntity('elder')).toBe(game.scene!.byName.get('elder'));
    expect(() => findEntity('nobody')).toThrow('"nobody" in the scene "town"');
  });

  it('loads one without scene files', () => {
    write('periberri.yaml', 'name: bare\n');
    const game = defineGame({});
    loadProject(game, projectDir);
    expect(game.sceneBundle).toBeNull();
    expect(game.locales).toEqual(['en']);
  });
});
