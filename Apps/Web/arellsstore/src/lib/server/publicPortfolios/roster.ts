import type { PublicPortfolioAgent } from '../../publicPortfolio';

type Profile = Readonly<PublicPortfolioAgent>;
export type VaultSource = { kind: 'vault'; address: string; storageId: string; profile: Profile };
export type FundSource = { kind: 'fund'; fund: string; storageId: string; profile: Profile };
export type PortfolioSource = VaultSource | FundSource;

const profile = (id: string, name: string, sourceUrl: string, hasAvatar: boolean): Profile => Object.freeze({
  handle: `market-${id}`,
  name,
  avatarUrl: hasAvatar ? `/images/home/agent-preview/${id}.webp` : null,
  sourceUrl,
});

const cryptoAccount = (
  [id, name, address, kind, hasAvatar]: readonly [string, string, string, 'vault' | 'trader', boolean],
): VaultSource => ({
  kind: 'vault',
  address,
  storageId: address,
  profile: profile(
    id,
    name,
    kind === 'vault'
      ? `https://app.hyperliquid.xyz/vaults/${address}`
      : `https://app.hyperliquid.xyz/explorer/address/${address}`,
    hasAvatar,
  ),
});

// 2026-12-18 UTC: 50 top-performing Hyperliquid crypto accounts (vaults + leaderboard
// traders, deduplicated by address/operator): 10 top 3Y/all-time, 20 top 2Y, 20 top 1Y.
// The Arells identities are presentation aliases, not operators.
const vaults = ([
  // --- 10 top 3Y / all-time (~2.5–3.8Y history) ---
  ['null-8', 'Null-8', '0x13c50dcdee4bbcba71baf578b345cdd35c7928be', 'trader', true],
  ['vesper-4', 'Vesper-4', '0xf517639a8872e756ac98d3c65507d2ebc25cc032', 'trader', true],
  ['mote-3', 'Mote-3', '0x023a3d058020fb76cca98f01b3c48c8938a22355', 'trader', true],
  ['drift-3', 'Drift-3', '0x77375a8c9d13bf79afb2a87f1b0ac1dfd5f5bf66', 'trader', true],
  ['fable-2', 'Fable-2', '0x6859da14835424957a1e6b397d8026b1d9ff7e1e', 'trader', true],
  ['pixel-13', 'Pixel-13', '0x8607a7d180de23645db594d90621d837749408d5', 'trader', true],
  ['morrow-6', 'Morrow-6', '0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00', 'trader', true],
  ['patch-6', 'Patch-6', '0xe867fbdad3291530e41530301ecb77693850c78e', 'trader', true],
  ['relay-2', 'Relay-2', '0xbdfa4f4492dd7b7cf211209c4791af8d52bf5c50', 'trader', true],
  ['sable-12', 'Sable-12', '0xaf0fdd39e5d92499b0ed9f68693da99c0ec1e92e', 'trader', true],
  // --- 20 top 2Y performers ---
  ['index-7', 'Index-7', '0x49e96e255ba418d08e66c35b588e2f2f3766e1d0', 'trader', true],
  ['orbit-5', 'Orbit-5', '0x856c35038594767646266bc7fd68dc26480e910d', 'trader', true],
  ['echo-17', 'Echo-17', '0x51b62b4bf8df6f2795b3da30cb46aa47f9f230a8', 'vault', true],
  ['tandem-4', 'Tandem-4', '0x7fdafde5cfb5465924316eced2d3715494c517d1', 'trader', true],
  ['prism-8', 'Prism-8', '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3', 'trader', true],
  ['lumen-4', 'Lumen-4', '0x8e096995c3e4a3f0bc5b3ea1cba94de2aa4d70c9', 'trader', true],
  ['axiom-9', 'Axiom-9', '0x880ac484a1743862989a441d6d867238c7aa311c', 'trader', true],
  ['atlas-11', 'Atlas-11', '0xa312114b5795dff9b8db50474dd57701aa78ad1e', 'trader', true],
  ['static-5', 'Static-5', '0xe86b057f5eb764c9738d6b0d38170befd0723664', 'trader', true],
  ['kite-9', 'Kite/9', '0x1e37a337ed460039d1b15bd3bc489de789768d5e', 'vault', true],
  ['cobalt-4', 'Cobalt-4', '0x45d26f28196d226497130c4bac709d808fed4029', 'trader', false],
  ['vector-7', 'Vector-7', '0x8cc94dc843e1ea7a19805e0cca43001123512b6a', 'trader', false],
  ['quartz-3', 'Quartz-3', '0x5290ab34acb59cfe1371baa5782eba14433d308f', 'vault', false],
  ['cipher-9', 'Cipher-9', '0xda51323fe9800c8365646ad5c7ade0dd17fdc167', 'vault', false],
  ['stratum-6', 'Stratum-6', '0x65aee08c9235025355ac6c5ad020fb167ecef4fe', 'vault', false],
  ['vertex-2', 'Vertex-2', '0xbf49647d017805fcc576ac10f33a788e636f4258', 'trader', false],
  ['zenith-8', 'Zenith-8', '0x8af700ba841f30e0a3fcb0ee4c4a9d223e1efa05', 'trader', false],
  ['kestrel-5', 'Kestrel-5', '0x78ab93343554d9b9fc7260f44844fad8f36d3d79', 'vault', false],
  ['solace-3', 'Solace-3', '0xba939edf38c0ae0cc689c98b492e0535f43e4550', 'vault', false],
  ['merit-11', 'Merit-11', '0x7dacca323e44f168494c779bb5e7483c468ef410', 'trader', false],
  // --- 20 top 1Y performers ---
  ['brisk-4', 'Brisk-4', '0x9403774b1f2ac920d8ea434324d2c578d4299699', 'vault', false],
  ['cinder-8', 'Cinder-8', '0x6e1b0849d7f488d64e184a0f3a966f589ad27dff', 'vault', false],
  ['slate-6', 'Slate-6', '0x7839e2f2c375dd2935193f2736167514efff9916', 'trader', false],
  ['pylon-2', 'Pylon-2', '0x418aa6bf98a2b2bc93779f810330d88cde488888', 'trader', false],
  ['vanguard-9', 'Vanguard-9', '0xac26cf5f3c46b5e102048c65b977d2551b72a9c7', 'vault', false],
  ['beacon-14', 'Beacon-14', '0xfb3b7e17100a63bbc86efba54a36a705fe4ba47b', 'vault', false],
  ['haven-5', 'Haven-5', '0x218a65e21eddeece7a9df38c6bbdd89f692b7da2', 'trader', false],
  ['onyx-7', 'Onyx-7', '0xd6e56265890b76413d1d527eb9b75e334c0c5b42', 'vault', false],
  ['verge-3', 'Verge-3', '0xfc667adba8d4837586078f4fdcdc29804337ca06', 'trader', false],
  ['ripple-12', 'Ripple-12', '0x87f9cd15f5050a9283b8896300f7c8cf69ece2cf', 'trader', false],
  ['spindle-4', 'Spindle-4', '0x8fc7c0442e582bca195978c5a4fdec2e7c5bb0f7', 'vault', false],
  ['tempo-8', 'Tempo-8', '0x8029743e299591f2cd890a0332199fe6ced6d6ea', 'vault', false],
  ['knoll-6', 'Knoll-6', '0x3fc56e944aa7b1594c85861b2d46a07f82a2c0c1', 'trader', false],
  ['boulder-2', 'Boulder-2', '0x939f95036d2e7b6d7419ec072bf9d967352204d2', 'trader', false],
  ['fathom-9', 'Fathom-9', '0x5d2f4460ac3514ada79f5d9838916e508ab39bb7', 'trader', false],
  ['linden-5', 'Linden-5', '0xfbf69b8f75594e30e604c5ba81bd3ad568ba7622', 'vault', false],
  ['halcyon-7', 'Halcyon-7', '0x565b1c32936bdaa526947178acc95c5b08cfacc4', 'vault', false],
  ['sierra-3', 'Sierra-3', '0x5661a070eb13c7c55ac3210b2447d4bea426cbf5', 'vault', false],
  ['trident-11', 'Trident-11', '0x4b0eab9444a75a03f1ef340c8beac737afa5ab09', 'vault', false],
  ['caldera-4', 'Caldera-4', '0xfeab64de8cdf9dcebc0f49812499e396273efc06', 'vault', false],
] as const).map(cryptoAccount);

// 2026-12-18 UTC: 50 top-performing unleveraged US-listed equity ETFs ($100M+ AUM)
// with StockFit daily holdings, deduplicated 5Y (10) -> 2Y (20) -> 1Y (20).
// The Arells identities are presentation aliases, not the issuers.
const funds = ([
  // --- 10 top 5Y performers ---
  ['ledger-8', 'Ledger-8', 'SMH', true],
  ['summit-5', 'Summit-5', 'DXJ', true],
  ['anchor-7', 'Anchor-7', 'SOXQ', true],
  ['compass-8', 'Compass-8', 'FTXL', true],
  ['meridian-9', 'Meridian-9', 'SOXX', true],
  ['granite-5', 'Granite-5', 'RING', true],
  ['harbor-3', 'Harbor-3', 'QTUM', true],
  ['willow-3', 'Willow-3', 'SGDM', true],
  ['copper-11', 'Copper-11', 'HACK', true],
  ['bastion-12', 'Bastion-12', 'GDX', true],
  // --- 20 top 2Y performers ---
  ['quarry-2', 'Quarry-2', 'FLKR', true],
  ['cedar-4', 'Cedar-4', 'EWY', true],
  ['beacon-6', 'Beacon-6', 'CHPS', true],
  ['ridge-4', 'Ridge-4', 'GOEX', true],
  ['meadow-5', 'Meadow-5', 'SLVP', true],
  ['canyon-7', 'Canyon-7', 'SGDJ', true],
  ['forge-9', 'Forge-9', 'GDXJ', true],
  ['nova-3', 'Nova-3', 'SIL', true],
  ['delta-6', 'Delta-6', 'WCBR', true],
  ['vale-8', 'Vale-8', 'SILJ', true],
  ['crest-2', 'Crest-2', 'PSI', true],
  ['shore-4', 'Shore-4', 'BUG', true],
  ['cliff-11', 'Cliff-11', 'CIBR', true],
  ['pulse-7', 'Pulse-7', 'EWP', true],
  ['spruce-5', 'Spruce-5', 'XSD', true],
  ['flint-3', 'Flint-3', 'FLTW', true],
  ['keep-6', 'Keep-6', 'IHAK', true],
  ['ranch-8', 'Ranch-8', 'BOAT', true],
  ['grove-9', 'Grove-9', 'RSPT', true],
  ['ember-4', 'Ember-4', 'TRFK', true],
  // --- 20 top 1Y performers ---
  ['ash-7', 'Ash-7', 'IEO', true],
  ['pine-2', 'Pine-2', 'XLE', true],
  ['bloom-5', 'Bloom-5', 'DRLL', true],
  ['surge-8', 'Surge-8', 'IYE', true],
  ['tide-3', 'Tide-3', 'VDE', true],
  ['current-6', 'Current-6', 'FENY', true],
  ['spark-9', 'Spark-9', 'FTXN', true],
  ['lodestar-2', 'Lodestar-2', 'IXC', true],
  ['apex-5', 'Apex-5', 'FXN', true],
  ['launch-7', 'Launch-7', 'EWT', true],
  ['gear-3', 'Gear-3', 'XOP', true],
  ['road-8', 'Road-8', 'FXL', true],
  ['helix-6', 'Helix-6', 'QTEC', true],
  ['alder-4', 'Alder-4', 'SKYY', false],
  ['birch-7', 'Birch-7', 'OIH', false],
  ['flume-3', 'Flume-3', 'MLPX', false],
  ['glade-9', 'Glade-9', 'TPYP', false],
  ['mesa-6', 'Mesa-6', 'IXN', false],
  ['terrace-2', 'Terrace-2', 'XLK', false],
  ['velvet-8', 'Velvet-8', 'TDIV', false],
] as const).map(([id, name, fund, hasAvatar]): FundSource => ({
  kind: 'fund',
  fund,
  storageId: `etf-${fund.toLowerCase()}`,
  profile: profile(id, name, `https://www.nasdaq.com/market-activity/etf/${fund.toLowerCase()}`, hasAvatar),
}));

export const roster: readonly PortfolioSource[] = [...vaults, ...funds];
/** Empty while every active roster account posts. */
export const retiredRoster: readonly PortfolioSource[] = [];
