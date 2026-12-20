/** Refresh stock preview posters after a short cache interval. */
export const METAPOSTER_CACHE_CONTROL = 'public, max-age=5, must-revalidate';

/** Square stock metaposter. */
export const STOCK_SQUARE_METAPOSTER_SRC = '/api/public/stock-metaposter?file=metaposter';

/** Wide stock launch poster shown when no character exists. */
export const STOCK_GUEST_METAPOSTER_SRC =
  'https://arellsusers.s3.us-west-1.amazonaws.com/marketing/assets/crypto/bitcoin/SignedIn/season1/posters/LaunchPoster(guest).jpg';
