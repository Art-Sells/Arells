/** Pure inline SVG icons using `currentColor` — no PNG masks, filters, or blend modes. */

export function HomeIcon({ size = 22 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      <path d="M2.5 11.5L12 3.2L21.5 11.5" />
      <path d="M5 9.5V20.5H9.6V13.2H14.4V20.5H19V9.5" />
    </svg>
  );
}

export function ProfileIcon({ size = 22 }: { size?: number | string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="butt"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9.5" />
      <circle cx="12" cy="9.4" r="3.1" />
      <path d="M7.2 17.6A5.2 5.2 0 0 1 16.8 17.6" />
    </svg>
  );
}

export function NotificationsIcon({ size = 22 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18.2 14.2V10A6.2 6.2 0 0 0 5.8 10V14.2L4.2 17.2A.9.9 0 0 0 5 18.5H19A.9.9 0 0 0 19.8 17.2Z" />
      <path d="M9.6 18.5A2.4 2.4 0 0 0 14.4 18.5" />
    </svg>
  );
}

export function EditIcon({ size = 17 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 4.5H6.5A2.5 2.5 0 0 0 4 7V17.5A2.5 2.5 0 0 0 6.5 20H17A2.5 2.5 0 0 0 19.5 17.5V10.5" />
      <path d="M19.8 4.2L11.2 12.8L10.4 14.1L11.7 13.3L20.3 4.7Z" fill="currentColor" />
    </svg>
  );
}
