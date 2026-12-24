import type { ProcedureRegistry, WorldStore } from '@periberri/core';
import type { HostProcHandler } from './runner.ts';

/**
 * Makes the `hostProcs` of a `DialogueRunner` from procedures, so that a script can call them by name with `@` and
 * `@if`. It covers the procedures that are registered when it is called.
 *
 * A procedure gets the named arguments of the call. A result that is not a boolean becomes `null`.
 */
export function bindScriptCalls(registry: ProcedureRegistry, store: WorldStore): Record<string, HostProcHandler> {
  return Object.fromEntries(
    registry.list().map(({ id, def }): [string, HostProcHandler] => [
      def.name,
      ({ named }) => {
        const result = registry.invokeById(id, store, named);
        return typeof result === 'boolean' ? result : null;
      },
    ]),
  );
}
