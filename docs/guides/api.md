# API reference

The Tiles API serves the browser app, edge agents and your own integrations. This reference is
generated from the code (`tiles-apidoc`, T6.05); the machine-readable description is
[openapi.json](openapi.json), and a running API shows it interactively at `/docs`.

## Conventions

- **Addresses.** Every path below is relative to the API's address (for example
  `https://api.tiles.example.com`). Most live under a site: `/sites/{site_id}/…`; `GET /sites`
  lists the sites you can see.
- **Signing in.** Send the access token from your OpenID Connect provider as
  `Authorization: Bearer <token>`. Outside production, a request without a token acts as a
  development user (`X-Tiles-User: someone@example.com` picks which).
- **Who may call.** Each endpoint says who may call it:
  - *anyone*: no sign-in;
  - *signed in*: any user;
  - *site member*: any role on the site, viewer and up;
  - *engineer* or *admin*: that role on the site or above. Organisation admins are admins of
    every site.
  - *edge agent*: an agent's own token, `Authorization: Bearer tla_…`.

  Some endpoints narrow this further (only an insight's author, a review's named reviewer); their
  description says so, and anyone else gets a `403`.
- **Bodies** are JSON, with times in ISO 8601 with a time zone. Unknown fields are refused.
- **Errors** answer with a status and `{"detail": "…", "code": "…", "params": {…}}`: `detail` in
  English words meant for people, `code` naming what went wrong whatever the language
  (`warning.not_found`; `http.404` for a path the API doesn't serve), and `params` the values in the
  words, so a client can say it in its own language (the browser's catalogue has `api.<code>`). A
  refusal about one field of what was sent names it too, as `field` (`"field": "webhook_url"`). A
  `422` for an invalid body has `code` `validation` and lists each problem with its `type`. By status:
  - `401`: sign in;
  - `403`: your role isn't enough;
  - `404`: no such thing on this site;
  - `409`: a conflict, for example a newer commit;
  - `422`: an invalid request, with each problem listed;
  - `503`: busy or unreachable. `Retry-After` says when to try again.
- **Lists** take `limit` and `offset` where they can be long.
- **Request ids.** Every answer carries `X-Request-ID`; quote it when you report a problem.
  You may send your own.
- **Changes** follow [semantic versioning](../releasing.md): within a major version, endpoints
  and fields are only added.

## Endpoints by area

[Feedback](#feedback) · [Home](#home) · [Notifications](#notifications) · [Preferences](#preferences) · [Saved views](#saved-views) · [UX analytics](#ux-analytics) · [apps](#apps) · [auth](#auth) · [copilot](#copilot) · [datasets](#datasets) · [detection](#detection) · [documents](#documents) · [edge agents](#edge-agents) · [imports](#imports) · [insights](#insights) · [maintenance history](#maintenance-history) · [members](#members) · [menu](#menu) · [meta](#meta) · [models](#models) · [notifications](#notifications) · [ontology](#ontology) · [organisation sign-in](#organisation-sign-in) · [provisioning](#provisioning) · [recommendations](#recommendations) · [reviews](#reviews) · [runs](#runs) · [search](#search) · [signals](#signals) · [sites](#sites) · [sweeps](#sweeps) · [warnings](#warnings) · [work orders](#work-orders)

## Feedback

### `GET /sites/{site_id}/feedback`

**Who:** admin. **Answers:** 200, 422.

The site's feedback, newest first, without the screenshots themselves (admins).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `mood` | query | `unhappy` \| `neutral` \| `happy` | no |
| `limit` | query | integer | no |

### `POST /sites/{site_id}/feedback`

**Who:** site member. **Answers:** 201, 422.

Send feedback about Tiles to the site's admins (any member). Anonymous unless `named`; a screenshot only if attached. At most 60 an hour per site (429 beyond).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** FeedbackIn (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/feedback/{feedback_id}`

**Who:** admin. **Answers:** 204, 422.

Delete a piece of feedback and its screenshot (admins).

| Parameter | In | Type | Required |
|---|---|---|---|
| `feedback_id` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/feedback/{feedback_id}/screenshot`

**Who:** admin. **Answers:** 200, 422.

The screenshot attached to a piece of feedback, as it was sent (admins).

| Parameter | In | Type | Required |
|---|---|---|---|
| `feedback_id` | path | integer | yes |
| `site_id` | path | uuid | yes |

## Home

### `GET /sites/{site_id}/me/home`

**Who:** site member. **Answers:** 200, 422.

Your home's cards on this site, in order; `cards` is null until you change them (the app shows your role's).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `PUT /sites/{site_id}/me/home`

**Who:** site member. **Answers:** 200, 422.

Keep your home's cards on this site, in order (any member: it is yours alone).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** LayoutIn (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/me/home`

**Who:** site member. **Answers:** 204, 422.

Go back to your role's cards on this site.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

## Notifications

### `GET /sites/{site_id}/inbox`

**Who:** site member. **Answers:** 200, 422.

What waits for you on this site, newest first (at most 50), each marked read or not.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/inbox/read`

**Who:** site member. **Answers:** 200, 422.

Mark items of your inbox read (`keys`), or all of them (an empty list). Only items in your inbox now are marked. Marks of items no longer waiting go after 90 days. Returns the inbox.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** ReadIn (see [openapi.json](openapi.json)).

## Preferences

### `GET /sites/{site_id}/me/preferences`

**Who:** site member. **Answers:** 200, 422.

Your preferences, the same on every site; null until you keep some.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `PUT /sites/{site_id}/me/preferences`

**Who:** site member. **Answers:** 200, 422.

Keep your preferences (any member: they are yours alone, on every site).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** Preferences-Input (see [openapi.json](openapi.json)).

## Saved views

### `GET /sites/{site_id}/views`

**Who:** site member. **Answers:** 200, 422.

Your saved views and those shared with the site (of one page, or every page), by page and name, yours first.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `page` | query | `warnings` \| `signals` \| `documents` | no |

### `POST /sites/{site_id}/views`

**Who:** site member. **Answers:** 201, 422.

Save a view. Any member keeps their own; sharing it with the site needs engineer or above. A name you already use on the page is refused (409).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** ViewIn (see [openapi.json](openapi.json)).

### `PATCH /sites/{site_id}/views/{view_id}`

**Who:** site member. **Answers:** 200, 422.

Rename a view of yours, change what it keeps, or share or unshare it. A shared view (or one being shared) is the site's: changing it needs engineer or above.

| Parameter | In | Type | Required |
|---|---|---|---|
| `view_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** ViewPatch (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/views/{view_id}`

**Who:** site member. **Answers:** 204, 422.

Delete a view of yours; a site admin may also delete a shared one.

| Parameter | In | Type | Required |
|---|---|---|---|
| `view_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

## UX analytics

### `GET /org/ux-analytics`

**Who:** organisation admin. **Answers:** 200, 422.

Whether your organisation's sites record UX events (organisation admins).

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

### `PUT /org/ux-analytics`

**Who:** organisation admin. **Answers:** 200, 422.

Turn UX analytics on or off for your organisation's sites (organisation admins). Off, nothing is recorded; the events already kept stay until they are 90 days old.

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

**Body:** SettingIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/ux-analytics`

**Who:** site member. **Answers:** 200, 422.

Whether this site records UX events (its organisation turned them on): the browser sends none otherwise.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/ux-events`

**Who:** site member. **Answers:** 200, 422.

Records a batch of UX events from one browser session (any member). Nothing is stored unless the organisation turned the analytics on, nor beyond an hour's share for the site and the session. A retention policy lets events go 90 days on. Not audited: like a person's own copilot conversations, they change nothing on the site, and are about using the app.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** Events (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/ux-events/summary`

**Who:** admin. **Answers:** 200, 422.

How often each page, task, palette use, help topic and error came up on this site over the last `days` days, and in how many browser sessions (admins). Counts only.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `days` | query | integer | no |

## apps

### `GET /app-templates`

**Who:** signed in. **Answers:** 200.

The templates an app can be made from, with their settings (what the form asks).

### `GET /sites/{site_id}/apps`

**Who:** site member. **Answers:** 200, 422.

The site's apps, by number.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/apps`

**Who:** engineer. **Answers:** 201, 422.

Makes an app from a template's current version: 422 with what to fix if the settings don't fit it.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** AppIn (see [openapi.json](openapi.json)).

### `PUT /sites/{site_id}/apps/{number}`

**Who:** engineer. **Answers:** 200, 422.

Renames an app or changes its settings, for the template version it was made with.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** AppUpdate (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/apps/{number}`

**Who:** engineer. **Answers:** 204, 422.

Archives an app: it leaves the list, and its number isn't reused.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/apps/{number}/restore`

**Who:** engineer. **Answers:** 200, 422.

Brings an archived app back to the list (the Undo after archiving one).

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/apps/{number}/result`

**Who:** site member. **Answers:** 200, 422.

Runs the app on its signal's readings now: its status, in words, and the chart.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

## auth

### `GET /auth/config`

**Who:** anyone. **Answers:** 200, 422.

How the browser signs in here: the OpenID Connect issuer and client, and whether requests without a token act as the development user (anywhere but production). With `?org=<slug>`, that organisation's own identity provider (T5.05): 404 if it has none.

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

### `GET /me`

**Who:** signed in. **Answers:** 200.

Who the request is from: email, name, organisation, and whether it signed in through the identity provider (`oidc`) or is the development user (`dev`).

## copilot

### `GET /sites/{site_id}/copilot`

**Who:** site member. **Answers:** 200, 422.

Whether the copilot is set up on this API (an Anthropic API key and a model are configured), and whether this site's admins have turned it on.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/copilot/conversations`

**Who:** site member. **Answers:** 200, 422.

Your conversations on this site, the latest first.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/copilot/conversations`

**Who:** site member. **Answers:** 201, 422.

Start a conversation with the copilot on this site; it is yours alone.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** ConversationIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/copilot/conversations/{conversation_id}`

**Who:** site member. **Answers:** 200, 422.

One of your conversations, with its messages and the tools the copilot used.

| Parameter | In | Type | Required |
|---|---|---|---|
| `conversation_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `DELETE /sites/{site_id}/copilot/conversations/{conversation_id}`

**Who:** site member. **Answers:** 204, 422.

Delete one of your conversations, unless the copilot is still answering in it (409).

| Parameter | In | Type | Required |
|---|---|---|---|
| `conversation_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/copilot/conversations/{conversation_id}/messages`

**Who:** site member. **Answers:** 200, 422.

Ask a question in the conversation; the answer streams back as server-sent events.

| Parameter | In | Type | Required |
|---|---|---|---|
| `conversation_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** AskIn (see [openapi.json](openapi.json)).

### `PUT /sites/{site_id}/copilot/conversations/{conversation_id}/messages/{seq}/feedback`

**Who:** site member. **Answers:** 200, 422.

Rate one of your answers up or down, with a comment; your site's admins read it, with the question and the answer, to improve the copilot.

| Parameter | In | Type | Required |
|---|---|---|---|
| `conversation_id` | path | uuid | yes |
| `seq` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** Feedback (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/copilot/conversations/{conversation_id}/messages/{seq}/feedback`

**Who:** site member. **Answers:** 204, 422.

Withdraw your rating of an answer.

| Parameter | In | Type | Required |
|---|---|---|---|
| `conversation_id` | path | uuid | yes |
| `seq` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/copilot/feedback`

**Who:** admin. **Answers:** 200, 422.

The site's rated answers, newest first, with their question (admins).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `rating` | query | `up` \| `down` | no |
| `limit` | query | integer | no |

### `PUT /sites/{site_id}/copilot/policy`

**Who:** admin. **Answers:** 200, 422.

Turn the copilot on or off for this site (admins). On, each question and the tool results the copilot reads to answer it (the site's data, as the user who asked may see it) go to the AI provider.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** tiles_api__api_copilot__PolicyIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/copilot/usage`

**Who:** admin. **Answers:** 200, 422.

The site's copilot usage by UTC day and by user, with the limits and today's budget (admins).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `days` | query | integer | no |

## datasets

### `GET /sites/{site_id}/datasets`

**Who:** site member. **Answers:** 200, 422.

The site's datasets (batch tables), by name, with their columns and row counts.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/datasets`

**Who:** engineer. **Answers:** 201, 422.

Start a dataset with its columns; send its rows next.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** DatasetIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/datasets/{dataset_id}`

**Who:** site member. **Answers:** 200, 422.

A dataset with its columns, its first 20 rows and the columns worth splitting by.

| Parameter | In | Type | Required |
|---|---|---|---|
| `dataset_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `DELETE /sites/{site_id}/datasets/{dataset_id}`

**Who:** engineer. **Answers:** 204, 422.

Delete a dataset and its rows (engineers and admins).

| Parameter | In | Type | Required |
|---|---|---|---|
| `dataset_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/datasets/{dataset_id}/correlate`

**Who:** site member. **Answers:** 200, 422.

Which variables separate the failed batches from the good ones: Cohen's d with its 95% confidence interval and r, per segment of `split` if given, largest effect first. A pooled run that finds no large, clear effect also tries the dataset's splits (at most five) and gives, as `hints`, those that show one: an effect in opposite directions per segment cancels out pooled.

| Parameter | In | Type | Required |
|---|---|---|---|
| `dataset_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |
| `min_effect` | query | number | no |

**Body:** CorrelateIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/datasets/{dataset_id}/rows`

**Who:** engineer. **Answers:** 200, 422.

Append a batch of rows (at most 5,000), in order.

| Parameter | In | Type | Required |
|---|---|---|---|
| `dataset_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** RowsIn (see [openapi.json](openapi.json)).

## detection

### `POST /sites/{site_id}/backtest`

**Who:** engineer. **Answers:** 200, 422.

Replay a signal's history with each combination of detection settings and score the warnings against the events given: recall, precision, false warnings per day and warning time, best first.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** BacktestIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/detector-templates`

**Who:** site member. **Answers:** 200, 422.

The site's detector templates, by name.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/detector-templates`

**Who:** engineer. **Answers:** 201, 422.

Sets up a detector for a kind of machine: the signal it watches and the settings to try. Engineers and admins; audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** TemplateIn (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/detector-templates/{template_id}`

**Who:** engineer. **Answers:** 204, 422.

Removes a template; the detectors made from it stay. Engineers and admins; audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `template_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/detector-templates/{template_id}/apply`

**Who:** engineer. **Answers:** 200, 422.

Applies the template to every machine of its kind at or under `place` (the whole site without one): a detector for each, tuned by a backtest on that machine's history and unplanned downtime, kept with its report. Machines that already have it are left as they are. Engineers and admins; audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `template_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** ApplyIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/detectors`

**Who:** site member. **Answers:** 200, 422.

The site's detectors, by name, with their settings and state.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/detectors`

**Who:** engineer. **Answers:** 201, 422.

Watch a signal: warn when it leaves its rolling baseline by `k` robust spreads for `persist` readings in a row. It starts with the signal's stored history.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** DetectorIn (see [openapi.json](openapi.json)).

### `PATCH /sites/{site_id}/detectors/{detector_id}`

**Who:** engineer. **Answers:** 200, 422.

Set (or clear, with null) the asset the detector watches, to match its warnings to that asset's events (T3.10).

| Parameter | In | Type | Required |
|---|---|---|---|
| `detector_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** DetectorPatch (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/detectors/{detector_id}`

**Who:** engineer. **Answers:** 204, 422.

Stop the detector. Its warnings stay; one still open ends now, since nothing will update it.

| Parameter | In | Type | Required |
|---|---|---|---|
| `detector_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/detectors/{detector_id}/backtest`

**Who:** site member. **Answers:** 200, 422.

The backtest a detector was tuned by, with its Markdown report.

| Parameter | In | Type | Required |
|---|---|---|---|
| `detector_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/detectors/{detector_id}/run`

**Who:** engineer. **Answers:** 200, 422.

Run the detector on one batch of its new readings now (`caught_up`: nothing more waiting).

| Parameter | In | Type | Required |
|---|---|---|---|
| `detector_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

## documents

### `GET /sites/{site_id}/documents`

**Who:** site member. **Answers:** 200, 422.

The site's documents, newest first.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/documents`

**Who:** engineer. **Answers:** 201, 422.

Uploads a document: the body is the file (Content-Type `application/pdf`, `text/plain` or `text/markdown`, up to 20 MB). Its text is read page by page and indexed for search: by its words at once, by meaning shortly after, in the background. 422 says why a file can't be read (encrypted, a scan without text, not UTF-8…).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `title` | query | string | yes |
| `filename` | query | string | no |
| `language` | query | string | no |

### `GET /sites/{site_id}/documents/search`

**Who:** site member. **Answers:** 200, 422.

The passages that match best, each with its document and page to cite: those with the query's words (stemmed: "valves" finds "valve") and those that say something similar in other words ("tighten bolts" finds a torque). A query with a "quoted phrase", OR or a -word to leave out is read as a web search, by its words only.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `q` | query | string | yes |
| `limit` | query | integer | no |

### `DELETE /sites/{site_id}/documents/{number}`

**Who:** engineer. **Answers:** 204, 422.

Archives a document: it leaves the list and search; its number isn't reused.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/documents/{number}/file`

**Who:** site member. **Answers:** 200, 422.

The file as it was uploaded (a PDF opens at a page with `#page=N`).

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/documents/{number}/restore`

**Who:** engineer. **Answers:** 200, 422.

Brings an archived document back to the list and search (the Undo after archiving one).

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

## edge agents

### `POST /agent/heartbeat`

**Who:** edge agent. **Answers:** 200, 422.

Called by an edge agent every `heartbeat_seconds`, with its own token.

**Body:** HeartbeatIn (see [openapi.json](openapi.json)).

### `POST /agent/samples`

**Who:** edge agent. **Answers:** 200, 422.

Stores a batch of readings from an edge agent (at most 10,000), skipping ones already stored.

**Body:** SamplesIn (see [openapi.json](openapi.json)).

### `POST /agent/units`

**Who:** edge agent. **Answers:** 200, 422.

The units an edge agent's sources state for its tags (at most 1,000), as the sources write them. Fills in the unit of a signal that has none, and never changes one; tags the site doesn't have are listed. The units filled in are audited under the agent's name.

**Body:** UnitsIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/agents`

**Who:** site member. **Answers:** 200, 422.

The site's edge agents (not revoked ones) and whether each is online.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/agents`

**Who:** admin. **Answers:** 201, 422.

Register an agent (admins only). The answer holds its token, which is never shown again.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** AgentIn (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/agents/{agent_id}`

**Who:** admin. **Answers:** 204, 422.

Revoke an agent (admins only): its token stops working at once.

| Parameter | In | Type | Required |
|---|---|---|---|
| `agent_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

## imports

### `GET /sites/{site_id}/imports`

**Who:** site member. **Answers:** 200, 422.

The site's imports, newest first (the last 100).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/imports`

**Who:** engineer. **Answers:** 201, 422.

Starts an import (engineers and admins) of readings, or of past maintenance jobs (`kind`). They follow in batches.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** tiles_api__api_imports__ImportIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/imports/{import_id}/finish`

**Who:** engineer. **Answers:** 200, 422.

Marks the import done; its counts are final.

| Parameter | In | Type | Required |
|---|---|---|---|
| `import_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/imports/{import_id}/samples`

**Who:** engineer. **Answers:** 200, 422.

One batch of an import's readings (at most 10,000). All or nothing: one invalid reading and the batch is refused (422), naming it.

| Parameter | In | Type | Required |
|---|---|---|---|
| `import_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** SamplesIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/imports/{import_id}/units`

**Who:** engineer. **Answers:** 200, 422.

The units an import's file states for its tags (at most 1,000), sent after their readings. Fills in the unit of a signal that has none, and never changes one; tags the site doesn't have are listed.

| Parameter | In | Type | Required |
|---|---|---|---|
| `import_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** UnitsIn (see [openapi.json](openapi.json)).

## insights

### `GET /sites/{site_id}/insights`

**Who:** site member. **Answers:** 200, 422.

The site's insights, newest first; only those in one status if given.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `status` | query | `proposed` \| `accepted` \| `rejected` | no |
| `limit` | query | integer | no |
| `offset` | query | integer | no |

### `POST /sites/{site_id}/insights`

**Who:** engineer. **Answers:** 201, 422.

Save a finding: its evidence is computed from `source` now and kept as it is. It waits for another engineer to accept or reject it.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** InsightIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/insights/{number}`

**Who:** site member. **Answers:** 200, 422.

A saved insight by its number: the finding, its query, the evidence kept with it, the proposed actions and its review.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `PATCH /sites/{site_id}/insights/{number}`

**Who:** engineer. **Answers:** 200, 422.

Change the title, summary or actions while it waits for review (its author, or an admin). The query and evidence stay: a different finding is a new insight.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** InsightEdit (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/insights/{number}`

**Who:** engineer. **Answers:** 204, 422.

Delete an insight (its author, or an admin).

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/insights/{number}/reopen`

**Who:** engineer. **Answers:** 200, 422.

Back to waiting for review (its author, or an admin), e.g. to revise a rejected one.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/insights/{number}/review`

**Who:** engineer. **Answers:** 200, 422.

Accept or reject it: another engineer than its author; rejecting says why.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** tiles_api__api_insights__ReviewIn (see [openapi.json](openapi.json)).

## maintenance history

### `POST /sites/{site_id}/imports/{import_id}/maintenance-jobs`

**Who:** engineer. **Answers:** 200, 422.

One batch of past jobs (at most 1,000) of an import of kind `maintenance`. A job the site has (by its order number) takes these values; a field left out keeps its own. All or nothing.

| Parameter | In | Type | Required |
|---|---|---|---|
| `import_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** MaintenanceJobsIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/maintenance-jobs`

**Who:** site member. **Answers:** 200, 422.

The site's past maintenance jobs, the latest reported first. `q` searches order numbers, descriptions and parts; `from` (included) and `to` (not) are about when a job was reported.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `q` | query | string | no |
| `asset` | query | string | no |
| `type` | query | string | no |
| `component` | query | string | no |
| `code` | query | string | no |
| `from` | query | date-time | no |
| `to` | query | date-time | no |
| `limit` | query | integer | no |
| `offset` | query | integer | no |

### `GET /sites/{site_id}/maintenance-jobs/choices`

**Who:** site member. **Answers:** 200, 422.

What the history can be narrowed to: its assets (each with its machine, if the plant model has it), types, components and codes.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

## members

### `GET /sites/{site_id}/audit`

**Who:** admin. **Answers:** 200, 422.

Every change on this site, newest first (admins only).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `limit` | query | integer | no |
| `offset` | query | integer | no |

### `GET /sites/{site_id}/me`

**Who:** site member. **Answers:** 200, 422.

Your membership of this site (joining it on first visit), including your role.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/members`

**Who:** site member. **Answers:** 200, 422.

The site's members (everyone who has signed in to it) and their roles. Organisation admins are admins of every site, listed here or not.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `PUT /sites/{site_id}/members/{user_id}`

**Who:** admin. **Answers:** 200, 422.

Change a member's role on this site (admins only; not your own).

| Parameter | In | Type | Required |
|---|---|---|---|
| `user_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** RoleIn (see [openapi.json](openapi.json)).

## menu

### `GET /sites/{site_id}/menu-counts`

**Who:** site member. **Answers:** 200, 422.

What the menu counts for you: the site's warnings not yet resolved, and the open change requests you may approve (engineers and admins: not your own, asked of you or of anyone).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

## meta

### `GET /health`

**Who:** anyone. **Answers:** 200.

Liveness: the process is up. Does not touch dependencies.

### `GET /ready`

**Who:** anyone. **Answers:** 200, 503.

Readiness: the database and Redis are reachable. 503 if either is not.

## models

### `GET /org/models`

**Who:** organisation admin. **Answers:** 200, 422.

Your organisation's own models, over HTTP and from GitHub, archived ones too, by key then version (never their tokens or code).

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

### `POST /org/models`

**Who:** organisation admin. **Answers:** 201, 422.

Register a model version computed by your endpoint: its spec (inputs, outputs, bounded parameters) and the https address Tiles posts each evaluation to. The host must be one the deployment allows (`TILES_MODEL_HOSTS`). A design model takes no inputs; a virtual sensor at least one. 409 if the version exists already: a version never changes, so give a new one.

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

**Body:** HttpModelIn (see [openapi.json](openapi.json)).

### `POST /org/models/github`

**Who:** organisation admin. **Answers:** 201, 422.

Register a model version from a GitHub repository at a full commit SHA: the directory (`path`) holds `tiles-model.json` (the spec, and the `entry` file, `model.py` unless named) and the Python files, whose `run(inputs, params)` the sandbox calls (the standard library only). The code is fetched once and kept, with its SHA-256; a private repository's token is used for that and not kept. Needs the deployment's sandbox (`TILES_SANDBOX_URL`).

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

**Body:** GithubModelIn (see [openapi.json](openapi.json)).

### `PATCH /org/models/{key}/{version}`

**Who:** organisation admin. **Answers:** 200, 422.

Archive a model version (or bring it back); for one over HTTP, also move its endpoint or set or clear its token. Its spec, and a GitHub model's code, never change.

| Parameter | In | Type | Required |
|---|---|---|---|
| `key` | path | string | yes |
| `version` | path | string | yes |
| `org` | query | string | no |

**Body:** ModelChange (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/model-bindings`

**Who:** site member. **Answers:** 200, 422.

The site's model bindings, with how their last run went.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/model-bindings`

**Who:** engineer. **Answers:** 201, 422.

Bind a model version to the site's signals. Its outputs become new signals, <name>.<output>, from source model:<key>@<version>; the runner fills them from then on, starting with the history already stored.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** BindingIn (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/model-bindings/{binding_id}`

**Who:** engineer. **Answers:** 204, 422.

Stop running the binding. What it computed stays; its derived signals keep their readings.

| Parameter | In | Type | Required |
|---|---|---|---|
| `binding_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/model-bindings/{binding_id}/run`

**Who:** engineer. **Answers:** 200, 422.

Run the binding on its new data now (one batch of readings: `caught_up` says whether more is left, for the next call or the scheduled runs).

| Parameter | In | Type | Required |
|---|---|---|---|
| `binding_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/models`

**Who:** site member. **Answers:** 200, 422.

Every model version the site can use, by key then version: the built-in ones, then its organisation's own served over HTTP.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/models/{key}`

**Who:** site member. **Answers:** 200, 422.

A model's versions, newest first.

| Parameter | In | Type | Required |
|---|---|---|---|
| `key` | path | string | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/models/{key}/evaluate`

**Who:** site member. **Answers:** 200, 422.

Run a model on the input series given (all one length) and its parameters (defaults if left out). Nothing is stored: this is for trying a model; the runner (T3.03) writes derived signals. A model served over HTTP whose endpoint fails gives 502.

| Parameter | In | Type | Required |
|---|---|---|---|
| `key` | path | string | yes |
| `site_id` | path | uuid | yes |

**Body:** EvaluateIn (see [openapi.json](openapi.json)).

## notifications

### `GET /sites/{site_id}/notifications`

**Who:** admin. **Answers:** 200, 422.

What was sent, what waits (to be retried, with why, if it failed), and what was given up, newest first (admins).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `state` | query | `all` \| `pending` \| `sent` \| `failed` | no |
| `limit` | query | integer | no |

### `GET /sites/{site_id}/notifications/preferences`

**Who:** site member. **Answers:** 200, 422.

Which warnings reach you by email. Until you choose: those assigned to you, not every new one. Like any change to a site, choosing needs engineer or above, and so does receiving them.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `PUT /sites/{site_id}/notifications/preferences`

**Who:** engineer. **Answers:** 200, 422.

Choose which warnings you are told about on this site: those raised, those assigned to you, or both.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** PreferencesIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/notifications/teams`

**Who:** admin. **Answers:** 200, 422.

The site's Teams channel, which hears of every new warning (admins).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `PUT /sites/{site_id}/notifications/teams`

**Who:** admin. **Answers:** 200, 422.

Point the site at a Teams channel's webhook (Workflows, or an incoming webhook), or remove it. The URL is a credential: it is stored sealed (T5.06) and never shown again.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** TeamsIn (see [openapi.json](openapi.json)).

## ontology

### `GET /sites/{site_id}/coverage`

**Who:** site member. **Answers:** 200, 422.

Each machine at or under `place` (a node of the committed ontology: a site, workcenter, line, cell or machine; without it, every machine of the site): its signals, detectors, models and event streams, and what is missing. Event streams are matched by the machine's `asset` property, or its label without one.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `place` | query | string | no |

### `GET /sites/{site_id}/ontology/commits`

**Who:** site member. **Answers:** 200, 422.

Commit history, newest first.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `limit` | query | integer | no |
| `offset` | query | integer | no |

### `POST /sites/{site_id}/ontology/commits`

**Who:** engineer. **Answers:** 201, 422.

Commit your staged changes.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** CommitIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/ontology/commits/{commit_id}/revert`

**Who:** engineer. **Answers:** 201, 422.

Undo a commit by committing its inverse operations.

| Parameter | In | Type | Required |
|---|---|---|---|
| `commit_id` | path | string | yes |
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/ontology/export`

**Who:** site member. **Answers:** 200, 422.

The committed ontology as a file: JSON (nodes, edges and where it came from) or CSV (one table).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `format` | query | `json` \| `csv` | no |

### `GET /sites/{site_id}/ontology/graph`

**Who:** site member. **Answers:** 200, 422.

The committed graph (`head`), or head plus your staged changes (`working`).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `view` | query | `head` \| `working` | no |

### `GET /sites/{site_id}/ontology/health`

**Who:** site member. **Answers:** 200, 422.

Health check: dangling or duplicate relationships, orphans and missing required properties. Scores the committed graph by default; `view=working` includes your staged changes.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `view` | query | `head` \| `working` | no |

### `POST /sites/{site_id}/ontology/import`

**Who:** engineer. **Answers:** 200, 422.

Plan the changes that bring the committed ontology to the file's, and stage them (unless `dry_run`). `merge` adds and sets; `replace` also removes what the file doesn't have. You then commit them, or send them for review, like any staged change. Needs no staged changes of your own. Pass the preview's `commit` as `expect_commit` to stage only what the preview showed.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** tiles_api__api_ontology_io__ImportIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/ontology/staged`

**Who:** site member. **Answers:** 200, 422.

Your staged changes to the ontology, not yet committed (each person stages their own).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/ontology/staged`

**Who:** engineer. **Answers:** 201, 422.

Stage one change. It is checked against your working graph; returns all your staged ops.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** any (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/ontology/staged`

**Who:** site member. **Answers:** 204, 422.

Throw away your staged changes. Open to every member, so a user demoted to viewer can drop old work.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/ontology/staged/batch`

**Who:** engineer. **Answers:** 201, 422.

Stage several changes, all or none (e.g. a node and its relationship). Returns all your staged ops.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** list of any (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/ontology/staged/undo`

**Who:** site member. **Answers:** 200, 422.

Undo: drop your last `count` staged changes (U5.05). Refused (409) when you have staged or discarded elsewhere since you saw `of` of them. Open to every member, like discarding. Returns the ops still staged.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** UnstageIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/timeline`

**Who:** site member. **Answers:** 200, 422.

A machine's warnings, events, planned stops, changes and readings from `from` to `to` (the seven days to now without them; at most 31 days).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `machine` | query | string | yes |
| `from` | query | date-time | no |
| `to` | query | date-time | no |

## organisation sign-in

### `GET /org`

**Who:** signed in. **Answers:** 200, 422.

Your organisation, and whether you are its admin (an organisation admin, or someone whose sign-in grants admin). The development identity names one with `?org=`, or gets the only one.

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

### `GET /org/identity-provider`

**Who:** organisation admin. **Answers:** 200, 422.

Your organisation's identity provider, or null when it signs in through this deployment's.

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

### `PUT /org/identity-provider`

**Who:** organisation admin. **Answers:** 200, 422.

Sets your organisation's identity provider. A new issuer is pending until you sign in through it as yourself (the same email): that shows your organisation controls it, so no organisation can take another's. Then its tokens sign in to your organisation only. Turning `enforced` on needs it confirmed and you signed in through it (409 otherwise), so a provider that doesn't work can't lock everyone out; then no other sign-in reaches your organisation.

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

**Body:** ProviderIn (see [openapi.json](openapi.json)).

### `DELETE /org/identity-provider`

**Who:** organisation admin. **Answers:** 204, 422.

Removes your organisation's identity provider: its tokens stop working at once (each request checks), and people sign in through this deployment's issuer again.

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

### `GET /org/scim-tokens`

**Who:** organisation admin. **Answers:** 200, 422.

Your organisation's SCIM tokens, newest first (never the tokens themselves).

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

### `POST /org/scim-tokens`

**Who:** organisation admin. **Answers:** 201, 422.

A token for your identity provider's SCIM client (`/scim/v2`), which then creates, updates and deactivates your organisation's users. It is shown once; only its hash is kept.

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

**Body:** ScimTokenIn (see [openapi.json](openapi.json)).

### `DELETE /org/scim-tokens/{token_id}`

**Who:** organisation admin. **Answers:** 204, 422.

Revokes a SCIM token: it stops working at once.

| Parameter | In | Type | Required |
|---|---|---|---|
| `token_id` | path | uuid | yes |
| `org` | query | string | no |

## provisioning

### `GET /scim/v2/ResourceTypes`

**Who:** anyone. **Answers:** 200.

The resources: users only.

### `GET /scim/v2/ServiceProviderConfig`

**Who:** anyone. **Answers:** 200.

What this SCIM service supports (public, as RFC 7644 allows).

### `GET /scim/v2/Users`

**Who:** SCIM token. **Answers:** 200, 422.

The organisation's users, with `filter=userName eq "…"` (or `externalId`, `emails.value`), `startIndex` (from 1) and `count` (up to 200).

| Parameter | In | Type | Required |
|---|---|---|---|
| `filter` | query | string | no |
| `startIndex` | query | integer | no |
| `count` | query | integer | no |

### `POST /scim/v2/Users`

**Who:** SCIM token. **Answers:** 201, 422.

Creates a user (they sign in later, and are linked by email). A user deleted before comes back with their history; 409 if the email or externalId is an existing user's.

### `GET /scim/v2/Users/{user_id}`

**Who:** SCIM token. **Answers:** 200, 422.

One user.

| Parameter | In | Type | Required |
|---|---|---|---|
| `user_id` | path | string | yes |

### `PUT /scim/v2/Users/{user_id}`

**Who:** SCIM token. **Answers:** 200, 422.

Replaces a user's attributes (those Tiles keeps).

| Parameter | In | Type | Required |
|---|---|---|---|
| `user_id` | path | string | yes |

### `PATCH /scim/v2/Users/{user_id}`

**Who:** SCIM token. **Answers:** 200, 422.

Changes a user with `Operations` (`add`, `replace`; `remove` of `externalId`), by path or by a value object without one, as Entra ID sends them.

| Parameter | In | Type | Required |
|---|---|---|---|
| `user_id` | path | string | yes |

### `DELETE /scim/v2/Users/{user_id}`

**Who:** SCIM token. **Answers:** 204, 422.

Deletes a user: they can't sign in, their site memberships end, and SCIM no longer finds them. What they did stays in the history, under their name.

| Parameter | In | Type | Required |
|---|---|---|---|
| `user_id` | path | string | yes |

## recommendations

### `GET /sites/{site_id}/recommendation-limits`

**Who:** site member. **Answers:** 200, 422.

The limits engineers set per model parameter: no recommendation goes outside them.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `model` | query | string | no |

### `PUT /sites/{site_id}/recommendation-limits/{model}/{param}`

**Who:** engineer. **Answers:** 200, 422.

Sets a parameter's limit for recommendations (engineers): within the model's own bounds, its min at most its max. Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `model` | path | string | yes |
| `param` | path | string | yes |
| `site_id` | path | uuid | yes |

**Body:** LimitIn (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/recommendation-limits/{model}/{param}`

**Who:** engineer. **Answers:** 204, 422.

Removes a parameter's limit (engineers): it can't be recommended until it has one again. Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `model` | path | string | yes |
| `param` | path | string | yes |
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/recommendations`

**Who:** site member. **Answers:** 200, 422.

The site's recommendations, newest first: those still open (proposed or approved, not yet applied) by default, all, or those with one status; of one machine with `asset`.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `show` | query | `open` \| `all` \| `proposed` \| `approved` \| `rejected` \| `applied` | no |
| `asset` | query | string | no |

### `POST /sites/{site_id}/recommendations`

**Who:** engineer. **Answers:** 201, 422.

Sweeps the model's settable parameters within their limits over the line's state (given, or read from signals over the hour before `at`) and proposes the setting that lowers `objective` the most (engineers). Refused when a settable parameter has no limit or when nothing inside the limits beats the current setting. Someone else approves it. Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** RecommendIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/recommendations/{number}`

**Who:** site member. **Answers:** 200, 422.

One recommendation, with the state it was swept on, its limits and what the model expected.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/recommendations/{number}/applied`

**Who:** engineer. **Answers:** 200, 422.

Records that the line applied an approved recommendation, by hand (engineers). Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** AppliedIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/recommendations/{number}/approve`

**Who:** engineer. **Answers:** 200, 422.

Approves a proposed recommendation for the line to apply (engineers; not its proposer). Refused when a value now lies outside its parameter's limit, as the limits are now. Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** tiles_api__api_recommendations__DecisionIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/recommendations/{number}/outcome`

**Who:** site member. **Answers:** 200, 422.

What followed an applied recommendation against what the model expected: its outcome signal's mean, and the machine's scrap events and unplanned stops a day, over the days before it was applied and the days after (up to now: `collecting` until they have all passed).

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `PUT /sites/{site_id}/recommendations/{number}/outcome`

**Who:** engineer. **Answers:** 200, 422.

Sets the signal that measures a recommendation's outcome, and the days to judge it over (engineers), at any step. Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** OutcomeIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/recommendations/{number}/reject`

**Who:** engineer. **Answers:** 200, 422.

Rejects a proposed recommendation (engineers, its proposer too: withdrawing it). Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** tiles_api__api_recommendations__DecisionIn (see [openapi.json](openapi.json)).

## reviews

### `GET /sites/{site_id}/ontology/review-policy`

**Who:** site member. **Answers:** 200, 422.

Whether every ontology change on this site needs a review.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `PUT /sites/{site_id}/ontology/review-policy`

**Who:** admin. **Answers:** 200, 422.

Require (or stop requiring) a review for every ontology change on this site (admins).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** tiles_api__api_reviews__PolicyIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/ontology/reviews`

**Who:** site member. **Answers:** 200, 422.

Change requests, newest first: open ones (default), closed ones (approved, rejected, withdrawn) or all.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `state` | query | `open` \| `closed` \| `all` | no |
| `limit` | query | integer | no |
| `offset` | query | integer | no |

### `POST /sites/{site_id}/ontology/reviews`

**Who:** engineer. **Answers:** 201, 422.

Send your staged changes (or the revert of a commit) for review. Your staged changes move into the request.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** tiles_api__api_reviews__ReviewIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/ontology/reviews/{number}`

**Who:** site member. **Answers:** 200, 422.

A change request with its ops, its comments and, while open, whether it still applies.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/ontology/reviews/{number}/approve`

**Who:** engineer. **Answers:** 200, 422.

Approve a change request: its ops are committed, with its author as author and you as reviewer. Not its author; its named reviewer if it has one, any engineer otherwise, or an admin.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** tiles_api__api_reviews__DecisionIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/ontology/reviews/{number}/comments`

**Who:** engineer. **Answers:** 200, 422.

Comment on a change request.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** tiles_api__api_reviews__CommentIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/ontology/reviews/{number}/reject`

**Who:** engineer. **Answers:** 200, 422.

Reject a change request, saying why. Nothing is committed; its author can rework it. Not its author; its named reviewer if it has one, any engineer otherwise, or an admin.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** tiles_api__api_reviews__DecisionIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/ontology/reviews/{number}/rework`

**Who:** engineer. **Answers:** 200, 422.

Take your change request back into your staged changes, to change and send again. An open request is withdrawn; a rejected or withdrawn one stays as it is. A revert is not staged (sent again it would no longer be a revert): an open one is only withdrawn, and a closed one is requested again from the history.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

## runs

### `GET /sites/{site_id}/design-projects`

**Who:** site member. **Answers:** 200, 422.

The site's design projects, the one with the latest run first (T4.14).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/design-projects`

**Who:** engineer. **Answers:** 201, 422.

Start a design project on this site; its name must be new on the site.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** ProjectIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/runs`

**Who:** site member. **Answers:** 200, 422.

The site's runs, the latest first; of one model (a registry key or the browser's id) and one project if named.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `model` | query | string | no |
| `project` | query | uuid | no |
| `limit` | query | integer | no |
| `offset` | query | integer | no |

### `POST /sites/{site_id}/runs`

**Who:** engineer. **Answers:** 201, 422.

Run a registered design model with these parameters and keep the result, computed here, as the site's next numbered run, in a project and after a parent run if given.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** RunIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/runs/compare`

**Who:** site member. **Answers:** 200, 422.

What changed from run `a` to run `b` (of one model, in any versions).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `a` | query | integer | yes |
| `b` | query | integer | yes |

### `GET /sites/{site_id}/runs/{number}`

**Who:** site member. **Answers:** 200, 422.

A run by its number, with its inputs, results and lineage (the runs it was changed from).

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/runs/{number}/audit`

**Who:** site member. **Answers:** 200, 422.

Run `number`'s audit record, as JSON to keep (T4.13).

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/runs/{number}/audit.pdf`

**Who:** site member. **Answers:** 200, 422.

Run `number`'s audit record as a PDF report (T4.13).

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/runs/{number}/restore`

**Who:** engineer. **Answers:** 201, 422.

Run `number`'s version and parameters again, as a new run after its model's latest run in its project.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** RestoreIn (see [openapi.json](openapi.json)).

## search

### `GET /sites/{site_id}/search`

**Who:** site member. **Answers:** 200, 422.

Finds a site's signals (by tag, description, asset), ontology nodes (label, id, type), warnings (signal, detector, asset), insights (title, summary), documents (title and words) and apps (name), ranked and grouped by kind: the best group first, at most `limit` of each, with `more` when there are others.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `q` | query | string | yes |
| `limit` | query | integer | no |
| `kind` | query | list of `signal` \| `node` \| `warning` \| `insight` \| `document` \| `app` | no |

## signals

### `GET /sites/{site_id}/remaining-life`

**Who:** site member. **Answers:** 200, 422.

The time until each component at or under `place` (the whole site without one) reaches its wear limit, with its interval, soonest first.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `place` | query | string | no |

### `GET /sites/{site_id}/signals`

**Who:** site member. **Answers:** 200, 422.

The site's signals in tag order. `q` searches tags, descriptions and linked node labels; `source` keeps those from edge agents, imports or entered by hand; `linked` those (not) mapped to an ontology node; `quality` those whose latest check gave that badge (or that are unchecked).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `q` | query | string | no |
| `source` | query | `` \| `edge` \| `import` \| `manual` | no |
| `linked` | query | `` \| `yes` \| `no` | no |
| `quality` | query | `` \| `good` \| `warn` \| `bad` \| `unknown` \| `unchecked` | no |
| `limit` | query | integer | no |
| `offset` | query | integer | no |

### `POST /sites/{site_id}/signals/quality`

**Who:** engineer. **Answers:** 200, 422.

Checks the quality of the site's signals (all, or those listed) over the `hours` up to each one's latest reading, and stores each report as the signal's latest (engineers and admins). Audited. A site of more than MAX_CHECK signals is checked whole with `tiles-check-quality`, not in a request.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** QualityCheckIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/signals/suggestions`

**Who:** site member. **Answers:** 200, 422.

For each tag of readings no ontology node is linked to: the node to link, or the Signal node to create (with the ops to stage), with a score and the reasons. Event streams (their kind set, or a tag that reads as one, such as `mes.dc01.downtime`) and a model's derived signals have no Signal node to map, as the onboarding's mapping step counts them (`to_map`).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `limit` | query | integer | no |

### `GET /sites/{site_id}/signals/{signal_id}`

**Who:** site member. **Answers:** 200, 422.

One of the site's signals, with its settings, latest reading and data quality.

| Parameter | In | Type | Required |
|---|---|---|---|
| `signal_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `PATCH /sites/{site_id}/signals/{signal_id}`

**Who:** engineer. **Answers:** 200, 422.

Sets a signal's unit, sample rate, description or ontology link (engineers and admins). A link must name a Signal node of the committed ontology that no other tag is linked to.

| Parameter | In | Type | Required |
|---|---|---|---|
| `signal_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** SignalPatch (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/signals/{signal_id}/sensor`

**Who:** engineer. **Answers:** 200, 422.

Marks a signal as a sensor (engineers and admins, #545): a tag whose name reads as an event stream (`dc01.emergency.stop`) that is a reading. From then on the suggestions offer it a Signal node and the onboarding counts it as a tag to map; it is never treated as an event stream by its name again. Audited as a change to the signal; marking it again changes nothing.

| Parameter | In | Type | Required |
|---|---|---|---|
| `signal_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `GET /sites/{site_id}/signals/{signal_id}/series`

**Who:** site member. **Answers:** 200, 422.

A signal's readings from `from` (included) to `to` (excluded): as they are when there are at most `points`, otherwise in at most `points` buckets with their average, minimum and maximum.

| Parameter | In | Type | Required |
|---|---|---|---|
| `signal_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |
| `from` | query | date-time | yes |
| `to` | query | date-time | yes |
| `points` | query | integer | no |

### `POST /sites/{site_id}/signals/{signal_id}/wear-check`

**Who:** site member. **Answers:** 200, 422.

Has the signal's level moved from its baseline (a wearing tool's), how fast, and when does it reach `limit`? The recent window is the last `recent_hours` before `end` and the baseline the `baseline_hours` before it, counted without the signal's idle stretches (wear.working_slots: a run without readings much longer than its usual spacing), looking back at most three times the two together.

| Parameter | In | Type | Required |
|---|---|---|---|
| `signal_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** WearIn (see [openapi.json](openapi.json)).

## sites

### `GET /sites`

**Who:** signed in. **Answers:** 200.

Sites in your organisation (every site for the dev identity).

### `POST /sites`

**Who:** organisation admin. **Answers:** 201, 422.

Creates a site in your organisation, with you as its admin. Its slug must be new in the organisation (409 otherwise).

| Parameter | In | Type | Required |
|---|---|---|---|
| `org` | query | string | no |

**Body:** NewSite (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/onboarding`

**Who:** site member. **Answers:** 200, 422.

How far the site is set up, step by step: created, its plant outlined in the ontology, an edge agent that has called in, tags mapped to Signal nodes, and a machine with mapped signals (the first dashboard to open).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

## sweeps

### `GET /sites/{site_id}/sweeps`

**Who:** site member. **Answers:** 200, 422.

The site's latest sweeps, without their results.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `limit` | query | integer | no |

### `POST /sites/{site_id}/sweeps`

**Who:** engineer. **Answers:** 202, 422.

Start a sweep (202: it runs in the background), or answer from an identical one's result (200).

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** SweepIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/sweeps/{sweep_id}`

**Who:** site member. **Answers:** 200, 422.

A sweep's progress (`done` of `total` points), and its result once done.

| Parameter | In | Type | Required |
|---|---|---|---|
| `sweep_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/sweeps/{sweep_id}/cancel`

**Who:** engineer. **Answers:** 200, 422.

Stop a sweep: one still queued at once, a running one after the chunk it is on.

| Parameter | In | Type | Required |
|---|---|---|---|
| `sweep_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

## warnings

### `GET /sites/{site_id}/performance`

**Who:** site member. **Answers:** 200, 422.

The last `days`: each detector's warnings scored against its asset's events (an event caught when a warning started within `horizon_hours` before it), with what people resolved them as. `codes` (repeatable) counts only those events, e.g. the downtime codes the detectors target.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `days` | query | number | no |
| `horizon_hours` | query | number | no |
| `codes` | query | list of string | no |

### `PUT /sites/{site_id}/planned-codes`

**Who:** engineer. **Answers:** 200, 422.

Sets the MES's planned-downtime codes: a downtime event with one of them is planned, and Warning performance and the ROI report leave it out. Engineers and admins; audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** CodesIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/planned-stops`

**Who:** site member. **Answers:** 200, 422.

The site's planned stops that overlap `since`…`until` (all of them without), latest first, at most 500 (`more` says there are others), and its planned-downtime codes.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `since` | query | date-time | no |
| `until` | query | date-time | no |

### `POST /sites/{site_id}/planned-stops`

**Who:** engineer. **Answers:** 201, 422.

Enters a planned stop for an asset (or, without one, for the whole site). Engineers and admins; audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** StopIn (see [openapi.json](openapi.json)).

### `DELETE /sites/{site_id}/planned-stops/{stop_id}`

**Who:** engineer. **Answers:** 204, 422.

Removes a planned stop. Engineers and admins; audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `stop_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/roi`

**Who:** site member. **Answers:** 200, 422.

The pilot period against the baseline: unplanned stops and scrap per day (or per 1,000 parts), what was avoided in hours and cost (from the plant's mean stop length and costs), and the warnings' recall, precision, false warnings per day and warning time in each period. Reads only; the same data gives the same `digest`.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** RoiIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/warnings`

**Who:** site member. **Answers:** 200, 422.

The site's warnings, newest first. `state`: the signal still out (open) or back (ended). `status`: raised (nobody has looked yet), acknowledged, resolved, or unresolved (either of the first two). `assignee`: me, none (unassigned), or a user's id.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `state` | query | `open` \| `ended` \| `all` | no |
| `status` | query | `raised` \| `acknowledged` \| `resolved` \| `unresolved` \| `all` | no |
| `assignee` | query | string | no |
| `outcome` | query | `true_alarm` \| `false_alarm` \| `unknown` | no |
| `signal_id` | query | uuid | no |
| `limit` | query | integer | no |
| `offset` | query | integer | no |

### `GET /sites/{site_id}/warnings/{warning_id}`

**Who:** site member. **Answers:** 200, 422.

One warning, with its detector's settings and its activity.

| Parameter | In | Type | Required |
|---|---|---|---|
| `warning_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/warnings/{warning_id}/acknowledge`

**Who:** engineer. **Answers:** 200, 422.

Say someone is looking at it.

| Parameter | In | Type | Required |
|---|---|---|---|
| `warning_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** NoteIn (see [openapi.json](openapi.json)).

### `PUT /sites/{site_id}/warnings/{warning_id}/assignee`

**Who:** engineer. **Answers:** 200, 422.

Assign it to an engineer or admin of the site (acknowledging it, if nobody had), or unassign it (`user_id` null). Assigning it to whom it is already assigned only keeps the note, as a comment.

| Parameter | In | Type | Required |
|---|---|---|---|
| `warning_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** AssignIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/warnings/{warning_id}/comments`

**Who:** engineer. **Answers:** 201, 422.

Add a note to its activity, whatever its status (without waiting on its other steps).

| Parameter | In | Type | Required |
|---|---|---|---|
| `warning_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** tiles_api__api_warnings__CommentIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/warnings/{warning_id}/reopen`

**Who:** engineer. **Answers:** 200, 422.

Undo a resolution (it stays acknowledged, and assigned).

| Parameter | In | Type | Required |
|---|---|---|---|
| `warning_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** NoteIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/warnings/{warning_id}/resolve`

**Who:** engineer. **Answers:** 200, 422.

Close it with its outcome: a true alarm, a false alarm, or unknown (acknowledging it, if nobody had). Its signal may still be out.

| Parameter | In | Type | Required |
|---|---|---|---|
| `warning_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |

**Body:** ResolveIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/warnings/{warning_id}/similar`

**Who:** site member. **Answers:** 200, 422.

The earlier warnings most like this one (same signal, detector or asset; how far past its threshold and how long), with how each was resolved and the first event of its asset in the 24 hours after it; and the batch tables that name its asset or tag, for the correlation finder.

| Parameter | In | Type | Required |
|---|---|---|---|
| `warning_id` | path | uuid | yes |
| `site_id` | path | uuid | yes |
| `limit` | query | integer | no |

## work orders

### `GET /sites/{site_id}/work-orders`

**Who:** site member. **Answers:** 200, 422.

The site's work orders, newest first: those still open (draft, approved or exported) by default, all of them, or those with one status.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |
| `show` | query | `open` \| `all` \| `draft` \| `approved` \| `exported` \| `done` \| `cancelled` | no |

### `POST /sites/{site_id}/work-orders`

**Who:** engineer. **Answers:** 201, 422.

Drafts a work order from a warning, a component's remaining life or by hand (engineers and admins); someone else approves it. Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** WorkOrderIn (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/work-orders/export`

**Who:** engineer. **Answers:** 200, 422.

Every approved work order as one CSV file for the CMMS, each then marked exported with the file's name (engineers and admins); or, with `again`, an earlier export's file once more (its work orders as they were sent, whatever they are now, but cancelled ones). Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** WorkOrderExportIn (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/work-orders/policy`

**Who:** site member. **Answers:** 200, 422.

Whether Tiles drafts work orders for components nearing their wear limit, and how early.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

### `PUT /sites/{site_id}/work-orders/policy`

**Who:** admin. **Answers:** 200, 422.

Sets how many days before a component's predicted wear limit Tiles drafts a work order for it, or turns that off (admins). Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `site_id` | path | uuid | yes |

**Body:** WorkOrderPolicy (see [openapi.json](openapi.json)).

### `GET /sites/{site_id}/work-orders/{number}`

**Who:** site member. **Answers:** 200, 422.

One work order.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

### `POST /sites/{site_id}/work-orders/{number}/approve`

**Who:** engineer. **Answers:** 200, 422.

Approves a draft for export (engineers and admins; not its drafter). Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** WorkOrderNote (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/work-orders/{number}/cancel`

**Who:** engineer. **Answers:** 200, 422.

Cancels an open work order (engineers and admins), with why. Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** WorkOrderNote (see [openapi.json](openapi.json)).

### `POST /sites/{site_id}/work-orders/{number}/outcome`

**Who:** engineer. **Answers:** 200, 422.

Closes an approved or exported work order with its outcome: done, or not needed once looked at (engineers and admins). Audited.

| Parameter | In | Type | Required |
|---|---|---|---|
| `number` | path | integer | yes |
| `site_id` | path | uuid | yes |

**Body:** WorkOrderOutcome (see [openapi.json](openapi.json)).
