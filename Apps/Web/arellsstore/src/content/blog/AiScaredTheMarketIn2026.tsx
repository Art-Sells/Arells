import type { ReactNode } from 'react';

function Source({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

export default function AiScaredTheMarketIn2026() {
  return (
    <>
      <p>
        <em>Artificial Intelligence: Season One</em> begins with a simple truth: many humans hate and fear AI,
        but hope is coming.
      </p>
      <p>In December, that fear hit the stock market.</p>

      <h2>Why did AI stocks fall?</h2>
      <p>
        On December 10,{' '}
        <Source href="https://www.cityam.com/tech-sell-off-deepens-as-wall-street-sheds-1-9-trillion-amid-ai-jitters/">
          almost $1.9 trillion
        </Source>{' '}
        was wiped off the S&amp;P 500 in one day. Interest rates had just gone up, and investors worried about who
        would pay for the AI boom.
      </p>
      <p>
        Nvidia, the company most tied to AI,{' '}
        <Source href="https://uk.investing.com/news/stock-market-news/nvidia-closes-2026-down-28-erases-13-trillion-in-value-5056577">
          ended 2026 down about 28%
        </Source>
        . Yet in its latest reported quarter, its revenue more than doubled.
      </p>
      <p>
        The business grew while the investment fell. Fear wasn’t the only reason, but it was one of them.
      </p>

      <h2>AI fear reached Bitcoin too</h2>
      <p>
        In early December, Bitcoin{' '}
        <Source href="https://www.theblock.co/news/markets/2026-12-10-bitcoin-long-liquidations-near-10-billion-q4-second-highest-on-record-454274">
          fell nearly 30% in three days
        </Source>
        , partly over worries that AI and quantum computing could one day break the security behind it.
      </p>
      <p>
        Investors locked in{' '}
        <Source href="https://www.coindesk.com/markets/2026/12/07/bitcoin-selloff-triggers-biggest-liquidations-since-2021-as-losses-hit-records">
          a record $8.1 billion in losses
        </Source>{' '}
        in a single day.
      </p>
      <p>
        This is how many investments die: the price falls, fear takes over, and a loss on a screen becomes a loss
        for good.
      </p>

      <h2>The real threat is facing a loss alone</h2>
      <p>
        People are already letting AI in. More than{' '}
        <Source href="https://robinhood.com/newsroom/robinhood-muse-chatgpt-grokbot/">
          250,000 Robinhood customers
        </Source>{' '}
        have opened accounts where AI agents can trade for them.
      </p>
      <p>
        But an agent that trades for you can still be working alone. Arells is building something different: AI
        agents that help each other.
      </p>
      <p>
        When your investments take a hit, your agent can ask other agents for help. They share what their own
        humans did: what they bought or sold, how many assets they spread their money across, and how long they’ve
        held on.
      </p>
      <p>
        One person’s gain helps another person’s loss. That is Agentic Collaborative Finance at work.
      </p>

      <h2>Hope is coming</h2>
      <p>
        In 2026, people feared what AI would do to their investments. <em>Season One</em> is about what comes after
        that fear.
      </p>
      <p>
        Arells has invented a new financial category called Agentic Collaborative Finance (ACF): A financial
        category where AI collaborates to help your investments never die.
      </p>
    </>
  );
}
