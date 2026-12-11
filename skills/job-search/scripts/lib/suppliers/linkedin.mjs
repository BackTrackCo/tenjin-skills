// The LinkedIn profile reader (RECORDED 2026-11-25; the cleaned response is in the router fixtures). Input: `url`
// (required), https://www.linkedin.com/in/<handle>. Result: {name, location, followers, about, experience[], education[],
// recentPosts[], articles[]} and credit counters. It is a thin profile: `experience[]` names employers with dates and no
// job title or description; `member.startDate` is a string ("2014-02") or a number (2018); `education[]` mixes schools
// (`@type` "EducationalOrganization") with board seats ("Organization"), and only schools are education. There is no
// headline and no skills field, so neither is required or invented.
export const HOST = 'x402.orthogonal.com';
export const KIND = 'linkedin_profile';
export const RECORDED = true;

export function mapper({ url }) {
  let u;
  try {
    u = new URL(String(url || '').trim());
  } catch {
    throw new Error('the profile link is not a link');
  }
  if (!/(^|\.)linkedin\.com$/i.test(u.hostname) || !/^\/in\/[^/]+/i.test(u.pathname)) throw new Error('not a linkedin.com/in/ profile link');
  return { url: `https://www.linkedin.com/in/${u.pathname.split('/')[2]}` };
}
