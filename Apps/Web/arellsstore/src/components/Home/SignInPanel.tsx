import Link from 'next/link';
import styles from './SignInPanel.module.css';

export default function SignInPanel({ className }: { className?: string }) {
  return (
    <aside className={className ? `${styles.panel} ${className}` : styles.panel} aria-label="Sign in">
      <Link
        href="/signin"
        className="auth-submit auth-submit--accent auth-submit--signup-page asset-range-button myinv-range-button home-assets-show-more-button home-guest-signin-button"
      >
        Sign In
      </Link>
    </aside>
  );
}
