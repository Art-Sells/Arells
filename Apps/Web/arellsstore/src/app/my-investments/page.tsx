import { permanentRedirect } from 'next/navigation';

/** My Investments sunsettled — permanent redirect to Home. */
export default function MyInvestmentsPage() {
  permanentRedirect('/');
}
