/**
 * The words of the article a post's data (`data`, an SQL expression for an
 * `x.post` entity version's data) carries: its title, then each block's
 * text, image caption or markdown, a line each. NULL without an article.
 * Search (`catalog.search_text`) and the facets (language, hashtags,
 * domains) read it after the post's own text. See `Article` in
 * @midden/shared.
 */
export const articleWords = (data: string) => `(
  SELECT concat_ws(char(10), ${data} -> 'article' ->> 'title', (
    SELECT group_concat(coalesce(b.value ->> 'text', b.value ->> 'caption',
      b.value ->> 'markdown'), char(10))
    FROM json_each(${data}, '$.article.blocks') b))
  WHERE json_type(${data}, '$.article') = 'object')`
