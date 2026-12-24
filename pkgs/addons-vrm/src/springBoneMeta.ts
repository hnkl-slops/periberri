import type { ParsedGlbNode } from '@periberri/addons-gltf';
import type { Vec3Tuple } from '@periberri/render';

/** A ball, or a capsule for one with a `tail`, that hanging parts stay out of. Both ends are in the frame of `node`. */
export interface VrmSpringCollider {
  readonly node: number;
  readonly offset: Vec3Tuple;
  readonly tail: Vec3Tuple | null;
  readonly radius: number;
}

/** One bone that swings. It points at `child`, or on along itself at the end of a chain without one. */
export interface VrmSpringJoint {
  readonly node: number;
  readonly child: number | null;
  readonly hitRadius: number;
  /** Speed in m/s that pulls the tip back to where it hangs at rest. */
  readonly stiffness: number;
  readonly gravityPower: number;
  readonly gravityDir: Vec3Tuple;
  /** Share of its speed that the tip loses each step. */
  readonly dragForce: number;
  readonly colliders: readonly VrmSpringCollider[];
  /** The node whose own motion the joint does not feel, or null for one that feels every motion. */
  readonly center: number | null;
}

interface Vector0Json {
  x?: number;
  y?: number;
  z?: number;
}

interface Vrm0Json {
  secondaryAnimation?: {
    boneGroups?: {
      bones?: number[];
      center?: number;
      colliderGroups?: number[];
      dragForce?: number;
      gravityDir?: Vector0Json;
      gravityPower?: number;
      hitRadius?: number;
      /** Spelled like this in the specification of VRM 0.x. */
      stiffiness?: number;
    }[];
    colliderGroups?: { node: number; colliders?: { offset?: Vector0Json; radius?: number }[] }[];
  };
}

interface Vrm1Json {
  colliders?: {
    node: number;
    shape: {
      sphere?: { offset?: Vec3Tuple; radius?: number };
      capsule?: { offset?: Vec3Tuple; radius?: number; tail?: Vec3Tuple };
    };
  }[];
  colliderGroups?: { colliders: number[] }[];
  springs?: {
    joints: {
      node: number;
      hitRadius?: number;
      stiffness?: number;
      gravityPower?: number;
      gravityDir?: Vec3Tuple;
      dragForce?: number;
    }[];
    colliderGroups?: number[];
    center?: number;
  }[];
}

const DOWN: Vec3Tuple = [0, -1, 0];
const ORIGIN: Vec3Tuple = [0, 0, 0];

function parseSprings0({ secondaryAnimation }: Vrm0Json, nodes: readonly ParsedGlbNode[]): VrmSpringJoint[] {
  const groups = (secondaryAnimation?.colliderGroups ?? []).map(({ node, colliders = [] }) =>
    colliders.map(({ offset = {}, radius = 0 }): VrmSpringCollider => ({
      node,
      // Colliders of VRM 0.x are the one thing in the file whose Z points the other way.
      offset: [offset.x ?? 0, offset.y ?? 0, -(offset.z ?? 0)],
      tail: null,
      radius,
    })),
  );
  return (secondaryAnimation?.boneGroups ?? []).flatMap((group) => {
    const { x = 0, y = 0, z = 0 } = group.gravityDir ?? { y: -1 };
    const settings = {
      hitRadius: group.hitRadius ?? 0,
      stiffness: group.stiffiness ?? 1,
      gravityPower: group.gravityPower ?? 0,
      gravityDir: [x, y, z] as Vec3Tuple,
      dragForce: group.dragForce ?? 0.4,
      colliders: (group.colliderGroups ?? []).flatMap((index) => groups[index] ?? []),
      center: nodes[group.center ?? -1] ? group.center! : null,
    };
    // A group names the roots of its chains, and every bone below one swings.
    const swing = (index: number): VrmSpringJoint[] => {
      const node = nodes[index];
      return node ? [{ node: index, child: node.children[0] ?? null, ...settings }, ...node.children.flatMap(swing)] : [];
    };
    return (group.bones ?? []).flatMap(swing);
  });
}

function parseSprings1({ colliders = [], colliderGroups = [], springs = [] }: Vrm1Json): VrmSpringJoint[] {
  const shapes = colliders.map(({ node, shape: { sphere, capsule } }): VrmSpringCollider | null => {
    const shape = sphere ?? capsule;
    if (!shape) return null;
    return { node, offset: shape.offset ?? ORIGIN, tail: sphere ? null : (capsule?.tail ?? ORIGIN), radius: shape.radius ?? 0 };
  });
  return springs.flatMap(({ joints, colliderGroups: groups = [], center = null }) => {
    const hits = groups.flatMap((group) => colliderGroups[group]?.colliders ?? []).flatMap((index) => shapes[index] ?? []);
    // The last joint only marks where the one before it ends.
    return joints.slice(0, -1).map((joint, i) => ({
      node: joint.node,
      child: joints[i + 1]!.node,
      hitRadius: joint.hitRadius ?? 0,
      stiffness: joint.stiffness ?? 1,
      gravityPower: joint.gravityPower ?? 0,
      gravityDir: joint.gravityDir ?? DOWN,
      dragForce: joint.dragForce ?? 0.5,
      colliders: hits,
      center,
    }));
  });
}

/** Puts every joint after those that it or one of its colliders hangs on. */
function sortSprings(joints: readonly VrmSpringJoint[], nodes: readonly ParsedGlbNode[]): VrmSpringJoint[] {
  const byNode = new Map<number, VrmSpringJoint[]>();
  for (const joint of joints) byNode.set(joint.node, [...(byNode.get(joint.node) ?? []), joint]);
  const seen = new Set<VrmSpringJoint>();
  const sorted: VrmSpringJoint[] = [];
  const place = (joint: VrmSpringJoint): void => {
    // Seen but not sorted yet, it hangs on itself through a collider, which is then taken where it last was.
    if (seen.has(joint)) return;
    seen.add(joint);
    for (const from of [nodes[joint.node]!.parent, ...joint.colliders.map(({ node }) => node)]) {
      for (let at = nodes[from]; at; at = nodes[at.parent]) byNode.get(at.index)?.forEach(place);
    }
    sorted.push(joint);
  };
  joints.forEach(place);
  return sorted;
}

/** Reads which bones swing from the root extensions of a VRM 1.0 or 0.x file, in the order they have to be placed in. */
export function parseVrmSprings(extensions: Readonly<Record<string, unknown>>, nodes: readonly ParsedGlbNode[]): VrmSpringJoint[] {
  const springs1 = extensions['VRMC_springBone'] as Vrm1Json | undefined;
  const springs0 = extensions['VRM'] as Vrm0Json | undefined;
  if (springs1) return sortSprings(parseSprings1(springs1), nodes);
  return springs0 ? sortSprings(parseSprings0(springs0, nodes), nodes) : [];
}
