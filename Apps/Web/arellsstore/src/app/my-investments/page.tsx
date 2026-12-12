import { permanentRedirect } from 'next/navigation';

export default function MyInvestmentsPage() {
  permanentRedirect('/my-account');
}
