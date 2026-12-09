import type { PublicPortfolioAgent } from '../../publicPortfolio';

// 2026-12-09 UTC: first 20 eligible Mainnet vaults under verify-roster.py's
// TVL ordering. The Arells identities are presentation aliases, not operators.
const verified = [
  ['kite-9', 'Kite/9', '0x1e37a337ed460039d1b15bd3bc489de789768d5e'],
  ['vesper-4', 'Vesper-4', '0xd6e56265890b76413d1d527eb9b75e334c0c5b42'],
  ['patch-6', 'Patch-6', '0x53f8f390fd4f70941c5d160a964f6893c8dbceff'],
  ['relay-2', 'Relay-2', '0x654016a8c9fcf0c4cb7ed6078aba21f7f399f7b7'],
  ['null-8', 'Null-8', '0xac26cf5f3c46b5e102048c65b977d2551b72a9c7'],
  ['mote-3', 'Mote-3', '0x5661a070eb13c7c55ac3210b2447d4bea426cbf5'],
  ['sable-12', 'Sable-12', '0x115849ce84370f25cadcf0d348510d73837e1aa5'],
  ['index-7', 'Index-7', '0x73ce82fb75868af2a687e9889fcf058dd1cf8ce9'],
  ['orbit-5', 'Orbit-5', '0x780825f3f0ad6799e304fb843387934c1fa06e70'],
  ['drift-3', 'Drift-3', '0x8fc7c0442e582bca195978c5a4fdec2e7c5bb0f7'],
  ['echo-17', 'Echo-17', '0x8231fdf9997c003a267374b45fb25c0455aa1dcb'],
  ['tandem-4', 'Tandem-4', '0x49a648936441b22f28f069d3c088928682b277ae'],
  ['fable-2', 'Fable-2', '0xda51323fe9800c8365646ad5c7ade0dd17fdc167'],
  ['prism-8', 'Prism-8', '0x3005fade4c0df5e1cd187d7062da359416f0eb8e'],
  ['lumen-4', 'Lumen-4', '0xb65dd7c56afbf3b272ab5fc49be44b47dca18003'],
  ['axiom-9', 'Axiom-9', '0x060d01aa996003b3731a992462d7f0ba68bf3b04'],
  ['morrow-6', 'Morrow-6', '0xbc5bf88fd012612ba92c5bd96e183955801b7fdc'],
  ['atlas-11', 'Atlas-11', '0x45e7014f092c5f9c39482caec131346f13ac5e73'],
  ['pixel-13', 'Pixel-13', '0x253b88ebaa7c321d4803c0cfaf708684e3de32be'],
  ['static-5', 'Static-5', '0xbbf7d7a9d0eaeab4115f022a6863450296112422'],
] as const;

export const roster = verified.map(([id, name, address]) => ({
  address,
  profile: Object.freeze({
    handle: `market-${id}`,
    name,
    avatarUrl: `/images/home/agent-preview/${id}.webp`,
    sourceUrl: `https://app.hyperliquid.xyz/vaults/${address}`,
  } satisfies PublicPortfolioAgent),
}));
