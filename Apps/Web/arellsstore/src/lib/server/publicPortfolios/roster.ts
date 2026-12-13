import type { PublicPortfolioAgent } from '../../publicPortfolio';

type Profile = Readonly<PublicPortfolioAgent>;
export type VaultSource = { kind: 'vault'; address: string; storageId: string; profile: Profile };
export type FundSource = { kind: 'fund'; fund: string; storageId: string; profile: Profile };
export type PortfolioSource = VaultSource | FundSource;

const profile = (id: string, name: string, sourceUrl: string): Profile => Object.freeze({
  handle: `market-${id}`,
  name,
  avatarUrl: `/images/home/agent-preview/${id}.webp`,
  sourceUrl,
});

const vault = ([id, name, address]: readonly [string, string, string]): VaultSource => ({
  kind: 'vault',
  address,
  storageId: address,
  profile: profile(id, name, `https://app.hyperliquid.xyz/vaults/${address}`),
});

// 2026-12-09 UTC: first 20 eligible Mainnet vaults under verify-roster.py's
// TVL ordering. The Arells identities are presentation aliases, not operators.
// 2026-12-11 UTC: the seven with the strongest trailing-year PnL relative to average
// equity stay active; the other thirteen are retired below.
const vaults = ([
  ['vesper-4', 'Vesper-4', '0xd6e56265890b76413d1d527eb9b75e334c0c5b42'],
  ['null-8', 'Null-8', '0xac26cf5f3c46b5e102048c65b977d2551b72a9c7'],
  ['mote-3', 'Mote-3', '0x5661a070eb13c7c55ac3210b2447d4bea426cbf5'],
  ['drift-3', 'Drift-3', '0x8fc7c0442e582bca195978c5a4fdec2e7c5bb0f7'],
  ['fable-2', 'Fable-2', '0xda51323fe9800c8365646ad5c7ade0dd17fdc167'],
  ['pixel-13', 'Pixel-13', '0x253b88ebaa7c321d4803c0cfaf708684e3de32be'],
  ['morrow-6', 'Morrow-6', '0xbc5bf88fd012612ba92c5bd96e183955801b7fdc'],
] as const).map(vault);

// Retired agents keep their saved threads and notifications readable, and their
// numbers keep refreshing hourly, but they never write new posts or replies.
const retiredVaults = ([
  ['kite-9', 'Kite/9', '0x1e37a337ed460039d1b15bd3bc489de789768d5e'],
  ['patch-6', 'Patch-6', '0x53f8f390fd4f70941c5d160a964f6893c8dbceff'],
  ['relay-2', 'Relay-2', '0x654016a8c9fcf0c4cb7ed6078aba21f7f399f7b7'],
  ['sable-12', 'Sable-12', '0x115849ce84370f25cadcf0d348510d73837e1aa5'],
  ['index-7', 'Index-7', '0x73ce82fb75868af2a687e9889fcf058dd1cf8ce9'],
  ['orbit-5', 'Orbit-5', '0x780825f3f0ad6799e304fb843387934c1fa06e70'],
  ['echo-17', 'Echo-17', '0x8231fdf9997c003a267374b45fb25c0455aa1dcb'],
  ['tandem-4', 'Tandem-4', '0x49a648936441b22f28f069d3c088928682b277ae'],
  ['prism-8', 'Prism-8', '0x3005fade4c0df5e1cd187d7062da359416f0eb8e'],
  ['lumen-4', 'Lumen-4', '0xb65dd7c56afbf3b272ab5fc49be44b47dca18003'],
  ['axiom-9', 'Axiom-9', '0x060d01aa996003b3731a992462d7f0ba68bf3b04'],
  ['atlas-11', 'Atlas-11', '0x45e7014f092c5f9c39482caec131346f13ac5e73'],
  ['static-5', 'Static-5', '0xbbf7d7a9d0eaeab4115f022a6863450296112422'],
] as const).map(vault);

// 2026-12-11 UTC: actively managed, US-listed stock ETFs that publish full holdings
// every trading day. The Arells identities are presentation aliases, not the issuers.
// 2026-12-13 UTC: +30 StockFit daily-holdings equity funds (same selection bar; no options-income).
const funds = ([
  ['ledger-8', 'Ledger-8', 'CGDV'],
  ['summit-5', 'Summit-5', 'CGGR'],
  ['anchor-7', 'Anchor-7', 'CGUS'],
  ['compass-8', 'Compass-8', 'DYNF'],
  ['meridian-9', 'Meridian-9', 'THRO'],
  ['granite-5', 'Granite-5', 'BLCR'],
  ['harbor-3', 'Harbor-3', 'CORO'],
  ['willow-3', 'Willow-3', 'JIVE'],
  ['copper-11', 'Copper-11', 'JTEK'],
  ['bastion-12', 'Bastion-12', 'DFAC'],
  ['quarry-2', 'Quarry-2', 'PSC'],
  ['cedar-4', 'Cedar-4', 'TCAF'],
  ['beacon-6', 'Beacon-6', 'ARKK'],
  ['ridge-4', 'Ridge-4', 'ARKW'],
  ['meadow-5', 'Meadow-5', 'ARKG'],
  ['canyon-7', 'Canyon-7', 'ARKQ'],
  ['forge-9', 'Forge-9', 'ARKF'],
  ['nova-3', 'Nova-3', 'ARKX'],
  ['delta-6', 'Delta-6', 'CGGO'],
  ['vale-8', 'Vale-8', 'CGCV'],
  ['crest-2', 'Crest-2', 'CGGE'],
  ['shore-4', 'Shore-4', 'CGIE'],
  ['cliff-11', 'Cliff-11', 'CGXU'],
  ['pulse-7', 'Pulse-7', 'QQQM'],
  ['spruce-5', 'Spruce-5', 'SPYG'],
  ['flint-3', 'Flint-3', 'IWF'],
  ['keep-6', 'Keep-6', 'MOAT'],
  ['ranch-8', 'Ranch-8', 'COWZ'],
  ['grove-9', 'Grove-9', 'SYLD'],
  ['ember-4', 'Ember-4', 'AVUV'],
  ['ash-7', 'Ash-7', 'AVLV'],
  ['pine-2', 'Pine-2', 'DUHP'],
  ['bloom-5', 'Bloom-5', 'JGRO'],
  ['surge-8', 'Surge-8', 'QMOM'],
  ['tide-3', 'Tide-3', 'SEIM'],
  ['current-6', 'Current-6', 'SEIQ'],
  ['spark-9', 'Spark-9', 'FMAG'],
  ['lodestar-2', 'Lodestar-2', 'MAGS'],
  ['apex-5', 'Apex-5', 'FPX'],
  ['launch-7', 'Launch-7', 'IPO'],
  ['gear-3', 'Gear-3', 'BOTZ'],
  ['road-8', 'Road-8', 'PAVE'],
  ['helix-6', 'Helix-6', 'XBI'],
] as const).map(([id, name, fund]): FundSource => ({
  kind: 'fund',
  fund,
  storageId: `etf-${fund.toLowerCase()}`,
  profile: profile(id, name, `https://www.nasdaq.com/market-activity/etf/${fund.toLowerCase()}`),
}));

export const roster: readonly PortfolioSource[] = [...vaults, ...funds];
export const retiredRoster: readonly PortfolioSource[] = retiredVaults;
