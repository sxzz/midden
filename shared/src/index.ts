export type Verification = 'individual' | 'organization' | 'government' | false

/** One account tagged in a photo: its handle, and the platform's id when given. */
export interface PhotoTagUser {
  username: string
  id?: string
  name?: string
}

export interface PhotoTags {
  position: number
  users: PhotoTagUser[]
}

/**
 * A post's media hosted elsewhere, from a player card (a YouTube or
 * Bandcamp embed): the embed's address and size. Its thumbnail, when the
 * source gives one, is the post's asset with purpose `external`.
 */
export interface ExternalMedia {
  url: string
  width?: number
  height?: number
}

/**
 * A post's poll, kept in its data (`x.post`'s and `telegram.post`'s
 * `poll`): the choices and when voting ends. Each choice's votes are counts
 * beside the post's others, `poll_votes_1`, `poll_votes_2`… by position,
 * with `poll_final` when the platform says whether they are final (X's
 * `counts_are_final`, Telegram's closed poll) and, on Telegram,
 * `poll_voters`, how many voted; the total and shares are worked out from
 * them.
 */
export interface Poll {
  /**
   * In the platform's order: two to four on X, up to twelve on Telegram;
   * labels may repeat.
   */
  choices: PollChoice[]
  ends_at?: string
  /** Telegram's poll asks its own question; an X poll's is the post. */
  question?: string
  /** Each voter may pick several choices (Telegram). */
  multiple?: true
  /** A quiz: one choice is right (Telegram). */
  quiz?: true
}

export interface PollChoice {
  label: string
  /** A quiz's right answer, once the account may see it. */
  correct?: true
}

/**
 * Two conditions of a list's query or filter that nothing can meet
 * together, written as query-language terms (`platform:x`,
 * `-is:repost`): the list is empty, and was not read.
 */
export interface Contradiction {
  terms: [string, string]
}

/**
 * An X Article (long-form post), kept in the data of the post that
 * publishes it (`x.post`'s `article`): the post's revision, metrics,
 * author and media are the article's.
 */
export interface Article {
  /** The article's own id (`x.com/i/article/<id>`), not the post's. */
  id: string
  title: string
  /** The cover's position among the post's content media (`assets`). */
  cover?: number
  published_at?: string
  /** Set only when the article was modified after it was published. */
  edited_at?: string
  blocks: ArticleBlock[]
}

/** A run of a text block. Offsets are UTF-16 code units, end exclusive. */
export type ArticleSpan =
  | {
      start: number
      end: number
      /** `bold`, `italic` or `strikethrough`; others as X names them. */
      style: string
    }
  | { start: number; end: number; link: string }

export interface ArticleText {
  text: string
  spans?: ArticleSpan[]
}

export type ArticleBlock =
  | ({ type: 'paragraph' | 'quote' } & ArticleText)
  | ({ type: 'heading'; level: 1 | 2 } & ArticleText)
  /** Consecutive items of the same kind make one list. */
  | ({ type: 'list_item'; ordered: boolean } & ArticleText)
  /**
   * Positions among the post's content media, as for `cover`; one the
   * capture could not keep is left out.
   */
  | { type: 'image'; media: number[]; caption?: string }
  /** An embedded post, by its id; also a related `embedded` entity. */
  | { type: 'post'; id: string }
  /** Markdown as X stores it, mostly a fenced code block. */
  | { type: 'markdown'; markdown: string }
  | { type: 'divider' }
