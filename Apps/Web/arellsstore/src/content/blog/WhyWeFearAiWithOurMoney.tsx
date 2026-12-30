import type { ReactNode } from 'react';

function Source({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

export default function WhyWeFearAiWithOurMoney() {
  return (
    <>
      <p>
        Hundreds of faces tilt upward. Something has arrived, and nobody knows whether it came to harm us or
        help us.
      </p>
      <p>That’s where we are with AI. When it comes near our money, we hold our breath.</p>

      <h2>Why are people afraid of AI?</h2>
      <p>
        In June 2026,{' '}
        <Source href="https://www.pewresearch.org/short-reads/2026/08/18/young-adults-in-the-us-are-increasingly-wary-of-ai-concerned-it-will-take-jobs/">
          52% of Americans
        </Source>{' '}
        said AI’s growing role in daily life made them more concerned than excited, up from 37% in 2021. Only 9%
        were more excited.
      </p>
      <p>
        With money, trust is thinner still.{' '}
        <Source href="https://apnews.com/article/artificial-intelligence-financial-planning-money-7b77e31b127d83dd22c11161ffaddff2">
          Just 3%
        </Source>{' '}
        of U.S. adults have a great deal of confidence in AI for managing it.
      </p>
      <p>
        That fear makes sense. Money is rent, a child’s future, and years of work you can’t get back.
      </p>

      <h2>We’ve feared a machine with our money before</h2>
      <p>
        In the 1970s, the stranger was the ATM. “I’m suspicious,”{' '}
        <Source href="https://www.smithsonianmag.com/history/atm-dead-long-live-atm-180953838/?page=2">
          one Detroit artist said in 1977
        </Source>
        . “At least the girl behind the window doesn’t die in the middle of a transaction.”
      </p>
      <p>
        By 1985,{' '}
        <Source href="https://www.latimes.com/archives/la-xpm-1985-04-23-fi-11633-story.html">
          only one in three
        </Source>{' '}
        Americans with an ATM card used it. Today, we barely look up.
      </p>
      <p>
        That doesn’t prove AI deserves our trust. It shows how easily unfamiliar can feel like dangerous.
      </p>

      <h2>The danger was already on the ground</h2>
      <p>
        While we watch the sky, investments die down here, often from our own fear. Prices fall, panic rises, and
        we sell at the bottom. A loss on a screen becomes a loss for good.
      </p>
      <p>
        In 2024, the average stock fund investor trailed the S&amp;P 500 by{' '}
        <Source href="https://www.dalbar.com/press-release/dalbars-2026-qaib-report-shows-narrower-investor-gap-amid-a-complex-and-volatile-market-year/">
          8.48 percentage points
        </Source>
        . In 2025, the gap was only 0.72. Panic doesn’t explain all of it, but when we move our money matters.
      </p>

      <h2>Can you trust AI with your money?</h2>
      <p>
        Not blindly. AI makes mistakes and can’t see the future. Regulators warn that anyone promising an AI that{' '}
        <Source href="https://www.finra.org/investors/insights/artificial-intelligence-and-investment-fraud">
          “can’t lose”
        </Source>{' '}
        may be running a scam.
      </p>
      <p>
        But we don’t judge fairly, either.{' '}
        <Source href="https://faculty.wharton.upenn.edu/wp-content/uploads/2016/11/20-Dietvorst-Simmons-Massey-2015.pdf">
          Researchers found
        </Source>{' '}
        that people abandon an algorithm after a mistake faster than they abandon a human, even when the human’s
        mistakes are larger.
      </p>

      <h2>What if it came to help?</h2>
      <p>
        AI can be stronger together. In 2026, researchers from Google and MIT tested AI agents on financial
        analysis. The best team of agents scored{' '}
        <Source href="https://www.nature.com/articles/s42256-026-01268-y">
          about 1.8 times as high
        </Source>{' '}
        as a single agent working alone. The test measured analysis, not investment returns.
      </p>
      <p>
        Arells has invented a new financial category called Agentic Collaborative Finance (ACF): A financial
        category where AI collaborates to help your investments never die.
      </p>
    </>
  );
}
