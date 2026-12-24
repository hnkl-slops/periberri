/**
 * `InputContext` action maps for `@periberri/novel`.
 *
 * - `createNovelModalActionMap()`: full-screen VN modal context consuming `MouseLeft`/`Space`/`Enter`
 *   for `DialogueAdvance` (priority 100, `consumeAll: true`).
 * - `createCommsOverlayActionMap()`: non-blocking comms overlay context that leaves `MouseLeft`
 *   and movement keys free for the gameplay that goes on meanwhile.
 */

import type { InputContext } from '@periberri/core';

export const NOVEL_ACTIONS = {
  DialogueAdvance: 'DialogueAdvance',
  DialogueAutoToggle: 'DialogueAutoToggle',
  DialogueSkipHold: 'DialogueSkipHold',
  DialogueBacklogToggle: 'DialogueBacklogToggle',
  DialogueHideUi: 'DialogueHideUi',
  DialogueSaveMenu: 'DialogueSaveMenu',
  DialogueCancel: 'DialogueCancel',
  UiUp: 'UiUp',
  UiDown: 'UiDown',
  UiLeft: 'UiLeft',
  UiRight: 'UiRight',
  UiConfirm: 'UiConfirm',
} as const;

export interface ActionMapOptions {
  readonly id?: string;
  readonly priority?: number;
}

/**
 * Modal Visual Novel `InputContext`: maps `MouseLeft`, `Space`, `Enter`, and Gamepad A
 * to `DialogueAdvance` and blocks lower-priority gameplay contexts (`consumeAll: true`).
 */
export function createNovelModalActionMap(options?: ActionMapOptions): InputContext {
  return {
    id: options?.id ?? 'novel.modal',
    priority: options?.priority ?? 100,
    consumeAll: true,
    bindings: [
      {
        action: NOVEL_ACTIONS.DialogueAdvance,
        sources: [
          { type: 'mouseButton', button: 0 },
          { type: 'key', code: 'Space' },
          { type: 'key', code: 'Enter' },
          { type: 'gamepadButton', button: 0 },
        ],
      },
      {
        action: NOVEL_ACTIONS.DialogueAutoToggle,
        sources: [{ type: 'key', code: 'KeyA' }],
      },
      {
        action: NOVEL_ACTIONS.DialogueSkipHold,
        sources: [
          { type: 'key', code: 'ControlLeft' },
          { type: 'key', code: 'ControlRight' },
        ],
      },
      {
        action: NOVEL_ACTIONS.DialogueBacklogToggle,
        sources: [
          { type: 'key', code: 'KeyL' },
          { type: 'key', code: 'PageUp' },
        ],
      },
      {
        action: NOVEL_ACTIONS.DialogueHideUi,
        sources: [{ type: 'key', code: 'KeyH' }],
      },
      {
        action: NOVEL_ACTIONS.DialogueSaveMenu,
        sources: [{ type: 'key', code: 'KeyS' }],
      },
      {
        action: NOVEL_ACTIONS.DialogueCancel,
        sources: [
          { type: 'key', code: 'Escape' },
          { type: 'mouseButton', button: 2 },
          { type: 'gamepadButton', button: 1 },
        ],
      },
      {
        action: NOVEL_ACTIONS.UiUp,
        sources: [
          { type: 'key', code: 'ArrowUp' },
          { type: 'gamepadButton', button: 12 },
        ],
      },
      {
        action: NOVEL_ACTIONS.UiDown,
        sources: [
          { type: 'key', code: 'ArrowDown' },
          { type: 'gamepadButton', button: 13 },
        ],
      },
      {
        action: NOVEL_ACTIONS.UiLeft,
        sources: [
          { type: 'key', code: 'ArrowLeft' },
          { type: 'gamepadButton', button: 14 },
        ],
      },
      {
        action: NOVEL_ACTIONS.UiRight,
        sources: [
          { type: 'key', code: 'ArrowRight' },
          { type: 'gamepadButton', button: 15 },
        ],
      },
      {
        action: NOVEL_ACTIONS.UiConfirm,
        sources: [
          { type: 'key', code: 'Enter' },
          { type: 'key', code: 'Space' },
          { type: 'gamepadButton', button: 0 },
        ],
      },
    ],
  };
}

/**
 * Comms HUD `InputContext`, for use on top of gameplay contexts. It does not consume `MouseLeft`
 * (left free for `Fire`), `MouseRight`, or WASD movement.
 */
export function createCommsOverlayActionMap(options?: ActionMapOptions): InputContext {
  return {
    id: options?.id ?? 'novel.comms_overlay',
    priority: options?.priority ?? 50,
    consumeAll: false,
    bindings: [
      {
        action: NOVEL_ACTIONS.DialogueAdvance,
        sources: [
          { type: 'key', code: 'KeyF' },
          { type: 'key', code: 'Tab' },
        ],
        consume: true,
      },
      {
        action: NOVEL_ACTIONS.DialogueAutoToggle,
        sources: [{ type: 'key', code: 'KeyT' }],
        consume: true,
      },
      {
        action: NOVEL_ACTIONS.DialogueBacklogToggle,
        sources: [{ type: 'key', code: 'KeyL' }],
        consume: true,
      },
    ],
  };
}
