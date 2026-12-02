# JSM Portal JQL Search (Forge)

Lets **portal-only customers** (no Jira Software / JSM agent license) run JQL from the JSM customer portal,
save their searches as filters, and see them as charts (gadgets). Results are limited to tickets whose **issue security level name equals
the name of one of the customer's JSM organizations**. Clicking a key opens the request in the customer portal.

> **Status:** deployed to the Forge **development** environment on the sandbox only. **Not deployed to
> production.** See "Verify on the dev site" below for what has been tested.

## Where it appears

Everything is in one place: **"Reporting"** on the help center home (Custom UI, `static/dashboard`).

| Location | Module |
|---|---|
| Help center home, top panel **"▸ Reporting"** (collapsed by default; the open/closed state is remembered per browser) | `jiraServiceManagement:portalHeader` (`jql-portal-header`, `pages: help_center`, no `viewportSize` so the frame resizes to its content) |

**Everything is a dashboard.** The dashboard picker starts with the built-in **Quick search** dashboard: one
"Filter results" table plus the saved-filter bar (pick a filter or type JQL → Search; *Save as filter*,
*Update filter*, *Delete filter*). When a picked filter has its own charts (for example an admin preset), they
show below the table. All other entries are dashboards (own, shared, published, recommended); their gadgets can
copy the JQL of any saved filter.

The panel makes no API calls until it's opened. Tickets without a portal page open in the read-only ticket view
inside the panel (← Back returns to the dashboard with its page and sort kept).

The list's **Type** column shows the work item type icon, with the type and request type on hover. The backend
fetches icons with app permissions and returns them inline as `data:` URIs, so customers don't need access to
Jira's icon URLs. With app permissions, Jira returns icon URLs through `api.atlassian.com/ex/jira/<cloudId>/…`,
so that prefix is removed before fetching.

The panel's width comes from the portal layout (the full content width; 723px in an 819px window). The app fills
100% of the frame, and the height follows the content (`viewportSize` is left out on purpose: with it, the frame
stayed at 150px and scrolled inside); tables scroll sideways when they don't fit. (Earlier versions also had user-menu modals; custom modal sizes
broke in the portal, see git history.)

| Location | Module |
|---|---|
| Jira settings → Apps → "Portal JQL search" | `jira:adminPage` (searchable projects, organization mappings, approved fields, preset filters, shared dashboards) |

## Visibility rule (enforced in the backend, `src/index.js` + `src/lib/jql.js`)

1. The caller's organization **memberships** are looked up:
   - **Customer accounts:** the org list asked as the customer (`asUser`). JSM returns only their own orgs.
   - **Any other account** (agents, admins): asked as the app with `?accountId=<caller>`. The unfiltered list
     would contain *all* orgs for licensed users, so it's never used for them.
2. Matching security levels = levels whose name **exactly** equals one of those org names.
3. The JQL that actually runs (as the app):
   ```
   project in (<admin-selected>) AND level in (<matching levels>) AND (<customer JQL>) ORDER BY <customer order | updated DESC>
   ```
   With organization mappings (below) the scope part becomes an OR of rules, e.g.
   `((project in (SGSD, SGSTLG) AND level in ("ALC")) OR (project in (DOCS))) AND (<customer JQL>) …`
4. Customer JQL is rejected if its parentheses/quotes could break out of the `( … )` wrapper (e.g. `x) OR (y`).
5. Every returned issue is checked again (project + security level) before it's sent to the browser.

No org/level match → nothing is visible. Tickets without a security level are never shown, not even to their reporter.

## Organization → project mappings (admin)

On the admin page an organization can get access to more projects than the searchable service projects,
for example a Jira Software project such as SGSTLG:

- **Directly** (pick projects) or through a **project group** (a named set of projects defined in the app, reusable
  for many organizations).
- Per mapping the admin chooses the **security level rule**:
  - *Level = organization* (default): only tickets whose security level name equals that organization's name.
  - *Whole project*: every ticket in those projects, whatever its security level. Use only for projects that hold
    nothing from other customers; the admin page warns about this, and saving logs `AUDIT mappings … whole-project`.
- Mapped projects are fully searchable for that organization (JQL, filters, tables, charts, Links column).
- Mappings of other organizations never apply. With view-as, the viewed organization's mappings apply.
- Tickets of the searchable service projects open in the portal. Tickets of mapped projects open in the app's
  **read-only ticket view** (approved fields, description, visible links; no comments).

Rules are built in `src/lib/mapping.js` (`buildScopeRules`) and enforced by `buildRestrictedJql` / `isIssueVisible`
in `src/lib/jql.js`.

## Dashboards (Custom UI)

Help center → **Reporting**. Built with Custom UI (plain React + CSS) because UI Kit tables can't scroll
sideways, and a 12-column table doesn't fit the portal's width.

- A dashboard has a name and up to 12 gadgets, full or half width (two side by side):
  - **Filter results** table: columns chosen per gadget (standard columns + admin-approved fields, reorderable),
    sorting by clicking a header (server-side `ORDER BY` from a whitelist, so the order is right across all pages),
    10/20/50 rows per page with Previous/Next, approximate total ("1–10 of 1,234"), Refresh, "Last refreshed".
    The table scrolls sideways with the Key column fixed; ◀ ▶ buttons and a visible scrollbar help mouse users.
  - **Charts**: pie, donut, bar, horizontal bar, stacked, created vs resolved, with conditions (e.g. exclude done).
- Each gadget stores its **own copy of the JQL** ("Copy JQL from a saved filter" fills it), so a published dashboard
  keeps working when the source filter changes or is deleted.
- **Links column**: only linked tickets the viewer could see themselves; done tickets are crossed out.
- Sharing, same model as filters: *Only me*, *Everyone in my organization*, *Publish to other organizations*
  (author organizations such as SG), *Recommended* (Jira admins, optionally limited to organizations).
  Only the creator (or a Jira admin) can change a published dashboard; others can **Copy** it.
- **Quick search**: the built-in dashboard with one table, the saved-filter bar (save / update / delete) and the
  picked filter's own charts.
- Every gadget runs with the **viewer's** scope (`tableData`, `chartData`, `issueDetail`), so sharing never widens
  access.

The UI is in `static/dashboard/src` and must be built before deploying: `npm run build:ui` (esbuild →
`static/dashboard/build`, not committed).

## Saved filters

Filters only store a name and JQL. Every filter runs through the same visibility rule, so a filter
**never widens** what someone can see.

| Kind | Who creates it | Who sees it | Who can change it |
|---|---|---|---|
| **My filters** | Customer, in the portal | Only that customer | Owner |
| **Shared by my organization** | Customer ticks "Share with my organization" | Members of the owner's orgs at save time | Owner only (colleagues can just use it) |
| **Recommended** (presets) | Admin, on the admin page | Everyone, or only the organizations the admin picks | Admin |

Storage (Forge KVS, `src/index.js`):
- `user-filters:<accountId>`: the customer's own filters (max 50).
- `org-filters:<sha256(org name)>`: index of filters shared with that org.
- `preset-filters`: admin presets (max 50), each with an optional `orgs` list.

Notes:
- Sharing uses the owner's org memberships **at save time**. If someone joins or leaves an org, re-save the
  filter to update who can see it.
- Deleting a shared filter removes it for colleagues too (the UI asks for confirmation first).
- If a preset is limited to an org that's renamed later, edit the preset and pick the org again.

## Author organizations: publishing and "View as" (e.g. SG)

Admin page → **Author organizations** (default: `SG`; an empty list turns the feature off). Members of an
author organization (portal customers or licensed agents, checked by their **real** org memberships on every
request, never by view-as) get two extras in both the help center panel and the Reporting modal:

| Feature | What it does |
|---|---|
| **View as organization** | Picker at the top: "My own access" or any JSM organization. Search, charts and the filter list then run with **exactly that organization's scope**. This deliberately gives authors read access to every organization's tickets in the portal. Every use is logged: `AUDIT view-as: account <id> ran "<search/charts/…>" as organization "<org>"` (`forge logs`). |
| **Publish to other organizations** | "Who can use it" in the save form: Only me / My organization / **Publish to other organizations** + target org picker. Picking a view-as org pre-selects it as the target. Logged as `AUDIT publish` / `AUDIT unpublish`. |

What recipients get:
- Published filters show under **"From SG"** in the filter dropdown, with their gadget layout.
- They run with **the recipient's own scope**, so an Acme customer only sees Acme tickets, whatever the JQL says.
- Recipients can use them but not change them.

Who can change a published filter:
- In the portal, only its creator (under "Published by me").
- Admins can delete any published filter on the admin page (**Published filters**).

Storage: `published-filters` holds `[{ id, name, jql, gadgets, targets, ownerAccountId, ownerName, ownerOrgs, updated }]`
(max 300). Rules live in `src/lib/publishing.js` (tested in `test/publishing.test.js`).

## Charts (gadgets)

Charts are dashboard gadgets (half or full width). A saved filter can also carry its own charts (admin presets);
they show in Quick search below the table when the filter is picked.
Jira's own dashboard gadgets can't be used, because portal-only customers can't open Jira dashboards, so the app
computes them itself (`src/lib/charts.js`, resolver `chartData`).

| Gadget | Options |
|---|---|
| Pie / donut | group by one field (top 7 + "Other") |
| Bar / horizontal bar | group by one field (top 14 + "Other") |
| Two-dimensional (stacked bar) | X axis field × split-by field (top 10 × top 8) |
| Created vs resolved | per day / week / month (last 60 periods) |

- **Group-by fields:** status, status category, priority, request type, reporter, assignee, project,
  resolution, created month, **plus custom fields the admin adds** under "Chart fields". Multi-value fields
  (multi-select, labels, components) count each value.
- **Data:** the same visibility rule as search. Up to **1,000 tickets** in the query's order (default: most
  recently updated) are counted, and every ticket is re-checked before counting. If more match, the tab says
  "Based on the first 1,000 of about N".
- **Layouts:** up to 6 gadgets (edited only in the Reporting modal; updating a filter from the help center
  panel keeps its stored layout). "Edit gadgets" changes the current layout; saving or updating a filter stores
  the layout with it. Admin presets can carry a layout too. Picking a filter with a layout loads it.
- **Conditions per gadget:** "Edit gadgets" → **Conditions** on any gadget. Up to 3 conditions (AND), each
  "<field> is / is not <values>", e.g. *Status is not Closed*, plus a one-click **Exclude done tickets**
  (*Status category is not Done*).
  - The value picker offers only values that occur in tickets the viewer can see, with counts; it uses the
    view-as organization's tickets when view-as is on.
  - Conditions are applied while counting, so they can only narrow a chart.
  - They're saved with the gadget layout (own, shared and published filters, and admin presets; admins pick values
    from all tickets in the searchable projects).
  - The chart shows "Only tickets where …".
- **Careful with custom fields and assignee:** chart values are shown to customers. Only add custom fields that
  customers may see.

## Prerequisites in Jira

- An **issue security scheme** on each selected service project, with one level per organization,
  **named exactly like the JSM organization** (case-sensitive).
- **The app must be able to see secured issues.** Add the project role
  **`atlassian-addons-project-access`** (or the app's user) as a member of **every** security level.
  If you skip this, searches return nothing, because the app's JQL can't see those issues.
- For portal links to open: the request must be **shared with the customer's organization** (or the customer is a
  participant). JSM enforces this. A matching security level alone isn't enough.

## Deploy

The app is registered (developer space "SG Atlassian Team JIRA Dev") and installed in **development** on
`scientificgames-ils-sandbox.atlassian.net`. To ship changes:

```bash
cd jsm-portal-jql-search
npm install
npm run build:ui
forge lint
forge deploy -e development
```
If the scopes change, also run `forge install --upgrade --site scientificgames-ils-sandbox.atlassian.net --product jira -e development`.

Logs: `forge logs -e development`. Each search logs only counts (`caller in N org(s), M matching security level(s)`).
Live dev loop: `forge tunnel`.

## Local mockup

`preview/index.html` is an early static mockup with sample data. It uses the real `src/lib/jql.js` and predates
filters, charts and publishing, so it is not a reference for the current UI. Serve the repo root with any static
server and open `/preview/`.

## Tests

```bash
npm test
```
These unit tests cover the JQL wrapper, escaping, break-out attempts, exact level matching, the post-filter,
filter validation, preset visibility by org, merging of shared filters, chart aggregation (grouping,
"Other" folding, custom field value shapes, stacked counts, time buckets, gadget validation), organization
mappings (level rule vs whole project, other orgs' mappings never apply, multi-rule JQL) and dashboard
validation (columns, sort whitelist, JQL copies, limits).

## Verify on the dev site

- [ ] As a **portal-only customer**: panel + modal render, search returns only org tickets, filters can be saved,
      and a shared filter shows for a colleague in the same org but not for another org.
- [x] `unlicensedAccess: [customer, unlicensed]` on the portal modules: accepted by `forge lint` and by
      server-side manifest validation on deploy (2026-12-01).
- [x] Admin page, help center panel and user-menu modal render on the sandbox for a Jira admin.
- [x] Licensed user (admin): org lookup by `accountId` works with app permissions and returns only that user's
      orgs (3 orgs / 3 matching levels in the logs). Search returns SGSD tickets, and clicking a key opens the
      portal request view.
- [x] Admin page: organizations load in the preset editor.
- [x] Portal: save a private filter → shows under "My filters" → selecting it loads and runs the JQL →
      delete with confirmation (2026-12-01, as admin).
- [ ] Clicking Save immediately after typing (fix deployed, not rechecked in the browser).
- [x] Charts tab (as admin, 2026-12-01): "Based on the first 1,000 of about 7,495", pie by status and stacked
      status-by-priority render with real data.
- [ ] Horizontal bar (axis fix deployed, not rechecked), bar, donut, created-vs-resolved.
- [x] Custom chart field (2026-12-02): added "Urgency (customfield_10407)" on the admin page → offered in
      Reporting "Group by"; the pie showed Low 993 / Medium 5 / High 2 (= the 1,000 counted). It was also offered as a
      condition field, with values "Low (993)" / "High (2)". Removed from the config again.
- [x] Author orgs (2026-12-02, as SG admin): "View as" appears, viewing as ALC switches results and is logged.
      A filter published to ALC showed under "Published by me" (own access), and under "From SG" when viewing as ALC
      (view-as also shows your own publications, exactly as ALC sees them). Delete with confirmation worked;
      `AUDIT publish` / `AUDIT unpublish` were logged.
- [x] Gadget conditions (2026-12-02): "Exclude done tickets" on the status pie removed the Closed slice (796)
      and showed "Only tickets where Status category is not Done."
- [x] Saving gadget conditions (2026-12-02): saved a private filter with that condition, reloaded the page, picked
      the filter → the pie came back without Closed and with the note; the priority bar stayed unfiltered. Deleted.
- [x] Admin preset conditions (2026-12-02): preset limited to SG, pie by status with "Status is not Closed" picked
      from the admin value picker ("Closed (760)"). Saved; condition shown in the Gadgets column after reload. In the
      portal it showed under "Recommended" ("· 1 chart"), loaded its one-gadget layout, the pie had no Closed slice
      and showed "Only tickets where Status is not Closed." Removed and saved again.
- [x] Dashboards (2026-12-02, as SG admin, Custom UI): quick search "1–10 of 7,495" with Next/Previous; created a
      private dashboard with a table (`statusCategory != Done`, 489) and two pies, one with "Exclude done tickets"
      (no Closed slice, note shown); edited the table JQL; deleted the dashboard.
- [x] Organization mapping (2026-12-02): SG → SGSTLG as "Whole project" (warning shown, `AUDIT mappings … whole-project
      access for SG` logged). SGSTLG tickets appeared (117; quick search 7,495 → 7,612), and clicking SGSTLG-118 opened
      the read-only view (fields, description, no comments). Mapping removed again.
- [x] Reporting on the help center (2026-12-02, as SG admin, v2.30.0): collapsed header, opens to Quick search
      "1–20 of 7,495"; frame 723px wide in an 819px window (full content width), height follows content. Saved a
      private filter from the JQL box → selected and run, Update/Delete shown → deleted with confirmation.
- [ ] Inline ticket view with ← Back (needs a mapped project), Update filter, filter charts below the table.
- [ ] Dashboards as a portal-only customer; half-width gadgets side by side on a normal desktop screen (the test pane
      was only 800px wide, so they stacked); publish/recommend a dashboard and open it as a recipient; view-as with a
      mapping of another organization (must not apply; covered by unit tests).
- [ ] Real recipients: as a customer of a target org, it shows under "From SG" with only their tickets. As a non-SG customer, no view-as.
- [ ] Save an admin preset limited to one org and check that only that org's customers see it.
- [ ] Try break-out JQL as a customer (`x) OR (y`, `ORDER BY key, (x)`): it should show a "rejected" error.

## Known behaviour

- Tables show 10/20/50 rows per page (Quick search: 20) with Previous / Next.
- Jira's JQL error messages are shown to the customer. They may mention the allowed project keys and the
  customer's own org names.
- Search runs as the app, so the caller's own Jira permissions are not used. The rule above is the only gate.
- The admin page loads all JSM organizations only when the preset editor opens (large sites have many orgs).
