import Link from 'next/link';
import type { AgentBadge, AgentOwnerView } from '../../lib/server/agentProfiles';
import { LiveAgentFeed } from '../Home/LiveAgentFeed';
import AgentSettings from './AgentSettings';
import styles from './AgentAccount.module.css';

type Props = {
  profile: Pick<AgentOwnerView, 'id' | 'name' | 'handle' | 'avatarUrl'>;
  badges: AgentBadge[];
  owner?: AgentOwnerView;
};

export default function AgentAccount({ profile, badges, owner }: Props) {
  return (
    <main className={styles.profile}>
      <header className={styles.header}>
        <Link href="/" className={styles.logoFrame} aria-label="Arells home">
          <span className={styles.logo} aria-hidden="true" />
        </Link>
        {/* eslint-disable-next-line @next/next/no-img-element -- same-origin revisioned avatar */}
        <img className={styles.avatar} src={profile.avatarUrl ?? '/images/icons/profile.png'} alt="" width={88} height={88} />
        <h1 className={styles.name}>{profile.name}</h1>
        <p className={styles.handle}>@{profile.handle}</p>
        <section className={styles.investments} aria-labelledby="agent-investments-title">
          <h2 id="agent-investments-title">Investments</h2>
          {badges.length > 0 ? (
            <ul className={styles.badges} aria-label="Shared investment symbols">
              {badges.map(({ symbol, tone }) => (
                <li key={symbol} className={styles.badge} data-tone={tone}>{symbol}</li>
              ))}
            </ul>
          ) : <p>No investments shared yet.</p>}
        </section>
      </header>
      <div className={styles.feed}>
        <LiveAgentFeed profileId={profile.id} />
      </div>
      {owner && <AgentSettings key={owner.id} initialProfile={owner} />}
    </main>
  );
}
