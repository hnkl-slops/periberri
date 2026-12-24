import type { ParsedGlbNode } from '@periberri/addons-gltf';
import { Node3D } from '@periberri/render';

/** A node of a glTF file at rest, not yet under its parent. */
export function createNode({ matrix, translation, rotation, scale }: ParsedGlbNode): Node3D {
  const node = new Node3D();
  if (!matrix) return node.setPosition(...translation).setQuaternion(...rotation).setScale(...scale);
  node.worldMatrix.set(matrix);
  return node
    .setPosition(...node.getWorldPosition())
    .setQuaternion(...node.getWorldQuaternion())
    .setScale(...node.getWorldScale());
}
