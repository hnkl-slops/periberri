/**
 * Draws the many bodies of a crowd with few draws: groups the skinned meshes that differ only in their pose and place,
 * and packs the bones of all of them into one array, which goes to the GPU once per frame.
 */

import { copyFloats } from '@periberri/core';
import { isKind, type Color4Tuple, type MeshNode3D, type Node3D, type SkinnedMeshNode3D } from './scene3d.ts';

const FLOATS_PER_MATRIX = 16;

/** Meshes that one instanced draw takes, or a single mesh of any other kind. */
export interface BodyGroup<Node> {
  /** The first of them, whose geometry and material are those of all. */
  readonly node: Node;
  /** Null for a mesh without a skin. */
  readonly bodies: SkinnedMeshNode3D[] | null;
}

const isSameColor = (a: Color4Tuple | null, b: Color4Tuple | null): boolean =>
  a === b || (a !== null && b !== null && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]);

/**
 * Groups the skinned meshes among `nodes` that share their geometry, material and weights, each group where its first
 * mesh was. The bodies made from one model share them. With `byOutline`, they also share the color of their outline.
 * Keeps meshes of different `renderOrder` apart.
 */
export function groupBodies<Node extends Node3D>(
  nodes: readonly (Node | MeshNode3D)[],
  byOutline = false,
): BodyGroup<Node | MeshNode3D>[] {
  const groups: BodyGroup<Node | MeshNode3D>[] = [];
  const byWeights = new Map<Float32Array, SkinnedMeshNode3D[][]>();
  for (const node of nodes) {
    if (!isKind(node, 'skinnedMesh')) {
      groups.push({ node, bodies: null });
      continue;
    }
    let alike = byWeights.get(node.weights);
    if (!alike) {
      alike = [];
      byWeights.set(node.weights, alike);
    }
    const group = alike.find(([first]) => {
      const other = first!;
      return (
        other.geometry === node.geometry &&
        other.material === node.material &&
        other.joints === node.joints &&
        other.boneCount === node.boneCount &&
        other.renderOrder === node.renderOrder &&
        (!byOutline || isSameColor(other.outlineColor, node.outlineColor))
      );
    });
    if (group) {
      group.push(node);
      continue;
    }
    const bodies = [node];
    alike.push(bodies);
    groups.push({ node, bodies });
  }
  return groups;
}

/** Where the bones of one body are in `BoneRows.data`, in matrices. */
interface BoneRow {
  readonly start: number;
  readonly node: SkinnedMeshNode3D;
}

const isSamePlace = (a: Float32Array, b: Float32Array): boolean => {
  for (let i = 0; i < FLOATS_PER_MATRIX; i++) if (a[i] !== b[i]) return false;
  return true;
};

/**
 * The bones of the bodies of a frame. Each body has a row: the matrix that places it in the world, and then its bones.
 * The bodies of a group are in consecutive rows, so that a draw finds the row of an instance by its number.
 */
export class BoneRows {
  data = new Float32Array(0);
  /** Matrices in use. */
  count = 0;
  /** Several meshes of one body often share its bones, and then its row. */
  private readonly rows = new Map<Float32Array, BoneRow>();

  clear(): void {
    this.count = 0;
    this.rows.clear();
  }

  /** Puts `bodies`, which have the same number of bones, into consecutive rows. Returns the first matrix of the first. */
  add(bodies: readonly SkinnedMeshNode3D[]): number {
    const stride = bodies[0]!.boneCount + 1;
    const known = this.find(bodies, stride);
    if (known !== -1) return known;

    const start = this.count;
    this.count += bodies.length * stride;
    this.reserve(this.count * FLOATS_PER_MATRIX);
    for (let i = 0; i < bodies.length; i++) {
      const node = bodies[i]!;
      const row = start + i * stride;
      copyFloats(this.data, row * FLOATS_PER_MATRIX, node.worldMatrix);
      copyFloats(this.data, (row + 1) * FLOATS_PER_MATRIX, node.boneMatrices);
      this.rows.set(node.boneMatrices, { start: row, node });
    }
    return start;
  }

  /** The first matrix of `bodies` if they are in consecutive rows already, or else -1. */
  private find(bodies: readonly SkinnedMeshNode3D[], stride: number): number {
    const start = this.rows.get(bodies[0]!.boneMatrices)?.start ?? -1;
    if (start === -1) return -1;
    for (let i = 0; i < bodies.length; i++) {
      const node = bodies[i]!;
      const row = this.rows.get(node.boneMatrices);
      if (!row || row.start !== start + i * stride || !isSamePlace(row.node.worldMatrix, node.worldMatrix)) return -1;
    }
    return start;
  }

  private reserve(length: number): void {
    if (this.data.length >= length) return;
    const grown = new Float32Array(Math.max(length, this.data.length * 2));
    grown.set(this.data);
    this.data = grown;
  }
}
