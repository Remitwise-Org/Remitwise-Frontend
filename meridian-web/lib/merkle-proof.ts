/**
 * SHA-256 Merkle proof helpers for meridian-web.
 *
 * Must stay byte-for-byte compatible with
 * `meridian-api/src/leaderboard/leaderboard-merkle.ts`:
 *   leaf = sha256(0x00 || canonical(address, score, epoch))
 *   node = sha256(0x01 || left || right)
 * where canonical(address, score, epoch) = `${address}|${score}|${epoch}`
 * and left/right are 32-byte hashes encoded as hex.
 */

export interface MerkleProof {
  leaf: string;
  proof: string[];
  root: string;
  leafIndex: number;
  verified?: boolean;
}

export function canonicalLeaf(address: string, score: number, epoch: number): string {
  return `${address}|${score}|${epoch}`;
}

function utf8Bytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || /[^0-9a-fA-F]/.test(hex)) {
    throw new Error(`Invalid hex string: ${hex}`);
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API is not available');
  }
  const digest = await subtle.digest('SHA-256', data as unknown as BufferSource);
  return bytesToHex(new Uint8Array(digest));
}

export async function hashLeaf(canonical: string): Promise<string> {
  const payload = utf8Bytes(canonical);
  const input = new Uint8Array(1 + payload.length);
  input[0] = 0x00;
  input.set(payload, 1);
  return sha256Hex(input);
}

export async function hashNode(left: string, right: string): Promise<string> {
  const leftBytes = hexToBytes(left);
  const rightBytes = hexToBytes(right);
  const input = new Uint8Array(1 + leftBytes.length + rightBytes.length);
  input[0] = 0x01;
  input.set(leftBytes, 1);
  input.set(rightBytes, 1 + leftBytes.length);
  return sha256Hex(input);
}

export async function buildMerkleTree(
  leaves: string[],
): Promise<{ root: string; layers: string[][] }> {
  if (leaves.length === 0) {
    return { root: '', layers: [] };
  }

  const firstLayer = await Promise.all(leaves.map((leaf) => hashLeaf(leaf)));
  let currentLevel = firstLayer;
  const layers: string[][] = [currentLevel];

  while (currentLevel.length > 1) {
    const nextLevel: string[] = [];
    for (let i = 0; i < currentLevel.length; i += 2) {
      const left = currentLevel[i];
      const right = currentLevel[i + 1] ?? left;
      nextLevel.push(await hashNode(left, right));
    }
    layers.push(nextLevel);
    currentLevel = nextLevel;
  }

  return { root: currentLevel[0], layers };
}

export function generateProof(layers: string[][], index: number): string[] | null {
  if (index < 0 || index >= (layers[0]?.length ?? 0)) {
    return null;
  }

  const proof: string[] = [];
  let currentIndex = index;

  for (let level = 0; level < layers.length - 1; level++) {
    const levelSize = layers[level].length;
    const siblingIndex = currentIndex % 2 === 0 ? currentIndex + 1 : currentIndex - 1;
    const sibling =
      siblingIndex < levelSize ? layers[level][siblingIndex] : layers[level][currentIndex];
    proof.push(sibling);
    currentIndex = Math.floor(currentIndex / 2);
  }

  return proof;
}

/**
 * Verify an index-based inclusion proof against a trusted root.
 */
export async function verifyProof(
  canonical: string,
  proof: string[],
  root: string,
  leafIndex: number,
): Promise<boolean> {
  if (!canonical || !root || !Array.isArray(proof) || !Number.isInteger(leafIndex) || leafIndex < 0) {
    return false;
  }

  try {
    let hash = await hashLeaf(canonical);
    let index = leafIndex;
    for (const sibling of proof) {
      hash = index % 2 === 0 ? await hashNode(hash, sibling) : await hashNode(sibling, hash);
      index = Math.floor(index / 2);
    }

    return hash === root.toLowerCase();
  } catch {
    // Malformed hex in a proof must fail verification, never throw.
    return false;
  }
}

export async function detectTamper(
  root: string,
  canonical: string,
  proof: string[],
  leafIndex: number,
): Promise<boolean> {
  return !(await verifyProof(canonical, proof, root, leafIndex));
}
