"""Read-only mainnet roster verification. Run with Python 3; no AWS access."""

import concurrent.futures
import datetime
import json
import time
import urllib.request

STATS = "https://stats-data.hyperliquid.xyz/Mainnet/"
INFO = "https://api.hyperliquid.xyz/info"
DAY = 86400_000


def request(url, body=None, max_bytes=48_000_000):
    headers = {"Content-Type": "application/json"} if body else {}
    data = json.dumps(body).encode() if body else None
    with urllib.request.urlopen(urllib.request.Request(url, data, headers), timeout=12) as res:
        raw = res.read(max_bytes + 1)
        if len(raw) > max_bytes:
            raise ValueError("response cap")
        return json.loads(raw)


def info(info_type, fields):
    return request(INFO, {"type": info_type, **fields}, max_bytes=8_000_000)


def verify(candidate, now):
    address = candidate["vaultAddress"].lower()
    details = info("vaultDetails", {"vaultAddress": address})
    if not details or details["vaultAddress"].lower() != address or details["isClosed"] or details["relationship"]["type"] != "normal":
        return "not an open standalone vault"
    if details["leader"].lower() != candidate["leader"].lower():
        return "listing/detail leadership mismatch"
    history = dict(details["portfolio"])
    account = dict(info("portfolio", {"user": address}))
    daily = history["day"]
    if len(daily["accountValueHistory"]) < 2 or not account["day"]["accountValueHistory"]:
        return "no portfolio history"
    latest = daily["accountValueHistory"][-1]
    account_latest = account["day"]["accountValueHistory"][-1]
    if min(float(latest[1]), float(account_latest[1])) <= 0 or min(latest[0], account_latest[0]) < now - 4 * 3600_000:
        return "stale or empty portfolio"
    fills = info("userFillsByTime", {"user": address, "startTime": now - 7 * DAY, "endTime": now, "aggregateByTime": False})
    fills = [f for f in fills if now - 7 * DAY <= f["time"] <= now and f.get("tid") and float(f["sz"]) > 0]
    if not fills:
        return "no executions in trailing 7d"
    last_fill = max(fills, key=lambda x: x["time"])
    return {
        "vault": address,
        "tvlRankValue": round(float(candidate["tvl"])),
        "dayReportedPnl": round(float(daily["pnlHistory"][-1][1]) - float(daily["pnlHistory"][0][1]), 2),
        "queriedFillCount": len(fills),
        "pageLatestFill": datetime.datetime.fromtimestamp(last_fill["time"] / 1000, datetime.timezone.utc).isoformat(),
        "pageExampleFillId": last_fill["tid"],
        "pageExampleSymbol": last_fill["coin"],
        "providerWindows": list(history),
        "parentOrChild": False,
    }


def main():
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        vaults_future = pool.submit(request, STATS + "vaults")
        board_future = pool.submit(request, STATS + "leaderboard")
        vaults = [x["summary"] for x in vaults_future.result()]
        board = {x["ethAddress"].lower() for x in board_future.result()["leaderboardRows"]}
        now = int(time.time() * 1000)
        children = {a.lower() for row in vaults if row["relationship"]["type"] == "parent"
                    for a in row["relationship"]["data"]["childAddresses"]}
        candidates = sorted(
            (x for x in vaults if not x["isClosed"] and x["relationship"]["type"] == "normal" and x["vaultAddress"].lower() not in children and float(x["tvl"]) > 0),
            key=lambda x: (-float(x["tvl"]), x["vaultAddress"].lower()),
        )[:60]
        print(json.dumps({"verifiedAt": datetime.datetime.fromtimestamp(now / 1000, datetime.timezone.utc).isoformat(),
                          "vaultRows": len(vaults), "leaderboardAddresses": len(board), "excludedChildAddresses": len(children)}), flush=True)
        result = []
        seen_addresses = set()
        seen_leaders = set()
        for offset in range(0, len(candidates), 4):
            batch = candidates[offset:offset + 4]
            verified = pool.map(lambda x: verify(x, now), batch)
            for candidate, evidence in zip(batch, verified):
                address = candidate["vaultAddress"].lower()
                leader = candidate["leader"].lower()
                if isinstance(evidence, str) or address in seen_addresses or leader in seen_leaders:
                    print(json.dumps({"skipped": address, "reason": evidence if isinstance(evidence, str) else "duplicate vault or operator"}), flush=True)
                    continue
                seen_addresses.add(address)
                seen_leaders.add(leader)
                evidence["addressAlsoInLeaderboard"] = address in board
                result.append(evidence)
                print(json.dumps({"rank": len(result), **evidence}), flush=True)
                if len(result) == 20:
                    return
        raise SystemExit("Fewer than 20 eligible portfolios verified; do not assign partial roster")


if __name__ == "__main__":
    main()
