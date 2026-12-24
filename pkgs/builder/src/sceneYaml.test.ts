import { describe, expect, it } from 'vitest';
import { createSceneYaml, parseSceneYaml, updateSceneYaml } from './sceneYaml.ts';

const SOURCE = `# The courtyard at night
id: courtyard
entities:
  # The player starts here
  - id: a
    name: Hero
    transform: { x: 1, y: 2 } # in metres
    components:
      Health:
        max: 10
      Team:
        side: "red"
  # Follows the hero
  - name: Lantern
    parent: Hero
`;

type Scene = { id: string; entities: Record<string, unknown>[] };
const read = () => parseSceneYaml(SOURCE) as Scene;

describe('scene yaml', () => {
  it('writes values that read back the same, whatever they look like', () => {
    const shared = { x: 1 };
    const scene = { id: 'yes', entities: [{ name: '#1e293b', a: shared, b: shared, on: 'true', empty: '', n: -0.5 }] };
    expect(parseSceneYaml(createSceneYaml(scene))).toEqual(scene);
    expect(createSceneYaml(scene)).not.toContain('&');
  });

  it('returns the same text when nothing changed', () => {
    expect(updateSceneYaml(SOURCE, read())).toBe(SOURCE);
  });

  it('changes one value and keeps the comments and the style around it', () => {
    const scene = read();
    scene.entities[0]!['transform'] = { y: 2, x: 5 };
    expect(updateSceneYaml(SOURCE, scene)).toBe(SOURCE.replace('x: 1', 'x: 5'));
  });

  it('keeps a comment with its entity when entities are added, moved and removed', () => {
    const scene = read();
    const [hero, lantern] = scene.entities;
    // Studio gives an id to an entity that has none.
    scene.entities = [{ id: 'b', name: 'Door' }, { id: 'c', ...lantern }, hero!];
    const moved = updateSceneYaml(SOURCE, scene);
    expect(parseSceneYaml(moved)).toEqual(scene);
    expect(moved).toMatch(/# Follows the hero\n\s+- name: Lantern/);
    expect(moved).toMatch(/- id: a\n/);

    scene.entities = [lantern!];
    const removed = updateSceneYaml(SOURCE, scene);
    expect(parseSceneYaml(removed)).toEqual(scene);
    expect(removed).toContain('# Follows the hero');
  });

  it('writes components in the order the scene has them', () => {
    const scene = read();
    scene.entities[0]!['components'] = { Team: { side: 'red' }, Health: { max: 10 } };
    const { entities } = parseSceneYaml(updateSceneYaml(SOURCE, scene)) as Scene;
    expect(Object.keys(entities[0]!['components'] as object)).toEqual(['Team', 'Health']);
  });

  it('changes a value written with an alias without changing the place it points at', () => {
    const source = 'id: a\nentities:\n  - name: A\n    transform: &t\n      x: 1\n  - name: B\n    transform: *t\n';
    const scene = parseSceneYaml(source) as Scene;
    scene.entities[1]!['transform'] = { x: 9 };
    const saved = parseSceneYaml(updateSceneYaml(source, scene)) as Scene;
    expect(saved.entities.map((e) => e['transform'])).toEqual([{ x: 1 }, { x: 9 }]);
  });
});
