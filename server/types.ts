export type Kind = 'ebook' | 'audiobook';
export type RequestStatus =
  | 'searching' | 'choose' | 'not_found' | 'downloading' | 'pick_files' | 'importing' | 'docked' | 'done' | 'failed';

export interface Card {
  id: number;
  slug: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  cover: string | null;
  color: string | null;
  rating: number | null;
  ratingsCount: number;
  readers: number;
  releaseDate: string | null;
  year: number | null;
  compilation: boolean;
  series: { id: number; name: string; position: number | null } | null;
  hasEbook: boolean;
  hasAudio: boolean;
}

export interface Owned { id: number; formats: string[]; kinds: string[]; url: string | null; entries: { id: number; title: string; authors: string[]; formats: string[] }[] }

export interface ShelfCard extends Omit<Card, 'id'> {
  /** Hardcover id, or null for a BookOrbit book that Hardcover doesn't know. */
  id: number | null;
  owned: Owned | null;
  shelf: number | null;
  myRating: number | null;
  addedAt: string | null;
  requests: { id: number; kind: Kind; status: RequestStatus }[];
  reason?: string;
  /** The start of the description, for the featured books. */
  blurb?: string | null;
}

export interface OrbitBook {
  id: number;
  title: string;
  subtitle: string | null;
  authors: string[];
  formats: string[];
  kinds: string[];
  hardcoverSlug: string | null;
  isbn13: string | null;
  series: string | null;
  seriesIndex: number | null;
  year: number | null;
  genres: string[];
  hasCover: boolean;
  coverVersion: string;
  addedAt: string | null;
}

/** What the reader typed for a search of their own. */
export interface Words { title: string; author: string }

export interface Release {
  guid: string;
  indexerId: number;
  indexer: string;
  title: string;
  size: number;
  /** "direct" is a file Readlyst fetches itself. */
  protocol: 'torrent' | 'usenet' | 'direct';
  seeders: number | null;
  ageDays: number | null;
  infoHash: string | null;
  infoUrl: string | null;
  format: string | null;
  match: 'exact' | 'partial';
  notes: string[];
  score: number;
  /** Who wrote it, when the source says so separately from the title. */
  author?: string | null;
  /** The source names somebody else, so this is another book with the same title. */
  otherAuthor?: boolean;
  /** The words it was found with, when the reader searched by hand. */
  asked?: Words;
  /** Set when this torrent holds a whole series: the books that may be in it, and where it was saved once finished. */
  pack?: { books: Pick<Card, 'id' | 'title' | 'subtitle' | 'authors' | 'series'>[]; path?: string };
  /** Set when a source plugin found it, with the plugin's own record of it. */
  plugin?: { type: string; raw: Record<string, unknown> };
}
