# Keystore design

A vault should look like a vault: ink, hairlines, one metal. The console is for one person looking at his own
secrets, so it is dense, quiet and dark, with brass only where something is *set* or *actionable*.

## Palette

| Token | Value | Used for |
|---|---|---|
| `canvas` | `#08090A` | the page |
| `surface` | `#0E1113` | cards, sheets |
| `rail` | `#0A0C0E` | the menu |
| `raised` | `#14181B` | buttons, hovered controls |
| `line` | `#1E2428` | every hairline |
| `line-strong` | `#2B3339` | control borders |
| `text` | `#EDEFF1` | names, titles |
| `muted` | `#8B949B` | secondary text |
| `faint` | `#7F8A92` | labels, timestamps (was #5B656D, which failed 4.5:1 contrast on ink; axe, 20 Nov) |
| `brass` | `#D9A94E` | the mark, the one primary action, a set value |
| `ok` | `#58C08A` | in Cloudflare |
| `warn` | `#E3B341` | what needs a look and is no refusal: a save or a delete that failed or is not confirmed, a page that did not load, an end date that is near or has passed, stale, not found on Cloudflare |
| `bad` | `#E5645E` | the provider refused the key in its last test, and nothing else |

Brass is the only decorative colour and it always means something: the view's main action is brass, an environment that
is selected is brass, the mark is brass. Green/amber/red are states and never decoration. Everything else is ink.

## Type

Inter (system fallback) for prose and labels; JetBrains Mono (system monospace fallback) for anything a machine
produced: key names, short forms, fingerprints, script names. Key names stay in mono, so the face carries the
distinction. Sizes: 19 page title, 15 section, 14 body, 13 menu and row name, 12 small text. No label is under 12px.
Labels are sentence case, never uppercase with tracking.

## Layout

A 200 px menu: the mark and "Keystore", then Home (with the count of asks that wait and refused keys shown), and at the bottom
Agent tokens (not in a computer's own Keystore) and History. Each is an icon and its name, so nothing needs a hover. Under `md` (768 px) the menu is a
block above the page that wraps onto rows, with 44 px targets; it never covers the page. Then a sticky header (the
view's name as the menu has it, and above it a line only when nothing reaches Cloudflare: test mode, or not connected) over a
1180 px column with no line under the title. Environments read Live, Testing, Development. The page of one key has no header of
its own: the link `Home`, what the key does and its actions head the column.

**Home**, top to bottom, all at the full width of the column: one card per ask, then one per refused key, one under the other; the keys that end soon; one search box (`Find a
key`, several words, all must match); then the panel; then the keys nothing uses. The project with most keys comes first, then by name; one without keys is
not shown. In a project what needs him comes first; there is no sort control.

**The keys that end soon** stand in a box above the search box, which stays while something is typed: `1 key ends soon` or `4 keys end soon`, and when every
key in it has ended `1 key has ended` or `4 keys have ended`. Without such a key there is no box. In it is every key from 30 days before its end date, on the day and
after it; not one that has a refused card, which is the stronger one, until he presses `Later` on that card. A row has the look of the keys nothing uses: what the key is, a button
that opens its page; under it, muted, the project; then the end in the search row's words (`Expires in 5 days`, `Expired 1 day ago`) in `warn`; and `Replace`, which opens the
replace page and is left out for a key Keystore cannot replace. Soonest end first, then by name. The first five rows stand there, then `Show all 7`, which
gives the focus to the sixth; a double click or Enter held down in the box is one press; that choice stays while he looks at a key. A row stays until every place has the same new key. A row that leaves by itself
gives the focus to the next row, else to the page's heading, never to the search box. Back from a key opened here lands on its row, else on its square.
The menu's number does not count these keys: they work today.

The panel holds every key as a small square under the name of its project: 28 px high at every width and at least 28 px wide, and pressing one opens the key.
What a colour means, by the last test of each place the key is in:

| Square | Means |
|---|---|
| `bad`, with a ring | Refused: the provider refused the key in any of its places |
| `ok` | Working: no place was refused and at least one works |
| grey, from `faint` | Not tested, or the provider did not answer |

Nothing else colours a square: not an end date, a save that failed, copies that differ or a key not found on Cloudflare.

An icon in a square means a place and nothing else: a cloud is Cloudflare, a laptop the laptop, or in a computer's own Keystore `This computer`, a server another server. A plain square is a file on the
desktop. A key in more than one of these places has a wider square with one icon each, in the order this computer, Cloudflare, desktop, laptop, server, and there the
desktop has its icon too, a screen. Copies in the same place count once. A question mark means that no place is recorded. The icons are 16 px in `canvas`, 5 px apart,
with at least 3:1 on all three colours.

Above the squares stand the three numbers `Working`, `Not tested` and `Refused`, which count all keys, and the legend: icon, name and count of each place
that has a key, with a plain square for the desktop. A key in two places counts in both, one without a place in none. The legend cannot be pressed.
Pressing a number dims the squares that do not match, and they can still be reached and opened; pressed again it lets go. The choice stays while he looks at
a key. Pointing at a square, or Tab, shows what the key is, then its state and its place in words (`Working, Cloudflare and Desktop`,
`Not tested, no place recorded`), inside the window; the square reached last has them. A row found says the same state as its square.

**The keys nothing uses** stand in a box under the panel: `Nothing uses these 3 keys`, or `Nothing uses this key`. Without such a key
there is no box. In it is a key whose description names as its reader something that starts with `nothing`, and that can be deleted
whole: Cloudflare alone holds it, or every place it has is a key file on the desktop that no other key is in. No other sign counts, a missing description or a refused test neither. A row says what the key is, a button that opens its page;
under it, muted, the project and `Cloudflare` or `file on the desktop`; then the description's own words when they say more than `nothing`, because a key can be
kept for later. Two presses, no typing: `Delete` becomes `Keep`, which gets the focus, and `Delete for good`; `Keep` or Escape turns it back. One row is open at a time.
While it runs the row says `Deleting` and holds the focus, so that an ask that comes does not take it. Then the focus goes to the next
row's `Delete`, else to the search box; a delete that failed leaves the row with one sentence and `Delete`. A row that leaves by itself gives the focus
to the next row's `Delete`, else to the page's heading. Focus that is elsewhere stays there. Back from a key opened in the box lands on
its row. Under `md` the buttons are 44 px and go under the words when there is no room beside them.

The laptop deletes the files, so a file key is in the box only while the laptop says that it can; nothing is said when it does not. When it stops
answering, a file key's row leaves, but not one he is busy with: an open row stays until he shuts it, opens another, searches or leaves
Home; one that is deleting, or that failed, stays until it is done or he leaves Home. A failed row says one thing: the Worker's reason
for refusing, the laptop's own, that the laptop cannot be reached so nothing was deleted, that it did not confirm the delete (once it may have the order), that
the key was changed meanwhile and stays, or that it is not known how it ended.

With something typed the rows found take the place of the panel and the keys nothing uses, under the same names. A row is one button: what the key does (two lines at most) over its name in mono; the
project, environments and where it is kept, each place once with its icon: `This computer` (laptop), `Cloudflare` (cloud), `Desktop` (screen), `Laptop` (laptop), `Another server` (server); then what is wrong, the last test and the expiry. From `lg` these are three
columns (the rest, 210 px, 230 px); narrower, they stack. Nothing is dropped at any width.
The key's page has the same icons; a file on both machines is one line with a screen and a laptop. The replace page says where a key lives in one line of words, as every ask card does.

A key that the daily look no longer finds on Cloudflare has `Not found on Cloudflare` in its row, once and in `warn`, after `Not saved everywhere` and the
words for copies that differ. It colours no square and changes no order: the squares stand in the order of the rows, and the key itself may work.

In the whole console red means only that the provider refused the key in its last test; `Saved, but <provider> refused it` is such a refusal. A save or a delete that
failed or is not confirmed, a page that did not load and a date that has passed are `warn`, like a date that is near. A button that deletes is outlined, never
red: its words and its second step carry the warning. An environment is its word in one grey tag (`EnvTag.vue`), the same weight for
each; the short `prod` or `dev` stands only under `Details for agents`. On Home, an ask arrives by itself, and its box takes the focus only when it is the one box, asks and refused keys together, is on screen and nothing
else has the focus; the search box gets it only after a delete.

A **refused key** has the ask's own card (`RequestCard.vue`) with the box open and no time: `Replace <name>`, `For <project>, refused in its
last test`, `<Provider> did not accept this key.`, the facts with `Last test` naming the refused environment in `bad`, the box, the
places with only the refused ones ticked, `Later` and `Save`. No request exists before `Save`. It never says who ran the test: nothing records it. Saved, it dissolves like an ask,
or stays with `Done` while something still uses the key it replaced. Refused again, or ended in another way, it has `Later` and `Paste again`.
A key or place Keystore cannot change has a link to the key's page in place of the box. `Later` puts the card away until the page is loaded
again; the square stays red. An agent's open ask for the same key takes the card's place.

The **replace page** is that same card for any key, at the full width under `Back to the key`, with its heading as the page's. The box takes the focus and comes on
screen, and nothing is written before `Save`. `, refused in its last test`, the sentence about the provider and the tags stand there only while the key is refused. Ticked are the refused
places when any place is refused, else every place Keystore can save to, but never one he left out of a replace of his own that is still open. That is decided once, as the page opens: after
that only his own press changes a tick, and a place that turns up later is not ticked. `Later`, `Done` and the link back lead to the key's page, and what became of a save stays until `Done`. A
key without a place Keystore can save to has no box, only a row for each place that says where to change it, as under `Save it to`, and none when no place is recorded; Home's card has the link alone. While the asks cannot be read, the box's place says `Keystore could not be reached. The box comes when it answers.`

On the replace page a key with an agent's open ask has that ask's own card in its place: the first open one, never two boxes.
Its heading is the page's, and its box takes the focus and comes on screen. Under `Save it to` a place Keystore cannot change has a row too, with the icon of where it is
in place of the tick (two, one under the other, for a file on both machines) and `Keystore cannot change it. Change it in <path> on the <machine>.` in `warn`; Home's card does not have that row. The card stays until he is
finished with it, then the key's page opens. An ask that comes after he pasted gets the paste when it has a box for a place he ticked; otherwise his own box comes back with the paste
and his ticks when the ask is finished with. Only his own replace goes first: while it saves, while its result waits for `Done`, and when a newer ask ended it
after a place took the new key or may have; there `Paste again` shows the ask.

**The page of one key** (`/keys/<id>`) says first what the key does, in the words of its square on Home, with its name small and in mono under
it (once, when nothing says what it does); beside it `Delete` quiet and `Replace the key` in brass. Then one panel. Its first row is the state
with its shield and Home's word, the places with their icons (a question mark and `No place recorded` without one), and the end, with the
date also behind a count of days (`Expired 25 days ago, 1 Dec 2026`), in `warn` when it is near or has passed. Under it what is wrong, one sentence each, in `warn`;
the project and the other facts; and one line per place, Live first: its icon, the environment's tag, where it is and who reads it, its own test and when that ran. One
place can work while another is refused: the top is `Refused`, each line says its own. While no test ran, the day the place was recorded is the title of `Not tested`.
Below stand `Use in another project` and `Details for agents`, closed, on the card colour when open. Everything only an agent needs is in there. A place the daily look no longer finds has its sentence last in what is wrong:
`The Worker shop-old on Cloudflare no longer has this key.` or, as a Pages project has one name for both its environments,
`The Pages project shop-site in Live on Cloudflare no longer has this key.` Equal sentences stand once. It goes when a look finds the key again, a save there is confirmed or an agent takes the place off the list.

**History** stands under its days: `Today`, `Yesterday`, then the date (`23 Dec 2026`), in the reader's time zone, each a heading with one card of
lines, newest first. A line has the time of day at the right, the full date as its title. Its icon is grey, and has a colour only where that says
something: `bad` for a test the provider refused, `ok` for a test that works, `warn` for a save, delete or ask that failed. A test without an answer stays grey:
nobody refused anything. Who did it is said in words he knows: `You` for the signed-in address, `Your agent` for every token, `Daily test` for what
the daily test wrote, and any other name as it was written. Only the words shown change, never the stored lines.

It also has a line when the daily look no longer finds a key on Cloudflare: `Not found on Cloudflare, Shop` after the key's name, and
under it `Keystore · the Worker shop-old` or `Keystore · the Pages project shop-site`. Its icon, a cloud struck through, is `warn` and not `bad`:
nobody refused the key. The list and Cloudflare no longer agree, and the key itself may work.

**Agent tokens** says in one sentence what a token is for, with the one button `Create a token` beside it, the same with and without tokens.
`Turn off` has no way back, so it takes two presses, as Delete does among the keys nothing uses: `Keep it`, which gets the focus, and `Turn off for good`.
While it runs both are disabled. Then the focus goes to the next live token's `Turn off`, else to the page's heading; when it failed, back to that row's.
Tokens that are off stand last, in `faint`, with their date. From `md` every column shows, `Last used` too, as it helps to decide; between `md` and `xl` the open
question has a line of its own under its row, because beside the columns it would push itself out of view or cut the names.

Replacing a key is that one card on a page (`/keys/<id>/replace`), its box open from the start, not a sheet. Sheets are for an act, not for reading: delete, copy, make a token. They are shadcn-vue's Sheet (reka-ui Dialog), 520 px,
sliding from the right over a dimmed backdrop. Focus stays inside, Escape closes, and the page behind is inert. Messages are
Sonner toasts. An error in a sheet is an Alert in the sheet: the delete sheet gives Cloudflare's words. What a sheet started acts on it only while it is still open
for that key; after that it is a toast that names the key. Under `md`, buttons and fields in a sheet are 44 px.

## The mark

The Alts chevron, in brass on ink, with the keyhole a key needs. It is drawn from explicit geometry — a polyline
`74,56 154,128 74,200` at 30 units and a keyhole at `196,116` — rather than a scaled copy of the brand path, so it
stays crisp and can be re-aimed in one line.

The keyhole appears only at 64 px and above; below that it would be a smudge, so the icon is the chevron alone. That
is the documented rule in `Mark.vue`, and the reason the menu's mark is the chevron alone.

- `assets/logo.svg` — the badge, brass chevron and white keyhole.
- `assets/lockup.svg` — badge and wordmark, for a README or a social card.
- `public/favicon.svg` — the same badge.

State is carried by a word, with an icon beside it where it helps, never by colour alone, so a greyscale screenshot still says
`Refused`.

A key is called by its name, in mono. The label a person gave it, and the store names a copy creates, are for agents: the label
is edited under `Details for agents`, and only the copy sheet asks for a key name.

A test has a shield (check, alert, cross) beside its words, with the colour only reinforcing it. A test nobody ran reads
`Not tested` with no shield, because it is the absence of evidence, not a state to decorate.

## Empty and error states

Empty is never a shrug: the mark and one sentence about what the console holds (`No keys yet. Agents add a key when a project
needs one.`). In a computer's own Keystore an empty Home is the card `Give this to your agent`: the text, and `Copy` in brass. An ask that
waits takes its place; it is back beside one that was cancelled or ran out. An error is a single sentence in the page, not a modal.

## What is deliberately absent

No light theme yet, no avatars, no charts, no onboarding tour, no settings page. The console has
one job and three views; anything else would be a second product. Tokens are a list, not a policy engine: no scopes
per app, no expiry picker, no audit of a token's requests beyond `last_used_at`.