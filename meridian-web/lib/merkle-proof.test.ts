import { describe, expect, it } from 'vitest';
import {
  buildMerkleTree,
  canonicalLeaf,
  detectTamper,
  generateProof,
  hashLeaf,
  hashNode,
  verifyProof,
} from '@/lib/merkle-proof';

// Shared vectors with meridian-api's `leaderboard-proof.service.spec.ts`.
const LEAVES = [
  canonicalLeaf('GABC', 15, 1),
  canonicalLeaf('GDEF', 8, 1),
  canonicalLeaf('GHIJ', 3, 1),
];
const VECTOR_LEAF_GABC = 'fe07622d194b88693afcac37ba4f5c22e19265cb9bdcff763fd7b8f82650b52c';
const VECTOR_LEAF_GDEF = '46176d0e94942060283ce35b2e6d020b0f61393daf4a5feeba181118894fe138';
const VECTOR_ROOT = 'bc0d5c1c46d5ba7276f87cf717f66661251850cf2f1fbc2b6b8e58ff369568bc';
const VECTOR_PROOF_GABC = [
  VECTOR_LEAF_GDEF,
  '35c815776c6f118de6bc3d148f120edfaa3c46b649f9256a4c083d697aa9d3ae',
];
const VECTOR_PROOF_GHIJ = [
  '97f0cba00596967df3dfdc7bfd76d693403f77d38505719abfc84b2cc9b27059',
  '1f2158cb703a122c9dff0602e798389a1fc0116febe54069e56c1ebbaa3806ce',
];

describe('merkle-proof', () => {
  it('uses SHA-256 with domain-separated leaves and matches meridian-api vectors', async () => {
    expect(await hashLeaf(LEAVES[0])).toBe(VECTOR_LEAF_GABC);
    expect(await hashLeaf(LEAVES[1])).toBe(VECTOR_LEAF_GDEF);

    const { root, layers } = await buildMerkleTree(LEAVES);
    expect(root).toBe(VECTOR_ROOT);
    expect(generateProof(layers, 0)).toEqual(VECTOR_PROOF_GABC);
    expect(generateProof(layers, 2)).toEqual(VECTOR_PROOF_GHIJ);
  });

  it('hashes leaves consistently and domain-separates leaves from nodes', async () => {
    expect(await hashLeaf('a')).toBe(await hashLeaf('a'));
    expect(await hashLeaf('a')).not.toBe(await hashLeaf('b'));

    const a = await hashLeaf('a');
    const b = await hashLeaf('b');
    expect(await hashNode(a, b)).toBe(await hashNode(a, b));
    expect(await hashNode(a, b)).not.toBe(await hashNode(b, a));
    expect(await hashNode(a, b)).not.toBe(await hashLeaf(a));
  });

  it('verifies a proof generated for one side of the tree', async () => {
    const { root, layers } = await buildMerkleTree(LEAVES);
    const proof = generateProof(layers, 2);
    expect(proof).not.toBeNull();
    expect(await verifyProof(LEAVES[2], proof ?? [], root, 2)).toBe(true);
  });

  it('rejects a tampered score even with a valid proof and root', async () => {
    const { root, layers } = await buildMerkleTree(LEAVES);
    const proof = generateProof(layers, 0) ?? [];
    expect(await verifyProof(LEAVES[0], proof, root, 0)).toBe(true);
    expect(await verifyProof(canonicalLeaf('GABC', 16, 1), proof, root, 0)).toBe(false);
  });

  it('rejects a forged proof', async () => {
    const { root } = await buildMerkleTree(['leaf-1', 'leaf-2']);
    expect(await verifyProof('forged-leaf', ['fake-sibling'], root, 0)).toBe(false);
  });

  it('detects a tampered proof', async () => {
    const { root } = await buildMerkleTree(['leaf-1', 'leaf-2']);
    expect(await detectTamper(root, 'leaf-1', ['tampered-sibling'], 0)).toBe(true);
  });

  it('returns null proof for out-of-range index', async () => {
    const { layers } = await buildMerkleTree(['leaf-1']);
    expect(generateProof(layers, 5)).toBeNull();
  });
});
