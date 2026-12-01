# DevGuide: real estate development assistant

An AI chat assistant that specializes in **city code, zoning, entitlements, permitting, inspections, fees, and development incentives**. It runs on Claude (Anthropic API) and can **search the web and read the actual municipal code** (Municode, American Legal, eCode360, city planning/building pages) for the jurisdiction you're working in. It cites its sources so you can verify them.

## What it can help with
- **Zoning and land use:** permitted uses, setbacks, height, FAR, parking minimums, overlays, variances, conditional use permits, rezonings, site plan review
- **Subdivision and platting:** lot splits, plats, easements, development agreements
- **Permits and plan review:** building, demolition, grading, MEP, fire, right-of-way, sign; submittal checklists and review timelines
- **Inspections:** the standard inspection sequence, special inspections, failed inspections, TCO/CO
- **Fees:** permit and plan-review fees, impact fees, utility tap fees, inclusionary/in-lieu fees
- **Environmental and site:** Phase I/II, NEPA/CEQA, wetlands, floodplain, stormwater, traffic studies
- **Incentives:** Opportunity Zones, LIHTC, historic tax credits, NMTC, TIF, abatements/PILOTs, density bonuses, expedited permitting, brownfield programs, PACE
- **Process strategy:** pre-application meetings, the order of approvals, hearings, appeals, vested rights

### Project profile
The side panel ("Project" on phones) stores your jurisdiction, site, project type, size, and stage. It's sent along with each question, so you don't have to repeat it and the assistant searches the right city's code.

## Run it locally

Requires Node.js 20 or later and an Anthropic API key (https://console.anthropic.com).

```bash
cd dev-assistant
npm install
ANTHROPIC_API_KEY=sk-ant-... npm start     # http://localhost:3100
```

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | (required) | Your Anthropic API key |
| `PORT` | `3100` | HTTP port |
| `DEVGUIDE_ACCESS_CODE` | (none) | If set, users must enter this code before chatting. **Set this before sharing a public URL**, since each question costs API usage. |
| `DEVGUIDE_RATE_LIMIT_PER_HOUR` | `60` | Max questions per IP address per hour |
| `DEVGUIDE_MODEL` | `claude-opus-5-5` | Claude model |
| `DEVGUIDE_EFFORT` | `medium` | Reasoning effort (`low`, `medium`, `high`, `xhigh`, `max`). Higher is more thorough but slower and more expensive. |

## How it works
- `server.js`: an Express server with `POST /api/chat`. It streams Claude's answer back to the browser with server-sent events. It uses Claude's built-in web search and web fetch tools, adaptive thinking, prompt caching, and server-side refusal fallbacks.
- `src/systemPrompt.js`: the assistant's expertise and rules: cite sources, never invent code sections or fees, ask for the jurisdiction when it matters, and say when something is general knowledge rather than a verified local rule.
- `src/content.js`: prepares assistant turns for replay and extracts cited sources.
- `public/`: the chat UI. Conversations and the project profile are saved in the browser's local storage. Nothing is stored on the server.

## Important
DevGuide provides general information, not legal, engineering, or tax advice. Codes, fees, and incentive programs change, so always confirm requirements with the local jurisdiction or a licensed professional before relying on them.
