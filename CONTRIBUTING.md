# Contributing

## Fix a fact

Find the park or trail by its id. You can also [report a correction](https://github.com/goodkavin/npdb/issues).
Give the source URL, the date you checked it and a short account of what changed.

Use a park notice, a DNP dataset or the official booking page. A dated news
report or a copy of a park notice can help when the original is unavailable.
Label it as such. Choose a source that states the fact. A booking window alone
cannot confirm that a trail is open.

Write the fact in your own words and link to the evidence. Do not copy a
post or news story. We do not accept photos, hikers' tracks or personal data.

- Edit trail facts in `data/trails/<id>.json`. Add the citation to `sources`
  and put its key in `source`. Include a bilingual label, HTTPS URL, kind,
  publication date if known, and check date. Use CE dates in YYYY-MM-DD form.
- Give a fact a stable `id`, a label and a value. Each text has `th` and `en`.
  Use null for missing English. Give a note its own `note_source`.
  For an unknown fact set `value` to null and omit `source`. Put suggestions in `advice`.
- Edit park page links, extra phones and English site names in `data/parks.json`.
  Record notices as scope, date, source and check date in `data/notices.json`.
  Leave the start date null if the notice gives no year.
- To refresh DNP data, run `python3 scripts/read-dnp.py fetch` with a connection,
  then `python3 scripts/read-dnp.py build`. The reader checks the office points.
  Review any changed source rows before changing a correction. Rebuild after
  editing a reviewed site name. Check each changed date against its source.

## Add a trail

1. Copy a trail file with a similar booking method. Use a short, unique id
   in the filename and the record. Replace all facts, dates and citations.
   See `schema/trail.json` for the fields.
2. Use a park id from `data/dnp/parks.json`. For a walk outside the parks,
   set `park_id` to null and add `park_name`. Keep `route` null without a
   checked route. Map and elevation files belong only under `data/osm/`.
3. Match one DNP closure by park id and a unique part of the Thai site name.
   Use `dnp:closures` for a season that is the exact complement of that closure.
   Otherwise cite a notice covering the season. Cite walking weekdays separately
   with Sunday as 0. If the days still need confirmation, use a null `weekdays`
   fact and set `days` to null.
4. Cite the booking method, each round, status, step, fee and contact.
   Rows inherit the step source unless they specify their own. Use
   `dnp:phones` only for a number listed for the same park. Remove unused sources.
5. Check an open date, a closed date and any uncertain dates. Add tests for new rules.

## Check your changes

Use Node 24 and Python 3.12. Run these commands from the repository root.

```sh
npm ci --ignore-scripts
npm test
```

The tests check sources and file types, rebuild routes, validate every API
document against OpenAPI and exercise the MCP tools. Run `npm start` to read
the API at http://127.0.0.1:3000/npdb/api/v1/parks.json and use `/npdb/mcp`.

Code is MIT. See [data terms](data/LICENSE), [DNP terms](data/dnp/LICENSE)
and [map and elevation terms](data/osm/LICENSE).
