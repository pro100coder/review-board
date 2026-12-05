# Privacy & abuse

This page covers the public board server at `review-board.pro100coder.dev`, which the plugin uses unless you set `REVIEW_BOARD_URL`. It is a free service run by this project's author on Cloudflare, with no warranty and no uptime promise. A board on any other address is run by whoever deployed it, and they decide what happens there.

## What the server stores

| What | Why | How long |
|---|---|---|
| Board data: title, sections, the text of each card (element, problem, proposal, text before/after), relative prototype paths | to render the board | 90 days after the board's last build |
| Screenshots, re-encoded to WebP | to show before/after | same |
| Live prototypes (one HTML file per card, only from signed-in users) | to let you click through a proposal | same |
| Votes, comments, marks and the Done flag | to give them back to the agent | same |
| A hash of the board's key | to let only the board's agent update it and read the votes | same |
| The times of recent board creations, per address (the server knows the address only as an internal object id) | the hourly limit per address | until the next board from that address, which drops entries older than an hour |
| A ban flag for an address, if an admin set one | abuse | until lifted |
| If you sign in with GitHub: your GitHub account id and login, hashes of your sessions and of your CLI token, which boards are yours | to keep your boards private to you and to trace abuse of live prototypes | until the admin removes them; a session lasts 30 days |

Without sign-in the server sets no cookies. Signing in with GitHub sets one session cookie (`rb_session`, HttpOnly) and, during the sign-in, a short-lived `rb_state` cookie; the server asks GitHub for no access beyond your public profile and drops GitHub's token right away. There are no analytics. The board page itself keeps two things in your browser's local storage, never sent anywhere: your theme choice and the list of boards you opened in that browser (title, link, progress, deletion date), shown under Past reviews. Forget removes a board from that list; clearing the site's data removes all of it. Cloudflare processes requests (including your IP address) and keeps Worker logs for a few days. See [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/).

A live prototype runs in your browser inside the board, in a sandbox: it has no access to the board, your cookies or the network, and it cannot be opened as a page of its own.

Nothing about your machine is uploaded: the plugin sends the board data with paths relative to the review folder, and the images.

## Who can see a board

A board made while you are signed in (with the token from `/auth/`) is **private**: only your GitHub account opens it, votes and comments, and anyone else sees a page asking them to sign in. You can open it to anyone with the link with the switch at the top of the board, and close it again. The agent still reads the votes with the board's key.

Any other board can be opened by anyone who has its link, to vote and comment. The link holds a random UUID (122 random bits), and nothing lists boards, so a board cannot be found by guessing. Treat the link like a link to a private document: send it only to the people who should decide.

Pages are served with `noindex` and `no-referrer`, so search engines do not index them and the link does not leak to sites you open from the board.

**Do not put secrets or confidential client material on the public server.** That includes passwords and tokens visible on a screenshot, personal data, and anything under an NDA. For that, [run your own server](SELF-HOSTING.md). It takes a few minutes on a free Cloudflare account.

## Deleting a board

A board is deleted with its images and votes 90 days after its last build. To delete it now, use the `id` and `key` from `board.json` in the review folder:

```sh
curl -X DELETE -H "Authorization: Bearer <key>" https://review-board.pro100coder.dev/api/boards/<id>
```

Then delete the review folder if you no longer need it.

## Reporting abuse

If a board on the public server contains illegal, harmful or phishing content, or your own data was put there without your consent, report it privately through GitHub: **[Report a vulnerability](https://github.com/pro100coder/review-board/security/advisories/new)** in this repository, with the board's link and what is wrong. Do not post the link in a public issue: it would give everyone access to the board.

The author can delete any board, block uploads from an address and ban a GitHub account. The server only shows what its uploader put on it; the author does not review boards in advance.
