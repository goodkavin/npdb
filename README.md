# npdb

Closure dates, phone numbers and trail facts for Thailand's 156 national parks, for people who plan their own walks. Every fact links to its source and the date we checked it.

If we don't know something, the data says so and gives you the park's phone number.

- Website: [outsidersthailand.com/npdb](https://outsidersthailand.com/npdb), in Thai and [English](https://outsidersthailand.com/en/npdb)
- Ask about a park or trail in Claude: [add npdb](https://outsidersthailand.com/en/npdb/connect)

## Before you walk

1. Check your date against the park's closures.
2. Open the sources. Some are news reports, and some are a year old or more.
3. Call the park. Sudden closures from floods, fire or landslides may not be here.
4. Take your trash home, and buy food near the park.

An empty closure table is no promise that the trail is open.

## What's here

- **Parks:** 156, with closures, office phone, office location and official page. The location is the park office, not the trailhead.
- **Trails:** 16, with how to book, papers, fees, and what we still don't know.
- **Route:** Kew Mae Pan, with a GPX. Lan Son has heights for its climbs but no checked route yet. Nobody from npdb has walked the GPX to test it.

Booking changes often. Check the park's page for places left.

## Use the data

The live API is free and needs no key.

```sh
curl https://outsidersthailand.com/npdb/api/v1/parks.json
curl https://outsidersthailand.com/npdb/api/v1/trails/lan-son.json
```

To run this repo's version you need Node 24 and Python 3.12.

```sh
npm ci --ignore-scripts
npm test
npm start
```

`npm start` serves the API at `http://127.0.0.1:3000/npdb/api/v1/parks.json` and the MCP server at `/npdb/mcp`. The live site is built separately for now. It also has lodging and booking availability, which are not in this repo.

- `data/` parks, trails, closures and routes
- `schema/` the shape of each data file
- `scripts/` checks, the DNP reader and the route builder
- `server/` API and MCP server

## Fix something

[Open an issue](https://github.com/goodkavin/npdb/issues) with what is wrong and a link that shows the right answer, or send a pull request. A fact without a source fails the checks. See [Contributing](CONTRIBUTING.md).

## Known gaps

- DNP publishes its closures as a page and as a CSV, and the two disagree in places. We use the page.
- DNP's list had the office locations of eight parks swapped. We fixed them and kept the evidence in [corrections.json](data/dnp/corrections.json).

## Licence

- Code: [MIT](LICENSE)
- Our facts: [CC BY 4.0](data/LICENSE). Credit "npdb by Outsiders".
- Park names, phones, locations and closures: from Thailand's Department of National Parks (DNP), under [DNP's terms](data/dnp/LICENSE)
- Routes and maps: © OpenStreetMap contributors, [ODbL](data/osm/LICENSE). Heights from Copernicus.

The Outsiders name and logo are not covered. npdb is not run by DNP.
