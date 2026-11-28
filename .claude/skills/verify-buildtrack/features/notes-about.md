# Notes: the About

A job, person or company has an About: a few lines on where things stand, in Markdown, saying who updated it last and when. A person can write one, edit it in place and see its earlier versions in History. When someone else saved a newer About while they were editing, the save is refused with the reason, their text stays in the editor and the newer About is shown beside it.

## Sub-features

- `about-show` shows the About as the first card on a job's Overview, at the top of the job's Log tab, and before the Log on a person's or company's page, with `Updated by <name>, <date> at <time>`.
- `about-edit` edits it in place (`Edit`, a text box counting characters out of 1,200 and lines against a guide of about 8, `Save`; over 1,200 the reason shows and `Save` is disabled); saving makes a new version written by the signed-in person.
- `about-first` writes a first About where there is none (`Write an About`).
- `about-history` lists its versions in `History`.
- `about-stale` refuses a save over a newer version and keeps both texts on screen.
- `about-off` hides every About when Notes is switched off, and keeps them.

## How to get to it (user POV)

- Open a job (Jobs, then a job's name): the `About` card is first after Money on Overview, and first on the `Log` tab.
- Open a person (People) or company (Accounts): the `About` section is just before the `Log` section.

## Driving it with bt

Preconditions:

- Baseline run. The sample jobs `2243 Lincoln - Remodel` (`j12`, written by "Dana Cole's agent") and `538 Market - Bathroom` (`j8`, by Dana Cole) have an About; `bt db abouts` lists 2. People and companies have none.

- **See it.** `bt goto "/jobs?job=j12"`. `bt snapshot --in "region:About"` shows the summary and `Updated by Dana Cole's agent, Nov 25, 2026 at 6:00 PM`, with `Edit` and `History`. On the `Log` tab (`bt click --in "navigation:Job sections" --role button --name Log --exact`) the same card is above the entry box.
- **Edit it.** `bt click --in "region:About" --role button --name Edit --exact`, `bt fill --in "form:Edit About" --label About --value "Verify: ..."`, `bt click --in "form:Edit About" --role button --name Save --exact`. The card shows the new text and `Updated by Dana Cole`; `bt db abouts --where id=jobs:j12` has `version` 2. `bt reload`: still there.
- **History.** `bt click --in "region:About" --role button --name History --exact`, `bt wait --text "Updated the About"`. The `History` dialog lists `Updated the About for 2243 Lincoln - Remodel`; expanding it shows `Body` before and after.
- **A first About.** `bt goto "/people?id=p1"`, `bt click --in "region:About" --role button --name "Write an About"`, fill `About`, `Save`. `bt db abouts` lists 3, the new one `people:p1` at version 1.
- **Notes off.** In `bt goto "/settings?section=plugins"`, `bt click --role switch --name "Notes on"`. `bt count --role region --name About` prints `0` on the job's Overview and on `/people?id=p1`; `bt db abouts` is unchanged. Click it again to turn Notes back on.
- **Proof.** `bt snapshot --in "region:About" --path notes-about/<step>.aria.txt`, `bt screenshot --path notes-about/<step>.png`, and `bt errors`.

## Gotchas

- `Edit` and `History` also match buttons on Log entries: narrow with `--in "region:About"` and `--exact`.
- One browser can't show a stale save: core refuses it only when another session saved first. The refusal path is covered by `npm run test:agent`, not by a `bt` recipe.
- History keeps a change once the data has been still for a moment (400 ms here); two saves within that time are one change.
