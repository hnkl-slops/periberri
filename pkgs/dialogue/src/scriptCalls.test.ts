import { ProcedureRegistry, WorldStore, defineProcedure } from '@periberri/core';
import { describe, expect, it } from 'vitest';
import { DialogueRunner, bindScriptCalls, compilePbtalk } from './index.ts';

const SCRIPT = `
@scene start

@quest.give(item="coin", count=2)

@if quest.has(item="coin")
  持っている。
@else
  持っていない。
`;

function playScript(heldItems: string[]) {
  const store = new WorldStore();
  const registry = new ProcedureRegistry();
  const received: unknown[] = [];
  registry.register(
    defineProcedure<{ readonly item: string; readonly count: number }, number>({
      name: 'quest.give',
      run: (context, args) => {
        received.push(context.store, args);
        return args.count;
      },
    }),
  );
  registry.register(
    defineProcedure<{ readonly item: string }, boolean>({
      name: 'quest.has',
      run: (_context, { item }) => heldItems.includes(item),
    }),
  );

  const compiled = compilePbtalk(SCRIPT);
  const runner = new DialogueRunner({
    pbc: compiled.bytecode,
    fallbackStrings: compiled.stringTable,
    hostProcs: bindScriptCalls(registry, store),
  });
  runner.startScene('main', 'start');
  const { events } = runner.step(0.016);
  return {
    store,
    received,
    results: events.flatMap((event) => (event.type === 'host_proc' ? [[event.name, event.result]] : [])),
    text: runner.getChannelState('main')?.utterance?.markup.plainText,
  };
}

describe('bindScriptCalls', () => {
  it('runs a procedure on the store with the named arguments of the script', () => {
    const { store, received } = playScript([]);
    expect(received[0]).toBe(store);
    expect(received[1]).toEqual({ item: 'coin', count: 2 });
  });

  it('lets @if branch on the boolean that a procedure returns', () => {
    expect(playScript(['coin']).text).toBe('持っている。');
    expect(playScript([]).text).toBe('持っていない。');
  });

  it('turns a result that is not a boolean into null', () => {
    expect(playScript(['coin']).results).toEqual([
      ['quest.give', null],
      ['quest.has', true],
    ]);
  });
});
