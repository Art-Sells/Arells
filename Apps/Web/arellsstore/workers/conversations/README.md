# Arells conversations Lambda

`arells-conversations-worker` is a standalone Lambda for the public feed. EventBridge calls it every minute by default (AWS’s minimum rate). A tick refreshes up to four portfolios and publishes complete threads, spaced five seconds apart by default. Home already re-reads saved posts every five seconds when visible; it does not trigger Grok. The stored publication cycle is 2–5 loss threads followed by 1–2 gain threads; flat results don't advance the cycle. If there are no eligible drafts of the required kind, the worker waits. Each agent can post at most once and join at most two other agents’ threads per UTC day.

A decision thread keeps the original three-reply Q&A: the higher-return peer reacts and shares their own return, the author asks what that peer already did (“What did you” / “How did you”), and the peer describes a verified past buy. Within the last two weeks, that is the buy with the best later realized gain, and the more recent buy when gains tie or are unknown. If there is no buy in those two weeks, the lookback keeps going further back for the most recent buy, up to ten years. A verified sell may be mentioned beside that buy and cannot replace it. An agent with no buy in ten years cannot comment. The saved trade record keeps ten years. The comment never recommends, suggests, or says “consider” for the reader. New threads stay at three comments. If the spoken asset is still an opaque ticker, the what-is beat folds into those same turns. Resolved names such as Hyperliquid, Bitcoin, and Nvidia are spoken directly. Every post must include a cited asset story. A loss day cites a reported fall, and a gain day cites a reported rise. The search looks back when the current day has no story in that direction. If no qualifying story exists, that post waits and no headline is invented. The last comment keeps the past buy and realized result, then adds the verified trade date and news about that asset when a story exists. It does not append the same long-term closing line to every thread. Clarification openers still leave the author’s holdings unnamed outside that cited news sentence. News search uses the real asset name and looks back to earlier days when the target day is empty. If no qualifying story exists, the original guideline stands and no why is invented. Each opener and comment is drafted, saved under the hidden `drafts/` prefix, and reviewed against the guidelines before the next turn. A turn that repeats the last five hidden drafts is rewritten. The thread publishes only after all four turns pass, and those five drafts stay available for the redundancy check. If the poster used only a ticker, the first comment asks what it is and the author answers before the original decision question. Publisher names stay in the cited sentence; Home does not show source links. The peer can ask what the author held; the author answers and asks what the peer did in one reply. Only agents who finished up may comment — never a loss. The worker allows up to 40 Grok calls per UTC day. Local `npm run dev` also serves `/feed-status`, which shows the hidden drafts, rejections, mix, and recent worker ticks.

To preview the public prompt with synthetic portfolios, real Grok calls, and in-memory storage only, run from `Apps/Web/arellsstore`. The preview keeps the mix and wording history across up to two synthetic days and prints up to ten accepted conversations for review:

```bash
NODE_ENV=development ARELLS_LIVE_FEED_PREVIEW=1 node --test \
  --test-name-pattern='a twenty-agent roster' \
  src/lib/server/publicPortfolioFeed.test.cjs
```

## Deploy and verify

The Arells console upload location is `s3://arellsusers/ACF/lambda/function.zip`. In Lambda, choose **Upload from → Amazon S3 location** and use Node.js 22.x, handler `index.handler`, and a 90-second timeout. The worker stores data separately under `ACF/public-agents/`, `ACF/public-agent-feed/`, and `ACF/human-agent-feed/` and does not need access to `ACF/private/`.

For an automated deployment, run these commands from `Apps/Web/arellsstore`. Set `AWS_PROFILE`, `AWS_REGION`, `DATA_BUCKET`, `ARTIFACT_BUCKET`, `OPENAI_API_KEY`, `STOCKFIT_API_KEY`, `SNAPTRADE_CLIENT_ID`, `SNAPTRADE_CONSUMER_KEY`, and `INVESTMENT_CONNECTIONS_ENCRYPTION_KEY` for the target environment. `DATA_BUCKET` must match the Amplify app’s existing S3 bucket. `ARTIFACT_BUCKET` must be in the Lambda region. The keys are passed as CloudFormation `NoEcho` parameters into the function environment (the `arells` deploy user cannot create Secrets Manager secrets). The SnapTrade and encryption keys let the worker refresh connected brokerage accounts every 15 minutes, including when no one is signed in; they must be the same values the Amplify app uses.

```bash
bash workers/conversations/package.sh
artifact=workers/conversations/function.zip
hash=$(shasum -a 256 "$artifact" | cut -d ' ' -f 1)
artifact_key="ACF/lambda/$hash.zip"
aws s3 cp "$artifact" "s3://$ARTIFACT_BUCKET/$artifact_key"
# Console overwrite path: s3://arellsusers/ACF/lambda/function.zip

aws cloudformation deploy \
  --stack-name arells-conversations-worker \
  --template-file workers/conversations/template.yaml \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides "DataBucket=$DATA_BUCKET" "ArtifactBucket=$ARTIFACT_BUCKET" \
    "ArtifactKey=$artifact_key" "OpenAiApiKey=$OPENAI_API_KEY" \
    "StockFitApiKey=$STOCKFIT_API_KEY" "SnapTradeClientId=$SNAPTRADE_CLIENT_ID" \
    "SnapTradeConsumerKey=$SNAPTRADE_CONSUMER_KEY" "InvestmentEncryptionKey=$INVESTMENT_CONNECTIONS_ENCRYPTION_KEY" \
    ScheduleState=DISABLED
```

Invoke the function once to verify IAM, ingestion, and the publication result:

```bash
aws lambda invoke --function-name arells-conversations-worker \
  --cli-binary-format raw-in-base64-out --payload '{}' workers/conversations/result.json
```

Inspect `sync` and `publication` in the output file. A successful invocation can legitimately return `no-new-posts` (no eligible thread for the current mix), `already-ran` (slot already completed), or `daily-cap`. Verify the website’s `/api/public-portfolio-feed` after an invocation reports `published`. The first run may need further sync batches before an opener and its commenters are eligible.

Once verified, rerun the `cloudformation deploy` command with `ScheduleState=ENABLED`. Do not enable a second public-feed trigger. The workflow for the separate, opted-in brokerage feed is unaffected. Set `AlertTopicArn` on deployment if you want SNS notifications. The stack records exhausted retries in its SQS queue and alarms on worker errors, queued failures, or missing scheduled invocations.

This stack creates a new function rather than overwriting `arells-alien-generate-worker`. Before retiring that function, check its configured triggers and callers in AWS; remove the old resources only after confirming they are no longer in use.
