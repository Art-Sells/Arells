import { permanentRedirect } from 'next/navigation';

/** Asset pages sunsettled — permanent redirect to Home. */
export default function Page() {
  permanentRedirect('/');
}

