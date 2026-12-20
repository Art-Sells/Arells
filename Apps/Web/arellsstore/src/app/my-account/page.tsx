import { permanentRedirect } from 'next/navigation';

/** My Account bounce route sunsettled — permanent redirect to Home. */
export default function MyAccountPage() {
  permanentRedirect('/');
}
