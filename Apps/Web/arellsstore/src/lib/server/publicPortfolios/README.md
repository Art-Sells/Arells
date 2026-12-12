# Hyperliquid public vault snapshots

The roster is pinned, and the Arells profiles are presentation aliases, not identities of vault operators. To audit the selection, run `python3 src/lib/server/publicPortfolios/verify-roster.py` from the web app. The command reads live public endpoints only. Its output changes over time; do not silently reassign an existing alias based on a later ranking.

## Initial verification

At 03:59 UTC on December 9, 2026, the public [vault list](https://stats-data.hyperliquid.xyz/Mainnet/vaults) returned 9,482 entries and the [leaderboard](https://stats-data.hyperliquid.xyz/Mainnet/leaderboard) contained 47,589 distinct addresses. From the open standalone vaults ranked by TVL (address breaks ties), we took the first 20 with positive fresh equity from both `vaultDetails` and `portfolio` and at least one actual `userFillsByTime` execution in the trailing seven days. The seven known child vaults and their aggregate parent were excluded. Among eligible TVL ranks examined, three otherwise open vaults had no executions in the window and one shared an operator with a higher-ranked selection. All 20 selected source addresses are also present in the leaderboard. No PnL or ROI filter was used: eight selected vaults had positive daily source PnL at the check, ten had negative PnL at cent precision, and two were effectively flat.

In the pinned roster order, the seven-day queried page counts and example fill IDs were:

```
Kite/9    1425  335905497612377  BCH
Vesper-4  2000  210693685243039  HYPE
Patch-6    128  575733693885191  BTC
Relay-2   2000  803742080913304  AERO
Null-8     143  133381004173583  BTC
Mote-3     199  146888320312183  BTC
Sable-12    77   49246882801026  ALGO
Index-7     87 1061696333247586  HYPE
Orbit-5   2000  154260251185673  ZEC
Drift-3    572  327628169884754  LIT
Echo-17   2000  944768342097239  ZRO
Tandem-4   160  929750084302964  BTC
Fable-2    335  928862673481184  HYPE
Prism-8     97  51422469352932   ZEC
Lumen-4   1916  170224890720463  KAS
Axiom-9   2000  399748746112606  VVV
Morrow-6   326   41284098125554  HYPE
Atlas-11   185 1124600478806319  BTC
Pixel-13    13  189718524497732  STRK
Static-5   728  939973148512711  ADA
```

These are page counts, not exhaustive trade counts. A full query page can omit later fills. The production sync uses the separate latest-fills endpoint; at most 2,000 raw fills are examined at each observation. Older executions may be missed during unusually busy stretches or an outage. Only normalized recent executions are written, bounded to 300 and 14 days per latest snapshot, with at most 40 public. Hourly S3 objects retain their original bounded history. A close's displayed source PnL is not net after fees/funding or proof of a winning trade. Spot cost basis and builder-deployed perp collateral conversion are not inferred.

The production read path was also checked without S3 at 04:04 UTC for the first four vaults. It reconciled all four daily equity/PnL curves and ledger flows. For example, Kite/9 returned −$48,923.04 (−0.597%) and Vesper-4 +$128,614.55 (+1.637%). The actual sample spans were 23.21–24.88 hours and the latest-fill pages produced 1,555, 2,000, 212, and 2,000 normalized executions respectively before the storage cap.

## Operation

The authenticated scheduler invokes `syncPublicPortfolioSnapshots` every five minutes, then checks whether the feed can publish. Each sync leases at most four unfinished portfolios for the current UTC hour and a complete hour is skipped. A conditional S3 update spaces provider batches and handles retry/concurrent invocation. The S3 bucket role needs GetObject and PutObject for `ACF/public-portfolios/v1/*` and sufficient bucket permissions for S3 to return 404 on a missing object instead of 403. No provider-side writes or credentials are used. Hourly objects are immutable, and latest publication can recover on a later invocation if a crash interrupts it. Upstream or storage errors do not erase the last success; public reads return null when no usable snapshot exists or the last observation is over six hours old. Consider a bucket lifecycle for the `hourly/` keys according to the product retention policy.

The profile's daily amount must reconcile exchange cumulative PnL with opening/closing equity and known net vault flows over the sampled 23–26 hour window. Daily percentage uses Modified Dietz (time-weighted cash flows in the denominator); an insufficient base or uncertain coverage gives null. The feed separately calculates returns near both midnights of the same completed UTC day, using observations within 90 minutes of each boundary. Both calculations preserve the actual `periodStart` and `periodEnd`. Weekly and monthly amounts require adequate provider curve coverage. Three-month and one-year amounts use the lifetime PnL curve only when it spans the requested boundary and has a nearby sample and adequate coverage; otherwise they are unavailable. No follower or vault operator profiles, addresses, names, or raw ledger events are persisted or exposed by the adapter.
