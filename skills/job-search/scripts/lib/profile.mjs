import { isFrequency } from './schedule.mjs';
// The shape of profile.json, checked when it is set, so a bad shape never reaches the sweep.
// YC's role pages, by their own slugs: `search.ycRole` names the one the model judged fits the role, or none.
export const YC_ROLES = ['software-engineer', 'science', 'designer', 'product-manager', 'recruiting-hr', 'sales-manager', 'marketing', 'support', 'operations'];
const isStr = (v) => typeof v === 'string';
const strList = (v) => Array.isArray(v) && v.every(isStr);
const num = (v) => typeof v === 'number' && Number.isFinite(v);

// The voluntary demographic answers (gender, race or ethnicity, veteran status, disability) are the person's own text, never a
// choice: `eeoText`.
export const eeoTextOf = (p) => (p && typeof p === 'object' && typeof p.eeoText === 'string' && p.eeoText.trim() ? p.eeoText.trim() : null);

// A field from an older version of the skill. Until v0 ships there are no converters or shims: a profile that holds one is refused
// with an error that names the field, and the person (or the model) removes it. `J profile set '{"<field>": null}'` removes it.
const OLD_FIELDS = {
  eeo: 'the voluntary demographic answers are the person\'s own text now (eeoText); set it with J eeo set',
  careerOps: 'that compatibility feature no longer exists',
};
export function oldFields(p) {
  if (!p || typeof p !== 'object') return [];
  const list = Object.keys(OLD_FIELDS).filter((k) => p[k] !== undefined).map((k) => ({ field: k, why: OLD_FIELDS[k] }));
  if (p.apply && p.apply.where === 'linkedin') list.push({ field: 'apply.where', why: 'the "linkedin" value is now "site" (the job-site option), set it with J profile set \'{"apply": {"where": "site", "source": "person"}}\'', nested: true });
  return list;
}
export const oldFieldError = (list) => {
  const plain = list.filter((o) => !o.nested);
  const rm = plain.length ? ` Remove ${plain.length > 1 ? 'them' : 'it'} with J profile set '${JSON.stringify(Object.fromEntries(plain.map((o) => [o.field, null])))}'.` : '';
  return `profile.json has ${list.length > 1 ? 'old fields' : 'an old field'} the skill no longer reads: ${list.map((o) => `${o.field} (${o.why})`).join('; ')}.${rm}`;
};

export function validateProfile(p) {
  const bad = [];
  const need = (ok, msg) => ok || bad.push(msg);
  for (const o of oldFields(p)) bad.push(`${o.field} is an old field: ${o.why}`);
  if (!p || typeof p !== 'object' || Array.isArray(p)) return ['the profile must be a JSON object'];
  const has = (k) => p[k] !== undefined;
  if (has('places')) need(strList(p.places), 'places must be a list of strings, for example ["San Francisco"]');
  for (const k of ['remote', 'includeOld', 'updates', 'hn', 'yc', 'events']) if (has(k)) need(typeof p[k] === 'boolean', `${k} must be true or false`);
  if (has('frequency')) need(isFrequency(p.frequency), 'frequency must be daily, twice_daily, weekly or an interval from every hour to every 30 days (every_<minutes>m, for example every_180m)');
  if (has('freelance')) need(['off', 'also', 'only'].includes(p.freelance), 'freelance must be off, also or only');
  if (has('applyMode')) need(['attended', 'auto_no_new', 'auto_write', 'fill_only', 'open_only'].includes(p.applyMode), 'applyMode must be attended, auto_no_new, auto_write, fill_only or open_only');
  if (has('apply')) need(p.apply && typeof p.apply === 'object' && ['employer', 'site', 'ask'].includes(p.apply.where) && p.apply.source === 'person', 'apply must be {"where": "employer"|"site"|"ask", "source": "person"}');
  if (has('referrals')) need(p.referrals && typeof p.referrals === 'object' && !Array.isArray(p.referrals) && Object.values(p.referrals).every((r) => r && ['pending', 'in', 'without'].includes(r.status)), 'referrals must be an object of {status: pending|in|without, referrer} by company');
  if (has('referralList')) need(p.referralList && typeof p.referralList === 'object' && isStr(p.referralList.answeredAt) && typeof p.referralList.words === 'string', 'referralList must be {answeredAt, words}');
  if (has('windowDays')) need(num(p.windowDays) && p.windowDays > 0, 'windowDays must be a positive number');
  if (has('sweepHour')) need(Number.isInteger(p.sweepHour) && p.sweepHour >= 0 && p.sweepHour <= 23, 'sweepHour must be a whole number from 0 to 23');
  for (const k of ['resumePath', 'resumeUploadPath', 'resumeText']) if (has(k)) need(isStr(p[k]), `${k} must be text`);
  if (has('watch')) {
    need(Array.isArray(p.watch) && p.watch.every((w) => w && typeof w === 'object' && ((isStr(w.url) && w.url) || (isStr(w.ats) && isStr(w.token)))), 'watch must be a list of {"url": "<careers link>"} (or {"ats", "token"})');
  }
  if (has('search')) {
    const s = p.search;
    need(s && typeof s === 'object' && isStr(s.role) && s.role.trim() !== '', 'search needs a role (text), for example {"role": "software engineer", "place": "Berlin"}');
    if (s && typeof s === 'object') {
      if (s.place !== undefined) need(isStr(s.place), 'search.place must be text');
      if (s.remote !== undefined) need(typeof s.remote === 'boolean', 'search.remote must be true or false');
      if (s.roleWords !== undefined) need(strList(s.roleWords), 'search.roleWords must be a list of strings');
      if (s.sources !== undefined) need(s.sources && typeof s.sources === 'object' && Object.values(s.sources).every(isStr), 'search.sources must say where each value came from (resume, linkedin or person)');
      if (s.variants !== undefined) need(strList(s.variants), 'search.variants must be a list of strings (role-word variants: a synonym or a level)');
      if (s.ycRole !== undefined) need([...YC_ROLES, 'none'].includes(s.ycRole), `search.ycRole must be one of ${YC_ROLES.join(', ')} or none`);
    }
  }
  if (has('facts')) need(p.facts && typeof p.facts === 'object' && !Array.isArray(p.facts) && Object.values(p.facts).every((v) => ['string', 'number', 'boolean'].includes(typeof v)), 'facts must be an object of text, number or true/false values');
  if (has('factCountry')) need(p.factCountry && typeof p.factCountry === 'object' && !Array.isArray(p.factCountry) && Object.values(p.factCountry).every((v) => v === null || (isStr(v) && /^[a-z]{2}$/.test(v))), 'factCountry must be an object of two-letter country codes (or null) by fact name');
  if (has('eeoSkipped')) need(strList(p.eeoSkipped), 'eeoSkipped must be a list of field labels the person skipped');
  if (has('eeoText')) need(isStr(p.eeoText), 'eeoText must be the person\'s own text');
  if (has('unattended')) {
    const u = p.unattended;
    if (!u || typeof u !== 'object') bad.push('unattended must be an object');
    else {
      for (const k of ['roles', 'places', 'excludeCompanies', 'excludeLevels', 'hosts']) if (u[k] !== undefined) need(strList(u[k]), `unattended.${k} must be a list of strings`);
      for (const k of ['minPay', 'minScore']) if (u[k] !== undefined) need(num(u[k]), `unattended.${k} must be a number`);
      if (u.minPayCurrency !== undefined) need(typeof u.minPayCurrency === 'string' && /^[A-Z]{3}$/.test(u.minPayCurrency), 'unattended.minPayCurrency must be the currency code of the pay floor, such as USD or EUR');
      if (u.remote !== undefined) need(typeof u.remote === 'boolean', 'unattended.remote must be true or false');
    }
  }
  return bad;
}
