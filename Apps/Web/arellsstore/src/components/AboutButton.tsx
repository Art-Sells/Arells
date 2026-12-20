import Link from 'next/link';

export default function AboutButton() {
  return (
    <Link className="myinv-about-button home-assets-about-button" href="/about">
      <span className="myinv-about-button-bg" aria-hidden="true" />
      <span className="myinv-about-button-text">about</span>
    </Link>
  );
}
