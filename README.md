# JSM Portal JQL Search (Forge)

Lets **portal-only customers** (no Jira Software / JSM agent license) run JQL from the JSM customer portal,
save their searches as filters, and see them as charts (gadgets). Results are limited to tickets whose **issue
security level name equals the name of one of the customer's JSM organizations**; if the organization has a
**dedicated Jira user**, customers additionally see every ticket that user can see. Clicking a key opens the
request in the customer portal. Each portal request also shows a **Linked Requests** panel.

> **Status:** deployed to the Forge **development** environment on the sandbox only. **Not deployed to
> production.** See "Verify on the dev site" below for what has been tested.

## Where it appears

Reporting is in one place: **"Reporting"** in the portal user menu (Custom UI, `static/dashboard`). Nothing is
added to the help center page itself. Each portal request also has a **"Linked Requests"** panel (see below).

| Location | Module |
|---|---|
| Portal user menu (avatar, top right) → **"Reporting"** (fullscreen modal) | `jiraServiceManagement:portalUserMenuAction` (`jql-portal-menu`, `viewportSize: xlarge`) |
| Portal request → **"Linked Requests"** panel | `jiraServiceManagement:portalRequestDetailPanel` (`linked-requests-panel`, Custom UI, same resource as Reporting) |

**Everything is a dashboard.** The dashboard picker starts with the built-in **Quick search** dashboard: one
"Filter results" table plus the saved-filter bar (pick a filter or type JQL → Search; *Save as filter*,
*Update filter*, *Delete filter*). When a picked filter has its own charts (for example an admin preset), they
show below the table. All other entries are dashboards (own, shared, published, recommended); their gadgets can
copy the JQL of any saved filter.

The app makes no API calls until the modal is opened. Tickets without a portal page open in the read-only ticket
view inside the modal (← Back returns to the dashboard with its page and sort kept).

The list's **Type** column shows the work item type icon, with the type and request type on hover. The backend
fetches icons with app permissions and returns them inline as `data:` URIs, so customers don't need access to
Jira's icon URLs. With app permissions, Jira returns icon URLs through `api.atlassian.com/ex/jira/<cloudId>/…`,
so that prefix is removed before fetching.

**Full screen.** The menu item's own modal can be at most `viewportSize: xlarge` (about 950px on a 1600px
screen); `max` is not allowed there, and custom sizes pass the manifest schema but break in the portal (checked
on the sandbox, 2026-12-01: `{width: 95vw, height: 90vh}` hid the menu item, `{width: 1600px}` was ignored and
broke every backend call). So the menu modal only launches Reporting: it opens a second modal with the same
resource through `@forge/bridge` `Modal` with `size: 'fullscreen'` and closes itself when that one is closed.
The fullscreen modal gets `context: {fullscreen: true}` (read as `extension.modal.fullscreen`); a modal keeps the
module type of whatever opened it, so that flag decides what renders. If the fullscreen modal can't be opened,
the small modal shows an error and an "Open Reporting" button. Tables scroll sideways when they don't fit.
(Until v2.30.0 Reporting was a panel on the help center; see git history.)

| Location | Module |
|---|---|
| Jira settings → Apps → "JSM Portal JQL Search" | `jira:adminPage` (searchable projects, organization mappings, linked requests panel, approved fields, preset filters, shared dashboards) |

On the admin page, "Searchable service projects", "Author organizations" and the main Save are always visible. The
other seven sections (Organization → dedicated user, Access log, Linked requests panel, Shared dashboards, Published
filters, Approved fields, Preset filters) are collapsible and closed when the page loads (`src/frontend/expand.jsx`).
Closing a section keeps its unsaved input; sections with their own Save show "Unsaved changes" next to the title.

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
   With a dedicated user (below) the scope part becomes an OR of rules, e.g.
   `((project in (SGSD) AND level in ("SLV")) OR (project in (SLV) AND (level is EMPTY OR level in ("None")))) AND (<customer JQL>) …`
4. Customer JQL is rejected if its parentheses/quotes could break out of the `( … )` wrapper (e.g. `x) OR (y`).
5. Every returned issue is checked again (project + security level) before it's sent to the browser.

No org/level match → nothing is visible. Tickets without a security level are never shown, not even to their reporter.

## Linked Requests panel (portal request)

Moved here from `scigames-jira-extensions` (branch `feature/linked-requests-panel`, **not deployed yet**). It shows
linked PR tickets (key, status, release), linked IR tickets (key, status) and the request's attachments.
Rules in `src/lib/panel.js` (tested in `test/panel.test.js`), Jira calls in `src/panel.js`, UI in
`static/dashboard/src/panel.jsx`. The panel is Custom UI and uses the Reporting resource, because only Custom UI
can open a fullscreen modal (`@forge/bridge` Modal); `index.jsx` decides from the context what to render (the
panel, Reporting, or one ticket).

- **Request check.** Before anything is read, the backend asks JSM **as the calling user** whether they can open
  the request (`/rest/servicedeskapi/request/<key>`). If not, the panel shows "Access denied." The request key
  comes from the platform's context when it has one, otherwise from the browser. A refusal is written to the
  app log with the request, the account, its account type and the HTTP status (`panel: request check refused`).
- Linked tickets show only for requests of the configured service project. Attachments always show.
- PR and IR rows include links in both directions.
- The request, its links, linked IRs and attachments are read as the app and don't depend on the caller's access.
  The "Linked IR" section shows only when at least one outward IR exists.

**Linked PRs use the access rules** ("Access rules and access log" below):

| Caller's access | "Linked PR" section |
|---|---|
| Dedicated user of the organization | Every linked PR that user can see in Jira |
| Own Jira access (author organization such as SG, or licensed without a dedicated user) | Every linked PR the caller can see in Jira |
| Denied (no license and no dedicated user; no or several organizations) | "Access denied." |
| Dedicated user fails (token rejected or missing, Jira error) | An error message; no fallback |

- Jira decides which PRs come back. The former rule (outward link with no or a public level, inward link with no
  level) is gone, and the two level settings were removed from the admin page.
- The section shows as soon as a PR is linked, so a denied customer learns that a linked PR exists, nothing more.
- **Where a linked key leads** (PR and IR alike, `linkMode` in the panel data):

  | Caller's access | A linked key opens |
  |---|---|
  | Dedicated user of the organization | Reporting's **read-only ticket view** in a fullscreen modal (`issueDetail`): fields, description, attachments, embedded screenshots, public comments |
  | Own Jira access | The ticket in Jira (`/browse/<key>`, new tab) |
  | Denied | Nothing; the key is plain text |

  The ticket view applies Reporting's rules for the organization, not the panel's: a linked ticket the dedicated
  user can't see, or one in a project that doesn't name that user in Browse Projects, shows "This ticket does
  not exist or you are not allowed to see it." The PR list itself is still read directly as the dedicated user,
  so such a PR can be listed but not opened.
- Licensed users may see Atlassian's one-time consent prompt the first time the panel reads with their own access.
- Access log entries: `panel` (request key, result, how many linked PRs came back); opening a ticket writes
  Reporting's `ticket detail` entry.

**Settings on the admin page** ("Linked requests panel", own Save button; stored as `config.panel`): service
project, PR and IR work type names, planned-release field. Defaults: `SGSD`, `PR`, `IR`. The planned-release
field has no default (its ID differs per site); until an admin picks one, the Release column is left out.

## Organization → dedicated user (admin)

On the admin page an organization can get a **dedicated Jira user** (for example `portal-acme@…`). Everything that
user may see in Jira, its normal **Browse projects** permission (project roles or permission scheme) and its
**issue security levels**, becomes visible to the organization's customers **on top of** their own requests
(service projects + level named like the organization), whether or not they have a Jira license. Permissions are
managed in Jira, not in the app. An organization switches over as soon as the user is saved.

- **Two ways to sign in**, chosen per organization (`src/read-user.js`, `src/lib/credentials.js`):
  - **Service account (client ID + secret).** An Atlassian service account
    (admin.atlassian.com → Directory → Service accounts) with an **OAuth 2.0 credential** that has the scopes
    `read:jira-work` and `read:jira-user`. The app exchanges the ID and secret for an access token
    (`POST https://auth.atlassian.com/oauth/token`, `grant_type=client_credentials`, valid for 60 minutes; renewed
    2 minutes before it runs out or when Jira rejects it) and calls Jira with `Authorization: Bearer …` on the API
    gateway, `https://api.atlassian.com/ex/jira/<cloudId>`. Service accounts use no Jira seat (5 per organization
    free, more with Atlassian Guard).
  - **User (email + API token).** Created while logged in as that user. A **classic** token signs in on the site
    itself; a **scoped** token (same two scopes; also what a service account's API token is) only works on the API
    gateway. Saving tries the site first, then the gateway (only the gateway for `@serviceaccount.atlassian.com`
    addresses), and stores which one worked (`via`). Mappings from before this change are API tokens on the site.
- Saving checks every new secret or token first (`/rest/api/3/myself`; for API tokens the email must match;
  for OAuth the credential must have both scopes if its scope list names classic scopes) before anything is
  stored. Secrets go to Forge **secret storage** (`kvs.setSecret`): the client secret under `mapping-secret:<id>`,
  its current access token under `mapping-access:<id>`, an API token under `mapping-token:<id>`. They aren't in
  the config, aren't logged and are never sent back to the browser. Removing a mapping or switching its sign-in
  type deletes the old secret.
- **Jira setup per dedicated user:** access to Jira Software (a service account uses no seat) and Browse on the software projects it should show
  (e.g. the PR project), with the security levels customers may see. It needs **no access to the service
  projects**: customers reach their own requests through the portal and the classic rule. It must not be a member
  of another organization's level or of internal levels (e.g. "SG-internal").
- **Only projects that name the user count** (`namedInBrowse` in `src/index.js`, `browseGrant` in
  `src/lib/mapping.js`). A project the user can browse is used only if its Browse Projects permission names the
  user **individually**: granted to the user itself, or to a project role the user was added to as an individual
  member. Access through a group, "any licensed user" (e.g. team-managed projects with open access) or a public
  grant does not count, so such projects stay out. The app reads the permission scheme and the role members as
  the app; a project whose permissions can't be read is left out.
- **One search for both parts** (`getScope` in `src/index.js`, `buildScopeRules` in `src/lib/mapping.js`). Signed in
  as the dedicated user, the app reads **as that user** which projects it can browse (`/rest/api/3/project/search?action=browse`)
  and which security levels it can see in each (`/rest/api/3/project/{key}/securitylevel`). In each project the
  organization sees tickets **without** a security level plus tickets with one of those levels. These rules are
  OR-ed with the classic rule and the search runs **as the app**, so paging, sorting and totals cover service
  requests and software tickets together.
- **Checked as the dedicated user before showing** (`verifyAsReadUser`): every ticket on a result page that is not
  from a searchable service project is fetched as the dedicated user (`/rest/api/3/issue/bulkfetch`); Jira leaves
  out what that user can't see, and those tickets are dropped. This covers search, tables, charts, the Links column
  and the ticket view. A page can therefore be shorter than its size, and the total (counted for the rule) slightly
  high. A chart checks up to 1,000 tickets in batches of 100.
- The projects and levels are cached for **10 minutes** per mapping (`mapping-grants:<id>`), so **new** access for
  the user shows within 10 minutes. Identical calls as the dedicated user are reused for **60 seconds** (in memory,
  per server instance), so access **taken away** applies within a minute. Saving the mappings clears both.
- **Fails closed, no fallback:** if the secret or token is missing, revoked or rejected, or Jira fails, customers of that
  organization get "Your organization's access to Jira is not working at the moment…" in Reporting and in the
  panel's PR section, and the access log gets an `error` entry. They do not fall back to their own requests only.
- At most one dedicated user per organization; at most 200 projects per user are used.
- Author organizations (e.g. SG) can't get a dedicated user. With view-as, the viewed organization's dedicated
  user applies.
- **Comments on software tickets** (`addComment` in `src/index.js`, `src/lib/comments.js`). Portal customers have
  no Jira license and can't comment on software projects themselves. If the admin ticks "Customers may comment on
  software tickets" for the organization's mapping (off by default), the ticket view shows a comment box on
  tickets that came through the dedicated user (not on the organization's own service requests, which are
  commented on in the portal, and not for authors using view-as). The comment is posted **as the dedicated user**
  and starts with *"Comment from <name> (<organization>) via the portal:"*; plain text only, at most 5,000
  characters, no attachments, no editing. The ticket is checked with the caller's access first, exactly as for
  viewing it. Jira decides the rest: the dedicated user needs **Add Comments** in the project, and a service
  account or scoped token also the scope **`write:jira-work`** (classic API tokens need nothing more). Software
  projects have no internal comments, so a comment is visible to everyone who can see the ticket. Every comment
  writes an access log entry (`comment`, with the comment id, or `error`).
- Every ticket opens in the app's **read-only ticket view** inside Reporting, so opening one never leaves it
  and "Back" returns to the results as they were. Tickets of the searchable service projects also show "Open in
  portal" there (below the dates), which opens the request in the portal in a new tab (to comment or act on
  it). Reporting takes up where the reader left it: the chosen dashboard, the quick search's last query and
  filter, the page and sort order of every table and (for authors) the organization viewed as are kept in the
  reader's browser, not in the app. A remembered page counts only for the same query, columns and view; if its
  place in the results is no longer valid, the table starts at page one. The view shows the
  ticket's content (approved fields, description, visible links and the **comments customers may read**:
  no visibility restriction and, on service project tickets, not internal; the newest 50). Comments of
  tickets found through the dedicated user are read as that user.
  The view is laid out like Jira's work item view. Left, in sections that fold: "Key details" (description),
  "Attachments" (list with name, size, date added, view and download), "Linked work items" (grouped by
  relation; type icon, key, summary, status) and "Activity" (comments). Right: status, a "Details" panel and
  "More fields" (the approved custom fields, folded until opened).
  Comments are separated by a line and show the author's initials (one colour per person on the ticket), name
  and a relative time, newest first; the reader can switch to oldest first, and the browser remembers the
  choice. Text stays plain (no bold, lists or tables), and profile pictures are not loaded.
- **Columns of the quick search**: "Columns" above the table lets every reader add, remove and reorder the
  columns (the standard ones and the approved custom fields, at most 20). The choice is kept in the reader's
  browser, not in the app; "Reset to default" returns to the standard set.
- **Search bar and table of the quick search**: the JQL field colours fields, keywords, values and numbers
  (`src/lib/jql-highlight.js`; display only, the query is not changed). The table shows 50 tickets per page,
  uses the height of the window, and keeps every row one line high (longer values are cut and shown on hover).
  Values of asset fields are shown as tags, one per asset, in the table and the ticket view.
- **Export**: "Export" in the header of every results table offers Excel and PDF. Both hold all tickets matching
  the query (not only the page on screen) with the table's columns in the same order, up to 1,000 tickets; a
  longer result is cut and says so. The tickets are loaded page by page through the same call as the table, so
  an export never holds more than the reader sees (also with "View as organization").
  - Excel: a real `.xlsx` file written in the browser (`src/lib/xlsx.js`, no library): header row fixed and
    filterable, column widths, coloured status cells, dates as real dates, and a second sheet "About" with the
    query, the time of the export and the ticket count.
  - PDF: a print view of the table with the same cells as on screen (status labels, initials, tags, icons),
    which opens the browser's print dialog; "Save as PDF" there gives the file (A4 landscape, header row
    repeated on every page). Long values wrap instead of being cut.
- **Shareable ticket links** (e.g. for release notes): "Copy link" in the ticket view gives
  `<site>/servicedesk/customer/portals?ticket=KEY`. The app's footer module on the help centre's start page
  (`ticket-link-opener`; it shows nothing but takes up a strip at the bottom of that page) reads the key from
  the page address and opens the ticket's read-only view in full screen. The link grants nothing: the ticket
  loads through the same access check as in Reporting, so a reader who may not see it gets the usual "does not
  exist or you are not allowed to see it".
  Developers get the link on the item itself: the issue view of **software projects** in Jira has a "Customer
  link" entry in the details on the right (module `customer-link`) with the link and a copy button. Nothing is
  stored on the issue. The pattern is fixed, so links can also be written by hand or generated.
- The **work type** is shown by name: as the table column "Work type" (icon and name), as a field to group
  charts by, and as the first field in the ticket view's "Details".
- Not covered by the rules: Browse permission granted only through "Reporter"/"Assignee", or security levels
  granted only through a user field, depend on each ticket, so such tickets are not found.
- Calling the site with the token needs the egress permission `*.atlassian.net` (manifest `external.fetch.backend`).
  That made 3.0.0 a major version, and it's no longer eligible for "Runs on Atlassian".
- Saving logs `AUDIT mappings: … SG -> <accountId>` and writes access log entries.
- Every Reporting call for an organization with a dedicated user writes one access log entry (action `search`,
  `table`, `charts`, `field values` or `ticket detail`, with the JQL or ticket key), so a dashboard writes one per gadget.
- **Check access** lists the projects and levels that are used, the browsable projects that are **not used** with
  the reason, and warns when the user can see a level named like another organization.
- **Attachments and embedded screenshots in the ticket view** (`src/lib/attachments.js`, `loadTicket` and
  `attachmentFile` in `src/index.js`). Customers have no Jira login, so files are loaded through the app with the
  same access that showed the ticket (the dedicated user, or the app for the classic rule).
  - Screenshots embedded in the description or a comment are shown in place, only inside text that is shown.
    The text names a file by a media id; Jira's rendered text (`renderedFields`, `renderedBody`) carries the
    attachment ids. Files are rendered as links that also carry the media id (exact match); images come in the
    same order as in the text and are matched by order and file name. Embedded non-image files show as a link.
  - The **Attachments** list leaves out files that are referenced only in comments customers may not read. If a
    ticket has more than 500 comments or they can't all be read, only files referenced in shown text are listed.
    On service project tickets the list is exactly what the portal shows for the request.
  - A file with no reference in any text is listed.
  - Only files the ticket view listed for the caller are served (remembered for 60 seconds per caller and
    ticket; otherwise the ticket is checked again). A file is handed to the page in pieces of 2.5 MB, one call each, and joined in the browser (a Forge function can't answer with more than 5 MB); each piece is read from Jira with a Range request where Jira allows it. Files over 25 MB are listed but can't be opened; the access log gets one `attachment` entry per file, when its first piece was read; large images are previewed
    scaled down by Jira. Images open in an overlay, other files download. At most 40 images are shown in place
    per ticket and 100 files listed. Opening or downloading a file writes an access log entry (`attachment`).

## Access rules and access log (shared layer)

Built on the branch `feature/linked-requests-panel`, **not deployed yet**. The Linked Requests panel and
Reporting both use this layer. They differ in two ways. Without a dedicated user, **Reporting keeps the classic
rule for everyone** (licensed or not, run as the app), while the panel's linked PRs use the table below. With a
dedicated user, the panel reads linked PRs directly as that user, while Reporting searches as the app with that
user's rules and then checks each ticket as that user (see "Organization → dedicated user").

**Whose Jira permissions a request runs with** (`resolveAccess` in `src/lib/access.js`, tested in `test/access.test.js`):

| Caller | Runs as |
|---|---|
| Member of an author organization (e.g. SG; internal staff, all licensed) | The caller's own Jira access. With view-as, the rule of the viewed organization applies. |
| Organization **with** a dedicated user | The dedicated user, for everyone, licensed or not |
| Organization **without** a dedicated user, caller has a Jira license | The caller's own Jira access |
| Organization without a dedicated user, caller has no license | Denied ("Access denied.") |
| No organization, or more than one (customers belong to exactly one) | Denied |

- An organization switches to its dedicated user as soon as an admin maps one. There is no other switch.
- Author organizations can't get a dedicated user (the admin page doesn't offer them, and saving is refused);
  an organization with a dedicated user can't be made an author organization.
- If the dedicated user can't be used (token rejected or missing, Jira error), the request fails with an error.
  There is no fallback to the caller's own access.
- `src/read-user.js` makes the calls as the dedicated user (`requestAsReadUser`, GET and POST, `/rest/` paths on
  this site only) and raises `ReadUserError` (`auth`, `missing-token`, `other`).

**Check access** on the admin page warns when the dedicated user can see a security level named like another
organization (`mappingWarnings` in `src/lib/mapping.js`).

**Access log** (admin page → "Access log", `src/audit.js` + `src/lib/audit.js`):

- One stored entry per event (`audit:<countdown time>:<id>` in Forge KVS, deleted by Forge after 30 days) and the
  same line in the app log (`AUDIT access: …`).
- An entry holds time, account ID, organization, access mode, action, ticket key or search text (cut at 200
  characters), result and reason. No tokens; email addresses in free text are replaced by `[email]`.
- The admin page shows the newest 200 (of the newest 1,000 looked at), optionally for one organization.
- Written today: `mapping-saved`, `mapping-removed`, `check-access`, `panel`, and for Reporting
  as a dedicated user `search`, `table`, `charts`, `field values`, `ticket detail`.
- "Licensed" is what Forge reports for the caller (`context.accountType === 'licensed'`). If Forge reports
  nothing, the caller counts as unlicensed and a warning is logged.
- Not yet checked on a site: that the entries expire after 30 days and that the key listing returns the newest
  entries first (the page sorts what it gets, but a different order would hide newer entries beyond 1,000).

## Dashboards (Custom UI)

Portal user menu → **Reporting**. Built with Custom UI (plain React + CSS) because UI Kit tables can't scroll
sideways, and a 12-column table doesn't fit the portal's width.

- A dashboard has a name and up to 12 gadgets. Tables are always full width; charts are full width or side by side
  (three per row in the fullscreen modal, two below 1100px, one below 720px; stored as `width: 'half'`):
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

## Suggestions in the JQL field

While typing in the JQL field of Reporting, a list under the field suggests what fits at the cursor: fields,
operators, values, `AND` / `OR`, `ORDER BY` and its direction (Up/Down to choose, Enter or Tab to take, Escape
to close). The logic is in `src/lib/suggest.js` (pure, unit-tested); the data comes once per viewer from the
resolver `jqlSuggestions`:

- **Fields**: a fixed list of system fields plus the approved custom fields. People fields (assignee, reporter)
  are not suggested, and there is no syntax colouring or error marking.
- **Type names**: from the workflows of the projects in the viewer's scope (at most 12 projects).
- **Status names**: the statuses that tickets of those projects are in right now (whole project, found with a few
  small searches and kept for 10 minutes). Workflow statuses that no ticket uses, such as helper steps named like
  actions, are not suggested.
- **Component and version names**: only for projects the organization's dedicated user is named in. The service
  projects are shared by all organizations, so their components and versions are not suggested.
- **Priority and resolution names**: the site-wide lists. Dates get a few relative values (`-7d`, `startOfMonth()`).
- Queries the logic does not follow (`WAS`, `CHANGED`, functions with arguments) get no suggestion until the
  next `AND` / `OR`.

Suggestions only help typing. What a search returns is restricted exactly as before; a customer can still type
any field or value by hand.

## Asset fields (e.g. Product)

Fields of the type "Assets objects" can be approved like any other custom field (admin page → Approved fields).
A ticket only carries the ids of its assets, so the app reads the names from Assets (scope
`read:cmdb-object:jira`, as the app; `src/lib/assets.js` + the Assets part of `src/index.js`):

- **Names on tickets**: table columns, charts and the read-only ticket view show the asset names of approved
  asset fields, for the tickets the viewer can see anyway. If Assets can't be read, the values stay empty and a
  warning is logged.
- **Which assets belong to an organization** (suggested as values in the JQL field, at most 300 per field, kept
  for 10 minutes). Jira keeps a filter per field context, but an app cannot read it (tested: the app, the
  admin through the app and a dedicated user are all refused). The app therefore follows how the two asset
  schemas of this site are built; nothing is configured on the admin page:
  - **"Project Specific Select Field"**: one asset type per field and context, named
    `<field name> - <context name>`; names over 50 characters were cut to 41 characters plus `~` and a code and
    are found by their start. The app reads the field's contexts and their projects (public API), takes the
    contexts of the projects the organization can see (service projects plus those of its dedicated user; a
    project without its own context uses the global one) and returns the assets with `Disabled != true`. If
    assets of a type list organizations (attribute `Organizations`, e.g. `Product - SGSD Product`), only the
    assets naming the organization are returned.
  - **"SGSD Change Assets"**: used when the first schema gives nothing. The asset type is learnt from a few
    tickets that have a value in the field. Customer: the customer named like the organization; Product: its
    products; Component: the components of those products; security_level: the one named like the organization.
    A customer whose name matches no organization (today AZL, TEST) is offered to nobody.
    Fields of this schema are for the work type **Change** only: on tickets of another work type their values
    are not shown (table columns, charts, ticket view), and the fields and their values are not suggested once
    the query names another work type (`type = IR`); without a work type in the query they are offered.
  - Fields of other schemas get no suggestions; the value can still be typed.
  - A context whose filter in Jira deviates from this naming is not followed. **Show assets** on the admin page
    (Approved fields) shows what one organization gets per approved asset field and from which contexts.
- This only feeds suggestions. What a search returns stays restricted as before.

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
request, never by view-as) get two extras in Reporting:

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

Charts are dashboard gadgets (side by side, up to three per row, or full width). A saved filter can also carry its own charts (admin presets);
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
- **Layouts:** up to 6 gadgets (updating a filter's JQL from Quick search keeps its stored layout). "Edit gadgets" changes the current layout; saving or updating a filter stores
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
mappings (level rule vs whole project, other orgs' mappings never apply, multi-rule JQL), dashboard
validation (columns, sort whitelist, JQL copies, limits), the access rules and "Check access" warnings, access log
entries and the Linked Requests panel (link directions, PR and
IR rules, settings validation).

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
- [x] Reporting in the user menu (2026-12-02, as SG admin, v2.31.0): no panel on the help center any more; user
      menu → Reporting opens the modal with Quick search and real tickets (modal 651px in an 819px window).
- [x] Fullscreen Reporting (2026-12-03, as SG admin, on scientificgames-ils-sandbox-2 in the separate DEV
      environment `fullscreen-smoke`): user menu → Reporting opens the fullscreen modal directly (1552px wide in a
      1600px window, 771px in 819px; xlarge was 920px / 651px); backend calls work inside it; closing it leaves no
      modal open. Not yet checked as a portal-only customer or with real data on that site.
- [x] Dedicated user mapping (2026-12-02, v3.0.0): admin form renders; saving with a fake token reached the site
      with Basic auth and was refused ("Jira rejected the email or API token"); nothing stored.
- [ ] Linked Requests panel (moved in, never deployed from this repo): renders on a portal request; "Access denied."
      for a request the caller can't open; panel settings save on the admin page and the Release column appears
      once a field is picked.
- [ ] Panel access modes: customer of an organization with a dedicated user sees that user's linked PRs; unlicensed
      customer without one sees "Access denied." in the PR section but still IRs and attachments; SG staff and
      licensed users see their own; a revoked token shows the error. Forge reports `licensed` for agents and not
      for portal-only customers.
- [ ] Panel as Custom UI (never deployed): renders on a portal request with the three lists; as a customer of an
      organization with a dedicated user a PR or IR key opens the fullscreen ticket view and Back closes it; with
      own access the key opens Jira; a refused request check is in the app log with its HTTP status.
- [ ] Access layer (never deployed): "Check access" shows the two warnings; SG is not offered for a dedicated user;
      the access log lists mapping changes and checks, newest first, and filters by organization.
- [x] Dedicated user with a real API token (2026-12-10, SB2, organization SLV): saving checked the token; Check
      access listed 4 projects (SLV with "None"; EEF, NAME, PRO are open team-managed projects).
- [ ] Combined search for an organization with a dedicated user (view as SLV, then as a real SLV customer): own
      SGSD requests and SLV project tickets in one list with paging, sorting and totals; "SG-internal" tickets
      absent; the Links column, charts and the ticket view work; revoking the token shows the error.
- [ ] Comments in the Reporting ticket view: only unrestricted, non-internal ones.
- [ ] Named in Browse Projects (never deployed): Check access for SLV lists `SLV` as used and `EEF`, `NAME`, `PRO`
      as not used; view as SLV no longer returns `EEF` tickets; a user added individually to a project role counts.
      The app must be allowed to read permission schemes and role members (otherwise every project is left out).
- [ ] Attachments in the Reporting ticket view (never deployed): the list, thumbnails, screenshots in place in
      description and comments, the overlay, a download, a file over 3 MB, and a file that is only in a restricted
      comment (must not appear). Loading file content with `redirect=false` as the app and as the dedicated user.
- [ ] Inline ticket view with ← Back (needs a dedicated user mapping), Update filter, filter charts below the table.
- [ ] Dashboards as a portal-only customer; three side-by-side charts per row on a wide screen; publish/recommend a dashboard and open it as a recipient; view-as with a
      mapping of another organization (must not apply; covered by unit tests).
- [ ] Real recipients: as a customer of a target org, it shows under "From SG" with only their tickets. As a non-SG customer, no view-as.
- [ ] Save an admin preset limited to one org and check that only that org's customers see it.
- [ ] Try break-out JQL as a customer (`x) OR (y`, `ORDER BY key, (x)`): it should show a "rejected" error.

## Known behaviour

- Tables show 10/20/50 rows per page (Quick search: 20) with Previous / Next.
- Jira's JQL error messages are shown to the customer. They may mention the allowed project keys and the
  customer's own org names.
- Search never uses the caller's own Jira permissions: it runs as the app under the rules above; tickets found
  through a dedicated user's rules are then checked as that user.
- The admin page loads all JSM organizations only when the preset editor opens (large sites have many orgs).
