# Makes the tiny Parquet fixtures that stand in for the Stapply daily job files, and the three board list CSVs.
# Run: python3 -I make.py   (needs duckdb). The column names are the ones of the real files; only the rows are made up.
import os, duckdb

here = os.path.dirname(os.path.abspath(__file__))
COLS = ['global_id', 'url', 'title', 'company', 'ats_type', 'location', 'country_iso', 'is_remote', 'description', 'posted_at', 'is_stale']

# (url, title, company, location, country_iso, is_remote, is_stale)
ROWS = {
  'greenhouse': [
    ('https://job-boards.greenhouse.io/acme/jobs/101', 'Product Designer', 'Acme', 'Berlin, Germany', 'DE', None, False),
    ('https://zeta.example.com/careers/?gh_jid=202', 'Senior Product Designer', 'Zeta Corp', 'Berlin', 'DE', None, False),
    ('https://job-boards.greenhouse.io/oldco/jobs/303', 'Product Designer', 'Old Co', 'Berlin', 'DE', None, True),
    ('https://job-boards.greenhouse.io/acme/jobs/104', 'Backend Engineer', 'Acme', 'Berlin, Germany', 'DE', None, False),
    ('https://job-boards.greenhouse.io/remoteco/jobs/405', 'Product Designer', 'Remote Co', 'Remote - US', 'US', None, False),
  ],
  'ashby': [
    ('https://jobs.ashbyhq.com/linear/aaaa-1', 'Product Designer', 'Linear', 'Berlin', 'DE', True, False),
    ('https://jobs.ashbyhq.com/paris/bbbb-2', 'Product Designer', 'Paris Co', 'Paris, France', 'FR', False, False),
  ],
  'lever': [
    ('https://jobs.lever.co/1inch/cccc-3', 'Product Designer', '1inch', 'London', 'GB', False, False),
    ('https://jobs.eu.lever.co/aavelabs/dddd-4', 'Product Designer', 'Aave Labs', 'Zurich', 'CH', False, False),
  ],
}

for host, rows in ROWS.items():
  data = []
  for i, (url, title, company, loc, cc, rem, stale) in enumerate(rows):
    # a long text that does not compress (each description chunk is well over 8 KB, the reader gap limit), so a reader that touches the description column would show
    desc = os.urandom(8000).hex()
    data.append((f'{host}-{i}', url, title, company, host, loc, cc, rem, desc, '2026-11-20T10:00:00.000000+00:00', stale))
  for codec in ('zstd', 'uncompressed'):
    con = duckdb.connect()
    con.execute('CREATE TABLE t (global_id VARCHAR, url VARCHAR, title VARCHAR, company VARCHAR, ats_type VARCHAR, location VARCHAR, country_iso VARCHAR, is_remote BOOLEAN, description VARCHAR, posted_at VARCHAR, is_stale BOOLEAN)')
    con.executemany('INSERT INTO t VALUES (?,?,?,?,?,?,?,?,?,?,?)', data)
    out = os.path.join(here, f'{host}.{codec}.parquet')
    if os.path.exists(out): os.remove(out)
    con.execute(f"COPY t TO '{out}' (FORMAT PARQUET, COMPRESSION {codec.upper()}, ROW_GROUP_SIZE 2)")
    con.close()

LISTS = {
  'greenhouse': [('Acme', 'acme', 'https://job-boards.greenhouse.io/acme'), ('"Zeta, Corp"', 'zeta', 'https://job-boards.greenhouse.io/zeta'), ('Remote Co', 'remoteco', 'https://job-boards.greenhouse.io/remoteco'), ('Bad Slug', 'bad slug!', 'https://x')],
  'ashby': [('Linear', 'linear', 'https://jobs.ashbyhq.com/linear')],
  'lever': [('1inch', '1inch', 'https://jobs.lever.co/1inch')],
}
os.makedirs(os.path.join(here, 'lists'), exist_ok=True)
for host, rows in LISTS.items():
  with open(os.path.join(here, 'lists', f'{host}.csv'), 'w') as f:
    f.write('name,slug,url\n')
    for r in rows: f.write(','.join(r) + '\n')
