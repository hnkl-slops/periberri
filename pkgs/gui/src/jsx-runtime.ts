/**
 * Custom automatic JSX runtime for `@periberri/gui` (`"jsx": "react-jsx"`, `"jsxImportSource": "@periberri/gui"`).
 */

import {
  FRAGMENT_SYMBOL,
  type ComponentFunction,
  type HostNodeProps,
  type HostNodeType,
  type JsxSource,
  type VNode,
} from './types.ts';

export const Fragment = FRAGMENT_SYMBOL;

export type VNodeType = HostNodeType | ComponentFunction<any> | typeof FRAGMENT_SYMBOL;

export function jsx<P extends Record<string, unknown> = Record<string, unknown>>(
  type: VNodeType,
  props: P | null,
  key?: string | number,
): VNode<P> {
  const safeProps = (props ?? {}) as P;
  return {
    type,
    props: safeProps,
    key: key !== undefined ? key : null,
  };
}

export const jsxs = jsx;

export function jsxDEV<P extends Record<string, unknown> = Record<string, unknown>>(
  type: VNodeType,
  props: P | null,
  key?: string | number,
  _isStaticChildren?: boolean,
  source?: JsxSource,
): VNode<P> {
  const vnode = jsx(type, props, key);
  return source ? { ...vnode, source } : vnode;
}

export namespace JSX {
  export type Element = VNode<any>;

  export interface ElementChildrenAttribute {
    children: {};
  }

  export interface IntrinsicAttributes {
    key?: string | number | null;
  }

  export interface IntrinsicElements {
    box: HostNodeProps;
    text: HostNodeProps;
    sprite: HostNodeProps;
    nineSlice: HostNodeProps;
    clip: HostNodeProps;
    vector: HostNodeProps;
    surface: HostNodeProps;
  }
}
