// The X search supplier (recorded 2026-11-24). Input: `query` is keywords plus operators, not a sentence, and `sort` is its
// own field. Result: {count, has_more, next_cursor, tweets[]}, each tweet with url, text, created_at, author.username and
// entities.urls[].expanded_url.
export const HOST = 'glim.sh';
export const KIND = 'x_hiring_posts';

const shortPlace = (place) => {
  const w = String(place).split(/[\s,]+/).filter(Boolean);
  return w.length >= 2 && w.length <= 4 ? w.map((x) => x[0].toUpperCase()).join('') : null;
};

export function mapper({ role, place, since, freelance }) {
  const where = place ? ` ("${place}"${shortPlace(place) ? ` OR ${shortPlace(place)}` : ''})` : '';
  const head = freelance === true ? `("looking for" OR hiring) (freelance OR contract) "${role}"` : `hiring "${role}"`;
  return { query: `${head}${where}${since ? ` since:${since}` : ''}`, sort: 'latest' };
}
