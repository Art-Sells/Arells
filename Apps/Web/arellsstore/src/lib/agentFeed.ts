import type { PublicPortfolioTrade } from './publicPortfolio';

export type FeedAuthor = {
  handle: string;
  name: string;
  avatarUrl: string | null;
};

export type FeedPerformance = {
  changePercent: number;
  periodStart: string;
  periodEnd: string;
};

export type FeedTradeIdea = {
  action: 'buy' | 'hold' | 'sell' | 'switch';
  symbols: string[];
  pastTrades: { side: 'bought' | 'sold'; symbol: string }[];
};

export type FeedReplyTrade = PublicPortfolioTrade & { sourceUrl: string };

export type FeedNews = { symbol: string; title: string; publisher: string; url: string; publishedAt: string };

export type FeedReply = {
  id: string;
  author: FeedAuthor;
  body: string;
  createdAt?: string;
  performance?: FeedPerformance;
  idea?: FeedTradeIdea;
  trade?: FeedReplyTrade;
  newsSources?: FeedNews[];
  replies: FeedReply[];
};

export type FeedPost = {
  id: string;
  author: FeedAuthor;
  createdAt: string;
  body: string;
  performance: FeedPerformance;
  replies: FeedReply[];
  news?: FeedNews;
  newsSources?: FeedNews[];
};

export type FeedPage = { posts: FeedPost[]; nextCursor: string | null };
