# JSM Portal JQL Search (Forge)

Lets **portal-only customers** (no Jira Software / JSM agent license) run JQL from the JSM customer portal,
save their searches as filters, and see them as charts (gadgets). Results are limited to tickets whose **issue security level name equals
the name of one of the customer's JSM organizations**. Clicking a key opens the request in the customer portal.

> **Status:** deployed to the Forge **development** environment on the sandbox only. **Not deployed to
> production.** See "Verify on the dev site" below for what has been tested.

## Where it appears

| Location | Module |
|---|---|
| Help center home, top panel (**collapsed by default**, click "▸ Search your organization's tickets"): saved filters + ticket list (no charts) | `jiraServiceManagement:portalHeader` (`pages: help_center`) |
| Portal user menu → **"Reporting"** (xlarge modal): saved filters, **Charts** tab (2 gadgets per row) + List tab | `jiraServiceManagement:portalUserMenuAction` |

In both places the JQL box sits in a collapsed **"▸ Advanced search"** section. All visible tickets are listed
on load, and picking a saved filter runs it. The same UI file (`src/frontend/portal.jsx`) serves both modules
and switches on `moduleKey`.

The help center panel makes no API calls until it's expanded for the first time.

The filter actions (Save as new / Update / Delete filter) sit inside "Advanced search", next to Search.
The list's **Type** column shows the work item type icon, with the type and request type on hover. The backend
fetches icons with app permissions and returns them inline as `data:` URIs, so customers don't need access to
Jira's icon URLs. With app permissions, Jira returns icon URLs through `api.atlassian.com/ex/jira/<cloudId>/…`,
so that prefix is removed before fetching.

The Reporting modal uses `viewportSize: xlarge` (about 950px on a 1600px screen), the widest size that works.
Custom sizes pass the manifest schema but break in the portal (checked on the sandbox, 2026-12-01):
`{width: 95vw, height: 90vh}` hid the menu item, and `{width: 1600px}` was ignored and broke every backend call
in the modal. The help center panel's width comes from the portal layout and can't be changed by the app.
| Jira settings → Apps → "Portal JQL search" | `jira:adminPage` (searchable projects, chart fields, preset filters) |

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
4. Customer JQL is rejected if its parentheses/quotes could break out of the `( … )` wrapper (e.g. `x) OR (y`).
5. Every returned issue is checked again (project + security level) before it's sent to the browser.

No org/level match → nothing is visible. Tickets without a security level are never shown, not even to their reporter.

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

Charts live in the **Reporting** modal (user menu). It opens on the **Charts** tab, with **List** next to it.
Charts follow the last search (or the selected filter) and are laid out **two per row**. The default layout
is pie by status and bar by priority.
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
filter validation, preset visibility by org, merging of shared filters, and chart aggregation (grouping,
"Other" folding, custom field value shapes, stacked counts, time buckets, gadget validation).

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
- [ ] Real recipients: as a customer of a target org, it shows under "From SG" with only their tickets. As a non-SG customer, no view-as.
- [ ] Save an admin preset limited to one org and check that only that org's customers see it.
- [ ] Try break-out JQL as a customer (`x) OR (y`, `ORDER BY key, (x)`): it should show a "rejected" error.

## Known behaviour

- Pages hold up to 50 results; "Load more" fetches the next page.
- Jira's JQL error messages are shown to the customer. They may mention the allowed project keys and the
  customer's own org names.
- Search runs as the app, so the caller's own Jira permissions are not used. The rule above is the only gate.
- The admin page loads all JSM organizations only when the preset editor opens (large sites have many orgs).
