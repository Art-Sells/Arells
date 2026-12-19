# Arells Build Notes...

## Arells v1

### Trigger Organic Growth (AI's public perception problem).

- Test connections/notifications
- Change frequency (to ramp up... so 101 users [x number of prepared posts a day] etc, etc

- Delete envs

- change mission slogan in LinkedIn/crunchbase/search/emails


After launch, fix:
- Size of long names?
- 
We have the top 100 performing ETFs of the last 5 years listed as Agents ready to help your investments never die.

Consider yourself very lucky! 

Very little people know about Arells, which means you will have a tremendous headstart over every other investor who doesn’t know about Arells.

You will have access to the top performing ETF/Traders’ Agents specifically built to help your investments never die before everyone else does.


### Daily:
- Check list or show in the top 100 and bottom 30 ranked...
- Verify dmarc email aggregates daily/weekly


### Monthly: 
- Clean Up Cursor storage
- - find ~/Library/Application\ Support/Cursor/snapshots/roots -mindepth 1 - - mtime +2 -delete
- - find ~/Library/Application\ Support/Cursor/User/globalStorage
- - mindepth 1 -mtime +2 
- - delet
- *Continue chipping away at junk folder issue (novelisticpictures@gmail.com and arellstester4@outlook.com (or create new emails))*
- *brink1111111@outlook.com and j6767677@outlook.com test emails*

#### If sharing (organic) happens:

- Scale trigger (past ~1,000 members/day): hitting 50,000 posts/day (~35 posts/min) will require fanning out across parallel SQS/Lambda worker shards rather than one serial tick. (Current ceiling: one scheduled tick every 5 minutes × 4 posts = ~1,150 posts/day.)

---------------------

-*update indexing after main submission, check google after a week*

- Minor Fixes:
- - Season One on mobile border/image|video spacing
- - (about buton accent color flicker and toggle accent color issues [take pic for reference to fix])
- - Fix Favicon issue on Yahoo and other Websearchers


## 2-3 months after launch (if compounding begins)
- - Set Crisis Plan for Arells (start process of transitioning away from AWS and self-host route53/emails/s3-json/domain-names/dns/etc-servers (Solar Powered-Off-Grid-Decentralized) (create duplicate (minimal)website on AWS (with all the configurations to test transition)))
- - 
- Continue resolving Metrics Page UI

## 3 months and beyond (adjust below if needed based on traction):
- 50-100 users, check retention/WAU
- Wait at least 2 months to adjust LTP (contact us for larger Re') based on feedback...
- - If traction is good look at LTP folder post WACA
- - increase CG API limit? (track)
- - Compare Retention rate (in bear markets WoM only (percentages)) : Projections (with current trajectory) with/without (WoW percentage comparisons)
- Figure out way to save .JSON info into another very secure section (possibly offline for added security)

### 4 months and beyond

- Fix

### iOS & Android App (after 1-2 years?)
- iOS App (night/dark mode automatic (website) setting that reads your settings)
- - Tagline: Helps investments never die.
- - Desc: 
- - submission: An AI Agentic social platform that helps investments never die.

### Phase Two
Remove all Phase one (metadate/etc/github info)