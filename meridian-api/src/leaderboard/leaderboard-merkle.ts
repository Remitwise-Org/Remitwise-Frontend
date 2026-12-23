import { createHash } from 'crypto';

/**
 * Hash scheme version for leaderboard Merkle trees.
 *
 * Version 1 was the placeholder 32-bit FNV-1a hash (`simpleHash`). Version 2
 * uses SHA-256 with domain-separated leaf and node hashing:
 *   leaf = sha256(0x00 || canonical(address, score, epoch))
 *   node = sha256(0x01 || left || right)
 */
export const LEADERBOARD_HASH_VERSION = 2;

export interface MerkleProofBundle {
  leaf: string;
  proof: string[];
  root: string;
  leafIndex: number;
  verified: boolean;
}

/**
 * Canonical leaf preimage shared with meridian-web.
 * Format: `<address>|<score>|<epoch>`.
 */
export function canonicalLeaf(address: string, score: number, epoch: number): string {
  return `${address}|${score}|${epoch}`;
}

function sha256Hex(input: Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

export function hashLeaf(canonical: string): string {
  return sha256Hex(Buffer.concat([Buffer.from([0x00]), Buffer.from(canonical, 'utf8')]));
}

export function hashNode(left: string, right: string): string {
  return sha256Hex(
    Buffer.concat([
      Buffer.from([0x01]),
      Buffer.from(left, 'hex'),
      Buffer.from(right, 'hex'),
    ]),
  );
}

/**
 * Compute the Merkle root for canonical leaf preimages.
 * Returns an empty string when there are no leaves.
 */
export function computeMerkleRoot(canonicalLeaves: string[]): string {
  if (canonicalLeaves.length === 0) return '';

  let level = canonicalLeaves.map((leaf) => hashLeaf(leaf));
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = level[i + 1] ?? left;
      next.push(hashNode(left, right));
    }
    level = next;
  }

  return level[0];
}

/**
 * Compute the index-based inclusion proof for a leaf.
 */
export function computeMerkleProof(
  canonicalLeaves: string[],
  index: number,
): Omit<MerkleProofBundle, 'verified'> | null {
  if (index < 0 || index >= canonicalLeaves.length) return null;

  let level = canonicalLeaves.map((leaf) => hashLeaf(leaf));
  let currentIndex = index;
  const proof: string[] = [];

  while (level.length > 1) {
    const siblingIndex = currentIndex % 2 === 0 ? currentIndex + 1 : currentIndex - 1;
    const sibling = siblingIndex < level.length ? level[siblingIndex] : level[currentIndex];
    proof.push(sibling);
    currentIndex = Math.floor(currentIndex / 2);

    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = level[i + 1] ?? left;
      next.push(hashNode(left, right));
    }
    level = next;
  }

  return {
    leaf: hashLeaf(canonicalLeaves[index]),
    proof,
    root: level[0] ?? '',
    leafIndex: index,
  };
}

/**
 * Verify an index-based inclusion proof against a trusted root.
 */
export function verifyMerkleProof(
  canonical: string,
  proof: string[],
  root: string,
  leafIndex: number,
): boolean {
  if (!canonical || !root) return false;

  let hash = hashLeaf(canonical);
  let index = leafIndex;
  for (const sibling of proof) {
    hash = index % 2 === 0 ? hashNode(hash, sibling) : hashNode(sibling, hash);
    index = Math.floor(index / 2);
  }

  return hash === root.toLowerCase();
}
