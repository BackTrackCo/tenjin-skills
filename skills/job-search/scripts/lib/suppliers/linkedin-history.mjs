// The LinkedIn profile reader with the work history (a second reader beside the thin one, picked by its host). Input: `url` (required),
// https://www.linkedin.com/in/<handle>. Result: {output: {found, data: {firstName, lastName, headline, location, about, currentPosition[],
// experience[], education[], skills[], followerCount, connectionsCount, openToWork}}}. `experience[]` carries titles and dates;
// `education[]` is schools only here; `skills` may be empty and is not used. This follows the shape of the catalog entry that has not
// merged yet (built from its fixtures, not from a recorded paid answer), so it can change: an answer without a name, a headline or an
// about text is refused, and nothing here invents a field. A connection or follower count is a number the skill does not keep, and
// no person list is ever stored.
export const HOST = 'api.getanyapi.com';
export const KIND = 'linkedin_profile';
export const RECORDED = false;
export { mapper } from './linkedin.mjs';
